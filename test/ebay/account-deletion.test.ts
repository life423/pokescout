import "../fixtures/isolated-data.ts";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { CLEAR_AHEAD_MS, SAVED_SELLER_MIN_MS, cleanupYield, sellerPrivacy as openPrivacy } from "../../server/ebay/seller-privacy.ts";
import { createCacheStore } from "../../server/lib/cache.ts";
import { deletionPath, deletionReceiver } from "../../server/ebay/account-deletion.ts";

// Test runs have no database, so a deletion has nothing else to clear unless a test says so.
const sellerPrivacy = (directory: string, now = Date.now, saveEvery?: number, purge = async (_sellers: string[]) => {}) =>
    openPrivacy(directory, now, saveEvery, purge);
const endpoint = "https://hooks.example.org" + deletionPath, verificationToken = "a".repeat(40);
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const message = { metadata: { topic: "MARKETPLACE_ACCOUNT_DELETION", schemaVersion: "1.0" },
    notification: { notificationId: "unique-test-event", data: { username: "ExampleSeller", userId: "test-user-id", eiasToken: "test-token" } } };
const payload = JSON.stringify(message, null, 2);
function header(body: string, digest = "SHA1", kid = "fixture-id") {
    return Buffer.from(JSON.stringify({ kid, alg: "ecdsa", digest, signature: sign(digest, Buffer.from(body), privateKey).toString("base64") })).toString("base64");
}
async function fixture(t: TestContext) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "seller-privacy-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    let at = Date.now(), lookups = 0, wakes = 0;
    const now = () => at, privacy = sellerPrivacy(directory, now);
    const cache = createCacheStore({ directory, now, backend: () => "file" });
    const app = deletionReceiver({ endpoint, verificationToken, accept: privacy.accept, wake: () => { wakes++; },
        loadKey: async kid => {
            lookups++;
            if (kid === "outage") throw new Error("provider unavailable");
            return { key: publicKey.export({ format: "pem", type: "spki" }).toString().replaceAll("\n", ""),
                algorithm: "ECDSA", digest: kid === "modern" ? "SHA256" : "SHA1" };
        } });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.close(); server.closeAllConnections(); });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = "http://127.0.0.1:" + address.port + deletionPath;
    const post = async (body: string, signature = header(body)) => (await fetch(url, { method: "POST", body,
        headers: { "Content-Type": "application/json", "X-EBAY-SIGNATURE": signature } })).status;
    return { privacy, directory, cache, url, post, counts: () => [lookups, wakes], advance: (ms: number) => { at += ms; } };
}

test("GET validates the exact registered URL, never using proxy input, and serves no app routes", async t => {
    const { url } = await fixture(t);
    const response = await fetch(url + "?challenge_code=code%2B42", { headers: { "X-Forwarded-Host": "wrong.invalid" } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Content-Type")!, /^application\/json/);
    assert.deepEqual(await response.json(), { challengeResponse: createHash("sha256").update("code+42" + verificationToken + endpoint).digest("hex") });
    assert.equal((await fetch(url)).status, 400);
    assert.equal((await fetch(url + "?challenge_code=x&challenge_code=y")).status, 400);
    assert.equal((await fetch(new URL("/api/admin", url))).status, 404);
    for (const invalid of ["http://example.org" + deletionPath, endpoint + "?token=y", endpoint + "/"]) {
        assert.throws(() => deletionReceiver({ endpoint: invalid, verificationToken, accept: async () => true, wake() {} }));
    }
    assert.throws(() => deletionReceiver({ endpoint, verificationToken: "short", accept: async () => true, wake() {} }));
});

test("signature, raw bytes, trusted digest, size, schema, and storage gate the acknowledgment", async t => {
    const f = await fixture(t);
    assert.equal(await f.post(payload, ""), 412);
    assert.equal(await f.post(payload, "junk"), 412);
    assert.equal(await f.post(payload, header(payload, "SHA1", "../bad")), 412);
    assert.equal(await f.post("x".repeat(34000)), 413);
    assert.deepEqual(f.counts(), [0, 0]);
    assert.equal(await f.post(payload + " ", header(payload)), 412);
    assert.equal(await f.post(payload, header(payload, "SHA256")), 412);
    assert.equal(await f.post("{"), 400);
    assert.equal(await f.post(payload.replace("MARKETPLACE_ACCOUNT_DELETION", "OTHER")), 400);
    assert.equal(await f.post(payload.replace("username", "other")), 400);
    assert.equal(await f.post(payload, header(payload, "SHA1", "outage")), 503);
    assert.deepEqual(f.counts(), [2, 0]);
    await fs.writeFile(path.join(f.directory, ".ebay-deletions"), "{");
    assert.equal(await f.post(payload, header(payload, "SHA256", "modern")), 503);
    assert.equal(f.counts()[1], 0);
});

test("verified duplicates coalesce, restart drains pending work and stale reads or writes cannot restore a seller", async t => {
    const { directory, cache, post, counts } = await fixture(t);
    const other = { username: "unchanged" };
    const listing = { id: "123", seller: { username: "exampleseller", feedbackScore: 99 } };
    const data = { review: { listingSnapshot: listing, refreshedTerms: listing, grade: 9 },
        candidates: [listing, { seller: other }], itemSummaries: [{ seller: { userId: "test-user-id" } }, { seller: { eiasToken: "test-token" } }] };
    await cache.write("nested", data);
    await cache.write("untouched", { ai: "saved" });
    assert.deepEqual(await Promise.all([post(payload), post(payload)]), [202, 202]);
    assert.deepEqual(counts(), [1, 1]);
    assert.equal((await cache.read("nested", 12)).candidates[0].seller, null);
    const memory = structuredClone(data);
    await sellerPrivacy(directory).redactLive(memory);
    assert.equal(memory.review.listingSnapshot.seller, null);
    assert.deepEqual(memory.candidates[1].seller, other);
    await cache.write("late", listing);
    assert.equal(listing.seller.username, "exampleseller");
    const restarted = sellerPrivacy(directory);
    assert.deepEqual(await restarted.sweep(), { files: 3, listing: true, read: 3, removed: 5, processed: 1, skipped: 0 });
    const remaining = await cache.read("nested", 12);
    assert.deepEqual(remaining.candidates, [{ id: "123", seller: null }, { seller: other }]);
    assert.equal(remaining.review.grade, 9);
    assert.deepEqual(await cache.read("untouched", 12), { ai: "saved" });
    assert.equal(await post(payload), 202);
    assert.equal((await restarted.sweep()).processed, 0);
    const files = await fs.readdir(directory);
    for (const file of files) assert.doesNotMatch(await fs.readFile(path.join(directory, file), "utf8"),
        /exampleseller|test-token|test-user-id|unique-test-event/i);
});

test("overlapping seller saves share the deletion check, keeping notice order and same-file ordering", async t => {
    const { directory, cache, privacy } = await fixture(t);
    const seller = { username: "ExampleSeller" };
    const writes = t.mock.method(fs, "writeFile");
    const first = cache.write("same", { index: -1, seller });
    const notice = privacy.accept("erase", { username: seller.username });
    const batch = Array.from({ length: 12 }, (_, index) => cache.write("row" + index, { index, seller }));
    await Promise.all([first, notice, ...batch, cache.write("same", { index: 1, seller }), cache.write("same", { index: 2, seller })]);
    assert.deepEqual(await cache.read("same", 1), { index: 2, seller: null });
    for (let i = 0; i < batch.length; i++) assert.deepEqual(await cache.read("row" + i, 1), { index: i, seller: null });
    const files = await fs.readdir(directory);
    for (const file of files) assert.doesNotMatch(await fs.readFile(path.join(directory, file), "utf8"), /exampleseller/i);
    assert.ok(writes.mock.calls.filter(c => c.arguments[0] === path.join(directory, ".ebay-deletions.lock")).length <= 5,
        "distinct files in a burst must not acquire the global file lease once per copy");
});

test("a corrupt deletion journal blocks the entire burst and one broken destination cannot cancel its siblings", async t => {
    const { directory, privacy } = await fixture(t);
    const journal = path.join(directory, ".ebay-deletions");
    const file = path.join(directory, "saved.json");
    const write = (target: string) => privacy.write(target, { savedAt: new Date().toISOString(), data: { seller: { username: "keep" } } });
    await fs.writeFile(journal, "broken");
    await Promise.all([file, file + ".other"].map(target => assert.rejects(write(target), /Cannot verify/)));
    assert.deepEqual(await fs.readdir(directory), [".ebay-deletions"]);
    await fs.writeFile(journal, "[]");
    await fs.mkdir(file + ".dir");
    await Promise.all([assert.rejects(write(file + ".dir")), write(file)]);
    assert.equal(JSON.parse(await fs.readFile(file, "utf8")).data.seller.username, "keep");
});

test("an active search can pause expiry, while new deletion notices still scrub immediately", async t => {
    const { directory, privacy, cache } = await fixture(t);
    await cache.write("before", { seller: { username: "remove" }, price: 65 });
    const paused = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    const signal = new AbortController().signal;
    const routine = privacy.sweep(3600_000, signal, () => { paused.resolve(); return resume.promise; });
    await paused.promise;
    try {
        await cache.write("during", { seller: { username: "remove" }, price: 80 });
        await privacy.accept("live-deletion", { username: "remove" });
        assert.deepEqual(await cache.read("before", 1), { seller: null, price: 65 });
        const urgent = await privacy.sweep(0, signal, () => { throw new Error("must not pause deletion"); });
        assert.equal(urgent.removed, 2);
        assert.equal(urgent.processed, 1);
    } finally { resume.resolve(); }
    assert.equal((await routine).files, 2);
    assert.deepEqual(await sellerPrivacy(directory).sweep(), { files: 2, listing: true, read: 0, removed: 0, processed: 0, skipped: 0 });
});

test("routine cleanup reads only new, changed and due files, across restarts, and deletes on the same schedule", async t => {
    const { directory, privacy, cache, advance } = await fixture(t);
    const restarted = () => sellerPrivacy(directory, clock);
    let ahead = 0;
    const clock = () => Date.now() + ahead;
    const move = (ms: number) => { ahead += ms; advance(ms); };
    const hour = 3600_000, day = 24 * hour;
    const saved = async (key: string) => await cache.read(key, 9999);
    await cache.write("plain", { ai: "saved" });
    await cache.write("old", { seller: { username: "first" }, price: 1 });
    move(day);
    await cache.write("new", { seller: { username: "second" }, price: 2 });
    assert.equal((await privacy.sweep(hour)).read, 3);
    // The same version, and the next one, skip everything unchanged.
    assert.deepEqual(await privacy.sweep(hour), { files: 3, listing: true, read: 0, removed: 0, processed: 0, skipped: 0 });
    assert.equal((await restarted().sweep(hour)).read, 0);
    assert.doesNotMatch(await fs.readFile(path.join(directory, ".seller-scan"), "utf8"), /first|second|username/);

    // A changed file is read again, and so is a file put there by anything else.
    await cache.write("plain", { ai: "changed", seller: { username: "third" } });
    await fs.writeFile(path.join(directory, "d".repeat(40) + ".json"), JSON.stringify({ savedAt: new Date(clock()).toISOString(), data: {} }));
    assert.equal((await restarted().sweep(hour)).read, 2);

    // Each seller goes on the pass one interval before its seven days, no later.
    move(6 * day - hour - 60_000);
    assert.equal((await restarted().sweep(hour)).removed, 0);
    move(2 * 60_000);
    const due = await restarted().sweep(hour);
    assert.deepEqual([due.read, due.removed], [1, 1]);
    assert.deepEqual(await saved("old"), { seller: null, price: 1 });
    assert.equal((await saved("new")).seller.username, "second");

    // A deletion notice always reads every file, whatever is on record.
    const next = restarted();
    await next.accept("notice", { username: "second" });
    const urgent = await next.sweep(hour);
    assert.deepEqual([urgent.files, urgent.read, urgent.removed, urgent.processed], [4, 4, 1, 1]);
    assert.equal((await saved("new")).seller, null);

    // An unusable record means a full read, never a skipped one.
    await privacy.sweep(hour);
    await fs.writeFile(path.join(directory, ".seller-scan"), "{");
    assert.equal((await restarted().sweep(hour)).read, 4);
});

test("an interrupted cleanup leaves its progress for the next version", async t => {
    const { directory } = await fixture(t);
    const entry = JSON.stringify({ savedAt: new Date().toISOString(), data: { seller: { username: "keep" } } });
    for (let i = 0; i < 40; i++) await fs.writeFile(path.join(directory, i.toString(16).padStart(40, "0") + ".json"), entry);
    const controller = new AbortController();
    let turns = 0;
    await assert.rejects(sellerPrivacy(directory).sweep(3600_000, controller.signal, () => {
        if (++turns === 20) controller.abort();
        return undefined;
    }), { name: "AbortError" });
    const { read } = await sellerPrivacy(directory).sweep(3600_000);
    assert.ok(read > 0 && read < 40, `${read} of 40 files read after the interruption`);
});

test("a new version benefits from a pass the old one is still working through", async t => {
    const { directory } = await fixture(t);
    const entry = JSON.stringify({ savedAt: new Date().toISOString(), data: { seller: { username: "keep" } } });
    for (let i = 0; i < 40; i++) await fs.writeFile(path.join(directory, i.toString(16).padStart(40, "0") + ".json"), entry);
    const halfway = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    let turns = 0;
    const old = sellerPrivacy(directory, Date.now, 10).sweep(3600_000, new AbortController().signal, () => {
        if (++turns < 26) return undefined;
        halfway.resolve();
        return resume.promise;
    });
    await halfway.promise;
    try {
        // The other reader may still be saving when this one pauses.
        await new Promise(resolve => setTimeout(resolve, 50));
        const { read } = await sellerPrivacy(directory).sweep(3600_000);
        assert.ok(read <= 30, `${read} of 40 files read while the old version was still running`);
    } finally { resume.resolve(); }
    assert.equal((await old).read, 40);
});

test("the only app saving here skips the listing without deleting anything late", async t => {
    const { directory } = await fixture(t);
    let at = Date.now();
    const clock = () => at, minute = 60_000, hour = 60 * minute, day = 24 * hour;
    const file = (key: string) => path.join(directory, createHash("sha1").update(key).digest("hex") + ".json");
    const entry = (username: string, sellerExpiresAt?: number) =>
        ({ savedAt: new Date(at).toISOString(), ...sellerExpiresAt && { sellerExpiresAt }, data: { seller: { username } } });
    const seller = async (key: string) => JSON.parse(await fs.readFile(file(key), "utf8")).data.seller;
    const version = () => {
        const store = sellerPrivacy(directory, clock);
        return { ...store, pass: () => store.sweep(hour, new AbortController().signal, undefined, true) };
    };
    const first = version();
    await first.write(file("early"), entry("early"));
    assert.equal((await first.pass()).listing, true);
    // The version it replaced may still have been saving, so it lists once more.
    at += hour;
    assert.equal((await first.pass()).listing, true);
    // From here its own saves are on record, and a pass touches only what is due.
    await first.write(file("own"), entry("own"));
    at += hour;
    assert.deepEqual(await first.pass(), { files: 2, listing: false, read: 0, removed: 0, processed: 0, skipped: 0 });

    // Updates go by the same record, so none of them starts a listing of its own.
    let second = version();
    for (let i = 0; i < 5; i++) {
        at += 10 * minute;
        second = version();
        assert.equal((await second.pass()).listing, false);
    }
    // What the replaced version still saves is found by the daily listing, a day after the last one.
    await first.write(file("handover"), entry("handover"));
    const due = at + SAVED_SELLER_MIN_MS;
    await first.write(file("enough"), entry("enough", due));
    await first.write(file("too little"), entry("too little", due - 1));
    assert.equal((await seller("enough")).username, "enough");
    assert.equal(await seller("too little"), null, "a seller the listing could miss is never saved");
    assert.ok(second.nextListing() - at <= day);
    at = second.nextListing() - 1;
    assert.equal((await second.pass()).listing, false);
    // One cut off by an update starts again with the next version.
    at++;
    const cutOff = new AbortController();
    await assert.rejects(sellerPrivacy(directory, clock).sweep(hour, cutOff.signal, () => { cutOff.abort(); return undefined; }, true), { name: "AbortError" });
    second = version();
    const found = await second.pass();
    assert.deepEqual([found.listing, found.removed], [true, 0]);
    while (at + hour < due) {
        assert.equal((await seller("enough")).username, "enough");
        at += hour;
        await second.pass();
    }
    assert.equal(await seller("enough"), null);

    // Every seller still goes on the last pass before its seven days, with a listing once a day.
    let listings = 0;
    for (let i = 0; i < 7 * 24; i++) {
        at += hour;
        if ((await second.pass()).listing) listings++;
        for (const key of ["early", "own", "handover"]) {
            const { savedAt, data } = JSON.parse(await fs.readFile(file(key), "utf8"));
            assert.equal(data.seller === null, at + hour >= Date.parse(savedAt) + 7 * day, `${key} after ${i + 1} hours`);
        }
    }
    assert.equal(listings, 7);

    // One save can hold sellers read at different times. Only the one with little time left goes.
    const older = entry("older", at + SAVED_SELLER_MIN_MS - 1), newer = entry("newer");
    await second.read(older);
    await second.write(file("mixed"), { savedAt: newer.savedAt, data: [older.data, newer.data] } as never);
    const mixed = JSON.parse(await fs.readFile(file("mixed"), "utf8"));
    assert.deepEqual([mixed.data, mixed.sellerExpiresAt], [[{ seller: null }, { seller: { username: "newer" } }], at + 7 * day]);
    assert.equal(older.data.seller.username, "older", "the caller's own copy is left alone");

    // A deletion notice still goes through everything, and a removed file is no trouble.
    await second.write(file("named"), entry("named"));
    await second.write(file("gone"), entry("gone"));
    await fs.unlink(file("gone"));
    await second.accept("notice", { username: "named" });
    const urgent = await second.pass();
    assert.deepEqual([urgent.listing, urgent.removed, urgent.processed], [true, 1, 1]);
    assert.equal(await seller("named"), null);
    at += 7 * day;
    await second.pass();
    at += hour;
    assert.equal((await second.pass()).listing, false);
});

test("waiting for searches as long as allowed, with updates restarting the scan, never keeps a seller past seven days", async t => {
    const { directory } = await fixture(t);
    let at = Date.now();
    const clock = () => at, minute = 60_000, hour = 60 * minute, day = 24 * hour, scan = 20 * minute;
    const file = (key: string) => path.join(directory, createHash("sha1").update(key).digest("hex") + ".json");
    const entry = (sellerExpiresAt = at + 7 * day) => ({ savedAt: new Date(at).toISOString(), sellerExpiresAt, data: { price: 65, seller: { username: "someone" } } });
    const read = async (key: string) => JSON.parse(await fs.readFile(file(key), "utf8"));
    let paused = 0;
    const version = () => {
        const store = sellerPrivacy(directory, clock);
        return { ...store, pass: (restart = false) => {
            const controller = new AbortController();
            const wait = cleanupYield(() => true, controller.signal, async () => {
                at += minute; paused += minute;
                if (restart && paused >= 15 * minute) controller.abort();
            }, clock, async () => { at += minute; });
            return store.sweep(CLEAR_AHEAD_MS, controller.signal, wait, true);
        } };
    };
    let live = version();
    await live.write(file("first"), entry());
    await live.pass();
    at += hour;
    await live.pass();
    at += hour;
    await live.pass();
    const complete = at;
    // Versions before the daily listing kept no time for it, and could save a seller with minutes left.
    const record = path.join(directory, ".seller-scan"), { listedAt, ...before } = JSON.parse(await fs.readFile(record, "utf8"));
    assert.ok(listedAt <= complete);
    await fs.writeFile(record, JSON.stringify(before));

    // An update. The version it replaces saves a seller with little time left, after the last complete record.
    at += 5 * minute;
    live = version();
    await live.write(file("own"), entry());
    await fs.writeFile(file("missed"), JSON.stringify(entry(complete + CLEAR_AHEAD_MS + 1)));
    // The first save starts reading the record without waiting for it.
    while (live.nextListing() === -Infinity) await new Promise(resolve => setImmediate(resolve));
    assert.equal(live.nextListing(), complete + 30 * minute);
    at = live.nextListing();
    paused = 0;
    await assert.rejects(live.pass(true), { name: "AbortError" });
    assert.equal(paused, 15 * minute, "a second update stopped the scan while it waited");
    // The next version waits only for what is left of the hour, not another half hour.
    live = version();
    paused = 0;
    const found = await live.pass();
    assert.deepEqual([found.listing, paused], [true, 15 * minute]);
    assert.ok(at + scan <= complete + CLEAR_AHEAD_MS, "even a slow scan ends before the seller was due");
    assert.deepEqual((await read("missed")).data, { price: 65, seller: null }, "only the seller goes");
    assert.equal((await read("own")).data.seller.username, "someone");

    // Hourly passes with a search always running: every seller goes in time, though the daily listing waits its full half hour.
    let longest = 0;
    for (let i = 0; i < 7 * 24; i++) {
        at += hour;
        const started = at;
        paused = 0;
        await live.pass();
        longest = Math.max(longest, paused);
        const { savedAt, data } = await read("first");
        const due = Date.parse(savedAt) + 7 * day;
        if (at >= due) assert.equal(data.seller, null);
        assert.equal(data.price, 65);
        at = started;
    }
    assert.equal(longest, 30 * minute);
    assert.equal((await read("first")).data.seller, null);
});

test("a seller that is due is cleared before the scan waits for a search", async t => {
    const { directory, privacy } = await fixture(t);
    const file = path.join(directory, "a".repeat(40) + ".json");
    await privacy.write(file, { savedAt: new Date().toISOString(), data: { seller: { username: "due" } } });
    let cleared: unknown;
    await privacy.sweep(7 * 24 * 3600_000 + 60_000, new AbortController().signal, () => {
        cleared ??= fs.readFile(file, "utf8").then(text => JSON.parse(text).data.seller);
        return undefined;
    });
    assert.equal(await cleared, null);
});

test("both cleanup readers share a bounded pause and continuous searches cannot starve expiry", async () => {
    const tick = Promise.withResolvers<void>();
    let time = 0, busy = true;
    const rests: number[] = [];
    const pause = cleanupYield(() => busy, new AbortController().signal, async () => {
        await tick.promise;
        time += 7.5 * 60_000;
    }, () => time, async ms => { rests.push(ms); time += ms; });
    const first = pause(), second = pause();
    assert.ok(first && second);
    busy = false;
    tick.resolve();
    await Promise.all([first, second]);
    assert.equal(time, 7.5 * 60_000);
    assert.equal(pause(), undefined);
    busy = true;
    await pause();
    assert.equal(time, 30 * 60_000);

    // It may wait no longer, so it rests three times as long as it worked, and both readers share that too.
    time += 40;
    const slow = pause();
    assert.equal(pause(), slow);
    await slow;
    time += 5_000;
    await pause();
    assert.deepEqual(rests, [120, 3_000], "never one long rest");
    busy = false;
    assert.equal(pause(), undefined, "full speed without a search");
    busy = true;
    assert.equal(pause(-3_600_000), undefined, "full speed an hour after the scan had to go on");
    for (let i = 0; i < 5_000; i++) { time += 1_000; await pause(); }
    assert.equal(rests.reduce((sum, ms) => sum + ms), 3_600_000, "an hour of rest at most");
    assert.equal(pause(), undefined);
});

test("a deployment interrupts background cleanup without acknowledging an unfinished deletion", async t => {
    const { directory, privacy } = await fixture(t);
    const file = (i: number) => path.join(directory, i.toString(16).padStart(40, "0") + ".json");
    const entry = { savedAt: new Date().toISOString(), data: { seller: { username: "removed" }, price: 65 } };
    for (let i = 0; i < 140; i++) await fs.writeFile(file(i), JSON.stringify(entry));
    await privacy.accept("during-rollout", { username: "removed" });
    const controller = new AbortController();
    const read = fs.readFile;
    let interrupted = false;
    const hook = t.mock.method(fs, "readFile", async (name, ...args) => {
        if (String(name).endsWith(".json") && !interrupted) {
            interrupted = true;
            controller.abort();
        }
        return read(name, ...args);
    });
    await assert.rejects(privacy.sweep(3600_000, controller.signal), { name: "AbortError" });
    hook.mock.restore();
    const restarted = sellerPrivacy(directory);
    const result = await restarted.sweep();
    assert.equal(result.processed, 1);
    assert.equal(result.files, 140);
    assert.ok(result.removed > 0);
    for (let i = 0; i < 140; i++)
        assert.deepEqual(JSON.parse(await read(file(i), "utf8")).data, { seller: null, price: 65 });
});

test("seven-day cleanup also covers legacy cache entries, expired copies and failed work", async t => {
    const { directory, cache, privacy, advance, post } = await fixture(t);
    const seller = { username: "expires" };
    const legacy = path.join(directory, "a".repeat(40) + ".json");
    await fs.writeFile(legacy, JSON.stringify({ savedAt: new Date(Date.now() - 8 * 86400_000).toISOString(), data: { seller } }));
    await cache.write("expiry", { seller, photo: "retain" });
    advance(6 * 86400_000);
    await cache.write("copy", await cache.read("expiry", 168));
    advance(86400_000);
    assert.deepEqual(await cache.read("expiry", 500), { seller: null, photo: "retain" });
    // The late copy was saved without its seller, so only the legacy entry and the first save are left to clear.
    assert.equal((await privacy.sweep()).removed, 2);
    assert.equal(JSON.parse(await fs.readFile(legacy, "utf8")).data.seller, null);
    // An unreadable file is retried; a corrupt one is skipped and logged so
    // it cannot stall cleanup of everything else.
    const blocked = path.join(directory, "b".repeat(40) + ".json");
    await fs.writeFile(blocked, JSON.stringify({ savedAt: new Date().toISOString(), data: { seller } }));
    // Simulate a permission failure on every platform (Windows ignores chmod 0o000).
    const readFile = fs.readFile;
    const denied = t.mock.method(fs, "readFile", (async (file: Parameters<typeof readFile>[0], ...rest: unknown[]) => {
        if (file === blocked) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
        return (readFile as (...args: unknown[]) => unknown)(file, ...rest);
    }) as typeof readFile);
    assert.equal(await post(payload), 202);
    await assert.rejects(privacy.sweep(), /incomplete/);
    denied.mock.restore();
    await fs.writeFile(legacy, '{"seller":');
    await fs.writeFile(path.join(directory, "c".repeat(40) + ".json"), JSON.stringify({ savedAt: "never", data: { seller } }));
    const errors = t.mock.method(console, "error", () => {});
    await assert.rejects(privacy.sweep(), /incomplete/);
    assert.equal(JSON.parse(await fs.readFile(blocked, "utf8")).data.seller.username, "expires", "read, and not due yet");
    assert.match(String(errors.mock.calls[0].arguments[0]), /skipped 2 unreadable/);
    assert.doesNotMatch(String(errors.mock.calls[0].arguments[0]), /expires/);
    await fs.unlink(legacy);
    await fs.unlink(path.join(directory, "c".repeat(40) + ".json"));
    assert.equal((await privacy.sweep()).processed, 1);
    // Without a notice waiting, a corrupt file is only skipped.
    await fs.writeFile(legacy, '{"seller":');
    const result = await privacy.sweep();
    assert.deepEqual([result.processed, result.skipped], [0, 1]);
    await fs.unlink(legacy);
    advance(8 * 86400_000);
    await privacy.sweep();
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, ".ebay-deletions"), "utf8")), []);
});

test("files are cleaned while the database is down, and the notice stays open until it answers", async t => {
    const { directory } = await fixture(t);
    const file = (key: string) => path.join(directory, key.repeat(40) + ".json");
    const entry = (username: string) => ({ savedAt: new Date().toISOString(), data: { seller: { username }, price: 65 } });
    const seller = async (key: string) => JSON.parse(await fs.readFile(file(key), "utf8")).data.seller;
    const pending = async () => JSON.parse(await fs.readFile(path.join(directory, ".ebay-deletions"), "utf8")).map((row: { pending: boolean }) => row.pending);
    let down = true;
    const asked: number[] = [];
    const privacy = sellerPrivacy(directory, Date.now, undefined, async sellers => {
        asked.push(sellers.length);
        if (down) throw new Error("database down");
    });
    t.mock.method(console, "error", () => {});
    await privacy.write(file("a"), entry("gone"));
    await privacy.write(file("b"), entry("kept"));
    await privacy.accept("first", { username: "gone" });
    await assert.rejects(privacy.sweep(), /incomplete/);
    assert.equal(await seller("a"), null);
    assert.deepEqual(await pending(), [true]);

    // The retry is for the database alone, so it leaves files it has already checked be.
    const reads = t.mock.method(fs, "readFile");
    const read = () => reads.mock.calls.filter(call => /b{40}\.json$/.test(String(call.arguments[0]))).length;
    await assert.rejects(privacy.sweep(), /incomplete/);
    assert.equal(read(), 0);
    // A new notice still goes through every file.
    await privacy.accept("second", { username: "kept" });
    await assert.rejects(privacy.sweep(), /incomplete/);
    assert.equal(await seller("b"), null);

    down = false;
    assert.equal((await privacy.sweep()).processed, 2);
    assert.deepEqual(await pending(), [false, false]);
    assert.deepEqual(asked, [1, 1, 2, 2]);
});

test("a deletion is never marked done without database settings", async t => {
    const { directory } = await fixture(t);
    const privacy = openPrivacy(directory);
    t.mock.method(console, "error", () => {});
    await privacy.accept("no-settings", { username: "gone" });
    await assert.rejects(privacy.sweep(), /incomplete/);
    assert.equal(JSON.parse(await fs.readFile(path.join(directory, ".ebay-deletions"), "utf8"))[0].pending, true);
});
