import { randomUUID } from "node:crypto";
import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import fs from "node:fs";
import { centralDay, createBalanceStore, InvalidPlanError, networkOf, nextCentralMidnight, NoSearchesLeftError } from "../../server/accounts/balance.ts";
import { createVpnCheck } from "../../server/accounts/vpn-check.ts";
import { createSearchAccess } from "../../server/accounts/search-access.ts";
import { cardSearchRoutes } from "../../server/search/routes.ts";
import { createSearchRuns, type SearchRunDependencies } from "../../server/search/search-run.ts";
import { getBudgetContext } from "../../server/ai/usage-context.ts";
import { createAiSpendingGuard } from "../../server/ai/spending.ts";
import { shippingDestination } from "../../server/ebay/shipping-destination.ts";
import { activeSellerPrivacy } from "../../server/ebay/seller-privacy.ts";

const fresh = (clock: { now: number }) => createBalanceStore(path.join(isolatedDataDir, `balance-${Math.random()}.json`), () => clock.now);
const criteria = (name: string) => JSON.stringify({ name });

test("free searches reset at midnight Central, through daylight saving changes", () => {
    assert.equal(centralDay(Date.parse("2026-12-02T05:59:00Z")), "2026-12-01", "11:59 PM CST is still Dec 1");
    assert.equal(new Date(nextCentralMidnight(Date.parse("2026-12-02T05:59:00Z"))).toISOString(), "2026-12-02T06:00:00.000Z");
    assert.equal(new Date(nextCentralMidnight(Date.parse("2026-07-01T04:30:00Z"))).toISOString(), "2026-07-01T05:00:00.000Z", "CDT is UTC-5");
});

test("one free search a day; a repeat within 12 hours is free", async () => {
    const clock = { now: Date.parse("2026-12-01T19:00:00Z") };
    const balance = fresh(clock);
    assert.equal((await balance.status("a")).freeToday, true);
    assert.equal(await balance.charge("a", "s1", criteria("Blastoise")), "free");
    assert.equal((await balance.status("a")).freeToday, false);
    await assert.rejects(balance.charge("a", "s2", criteria("Ampharos")), NoSearchesLeftError);
    assert.equal(await balance.charge("a", "s3", criteria("Blastoise")), "repeat", "the same search again within 12 hours");
    assert.equal(await balance.owner("s3"), "a");
    assert.equal(await balance.owner("s2"), null, "a refused search belongs to nobody");
    assert.equal(await balance.charge("b", "s4", criteria("Ampharos")), "free", "each account has its own free search");

    await assert.rejects(balance.charge("a", "s5", criteria("Ampharos")), NoSearchesLeftError);

    clock.now = Date.parse("2026-12-02T06:00:00Z");
    assert.equal((await balance.status("a")).freeToday, true, "midnight Central brings a new free search");
    assert.equal(await balance.charge("a", "s6", criteria("Blastoise")), "repeat", "still within 12 hours of the last Blastoise search");
    assert.equal(await balance.charge("a", "s7", criteria("Magikarp")), "free");
    await assert.rejects(balance.charge("b", "s8", criteria("Lugia"), { freeAllowed: false }), NoSearchesLeftError, "no free search while free searches are paused");
});

async function serve(t: test.TestContext, search: (body: any, signal?: AbortSignal, onBatch?: any, options?: { searchId?: string }) => Promise<any>, spentUsd = async () => 0, vpn = async () => false, run?: Partial<SearchRunDependencies>) {
    const clock = { now: Date.parse("2026-12-01T18:00:00Z") };
    const balance = fresh(clock);
    const access = createSearchAccess({ required: () => true, balance,
        daily: async () => ({ limitUsd: 10, committedUsd: await spentUsd() }), vpn });
    const planned: string[] = [];
    const seen: string[] = [];
    const app = express().use(express.json());
    app.use((req, res, next) => { const id = req.get("x-account") ?? "a"; res.locals.account = { id, email: `${id}@example.com`, status: "active" }; next(); });
    app.use("/api/card-search", cardSearchRoutes({ access, run, prepare: async () => {
        planned.push(getBudgetContext().searchId!);
        return { input: "Lugia", year: null, criteria: { name: "Lugia" }, choices: [], source: "ai",
            notes: [], requiresReview: true, catalogStatus: "ambiguous" };
    }, search: async (body, signal, onBatch, options) => { seen.push(options!.searchId!); return search(body, signal, onBatch, options); } }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search`;
    const post = (route: string, body: unknown, account = "a", device = `device-${account}`) => fetch(base + route, { method: "POST",
        headers: { "Content-Type": "application/json", "x-account": account, cookie: `ps_device=${device}` }, body: JSON.stringify(body) });
    return { post, seen, balance, planned, clock };
}
const card = (name: string) => ({ name, number: "2/102", set: "Base Set", finish: "holo", grader: "raw" });
const found = { candidates: [{ id: "v1|123456789|0" }] };

test("the search route charges once, refuses the second free search, and checks ownership of follow-up work", async t => {
    const { post, seen } = await serve(t, async () => found);
    assert.equal((await post("", card("Blastoise"))).status, 200);
    const refused = await post("", card("Ampharos"));
    assert.equal(refused.status, 402);
    const body = await refused.json();
    assert.equal(body.code, "NO_SEARCHES_LEFT");
    assert.match(body.nextFreeAt, /^2026-12-02T06:00:00/);
    assert.equal(seen.length, 1, "a refused search never runs");
    assert.equal((await post("/run/stop", { searchId: seen[0] })).status, 204, "the owner can control their search");
    assert.equal((await post("/run/stop", { searchId: seen[0] }, "someone-else")).status, 404, "nobody else can use it");
    assert.equal((await post("/run/stop", { searchId: "made-up" })).status, 404);
});

test("every started search counts, including failed, empty and no-pick searches", async t => {
    let mode: "empty" | "fail" | "found" = "empty";
    const { post, seen } = await serve(t, async () => { if (mode === "fail") throw new Error("eBay down"); return mode === "empty" ? { candidates: [] } : found; });
    assert.equal((await post("", card("Blastoise"))).status, 200);
    mode = "found";
    assert.equal((await post("", card("Lugia"))).status, 402, "an empty search keeps its charge");
    mode = "fail";
    assert.equal((await post("", card("Ampharos"), "b")).status, 503);
    mode = "found";
    assert.equal((await post("", card("Lugia"), "b")).status, 402, "a failed search keeps its charge too");
});

test("the same daily limit stops both interpretation and retrieval before any charge", async t => {
    let spent = 0;
    const { post, balance, planned } = await serve(t, async () => found, async () => spent);
    assert.equal((await post("", card("Blastoise"), "a")).status, 200);
    spent = 10;
    assert.equal((await post("/interpret", { input: "Ampharos" }, "b")).status, 402);
    const paused = await post("", card("Ampharos"), "b");
    assert.equal(paused.status, 402, "the first account's free search already spent past the $10 test limit");
    assert.equal(planned.length, 0);
    assert.equal((await balance.status("b")).freeToday, true);
});

test("a search starts only while the shared budget has room for the whole search", async t => {
    let spent = 9.8;
    const { post, balance, planned, seen } = await serve(t, async () => found, async () => spent);
    assert.equal((await post("/interpret", { input: "Lugia" })).status, 200, "preparing needs only its own small ceiling");
    assert.equal(planned.length, 1);
    spent = 9.76;
    const refused = await post("", card("Blastoise"));
    assert.equal(refused.status, 402);
    assert.equal((await refused.json()).reason, "budget");
    assert.equal(seen.length, 0);
    assert.equal((await balance.status("a")).freeToday, true, "the free search is kept when the budget can't cover it");
    spent = 9.75;
    assert.equal((await post("", card("Blastoise"))).status, 200);
});

test("a second tab's different card starts on its own after the shared preparation is used", async t => {
    const { post, seen, balance } = await serve(t, async () => found);
    await balance.adjustPaid(randomUUID(), "admin", "a", 2);
    const [first, second] = await Promise.all([post("/interpret", { input: "Lugia" }), post("/interpret", { input: "Ampharos" })]);
    const id = (await first.json()).preparationId;
    assert.equal((await second.json()).preparationId, id, "both tabs bill preparation to one ID");
    assert.equal((await post("", { ...card("Lugia"), preparationId: id })).status, 200);
    assert.equal((await post("", { ...card("Ampharos"), preparationId: id })).status, 200, "no confusing 409 for a different card");
    assert.equal(seen.length, 2);
    assert.equal(seen[0], id);
    assert.notEqual(seen[1], id);
    const ledger = (await balance.snapshot()).searches;
    assert.equal(ledger[seen[1]].accountId, "a");
    assert.deepEqual([ledger[seen[0]].kind, ledger[seen[1]].kind], ["free", "paid"]);
    assert.equal((await post("", { ...card("Lugia"), preparationId: id })).status, 409, "the started card again is a duplicate");
    assert.equal((await post("", { ...card("Ampharos"), preparationId: id })).status, 200);
    assert.equal((await balance.snapshot()).searches[seen[2]].kind, "repeat", "a repeat within 12 hours stays free");
    assert.equal((await balance.status("a")).paid, 1);
});

test("preparation, edits and a catalog choice share a single server ID and one charge", async t => {
    const { post, seen, planned, balance } = await serve(t, async () => found);
    const plan = await (await post("/interpret", { input: "Lugia", searchId: "client-controlled" })).json();
    const id = plan.preparationId;
    assert.ok(id && id !== "client-controlled");
    assert.equal((await balance.status("a")).freeToday, true);
    assert.equal((await post("/run/stop", { searchId: id })).status, 404);
    assert.equal((await (await post("/interpret", { input: "Lugia holo" })).json()).preparationId, id);
    assert.deepEqual(planned, [id, id]);
    const request = { ...card("Lugia"), preparationId: id };
    assert.equal((await post("", request, "b")).status, 409);
    assert.equal((await balance.status("b")).freeToday, true);
    const both = await Promise.all([post("", request), post("", request)]);
    assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
    assert.deepEqual(seen, [id]);
    assert.equal((await post("", { preparationId: id }, "b")).status, 400);
    assert.equal((await balance.status("a")).freeToday, false);
    assert.equal((await post("/interpret", { input: "Ampharos" })).status, 402);
    assert.equal(planned.length, 2, "without a credit a new request never reaches AI");
    const repeat = await (await post("/interpret", { input: "Lugia holo" })).json();
    assert.ok(repeat.preparationId && repeat.preparationId !== id);
    assert.equal((await post("", { ...request, preparationId: repeat.preparationId })).status, 200);
    assert.equal((await balance.snapshot()).searches[repeat.preparationId].kind, "repeat");
});

const emptyBatch = (searchId: string) => ({ searchId, query: "Alakazam", checkedAt: new Date().toISOString(),
    shippingDestination: null, totalFound: 0, searched: 0, detailChecks: 0, excluded: 0, verified: [], candidates: [], best: null, identityCandidateIds: [] });

test("[critical:find-reattach] mirrored Buy now panes watch one prepared run before its first batch and after completion", async t => {
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    let spent = 0;
    const { post, seen, balance } = await serve(t, async (_body, _signal, _batch, options) => {
        await wait;
        return emptyBatch(options!.searchId!);
    }, async () => spent);
    const ids = await Promise.all([1, 2, 3].map(async () => (await (await post("/interpret", { input: "Alakazam" })).json()).preparationId));
    assert.equal(new Set(ids).size, 1);
    const request = { ...card("Alakazam"), number: "1/102", condition: "mint", preparationId: ids[0] };
    const panes = await Promise.all(ids.map(() => post("/run", request))).finally(release);
    assert.deepEqual(panes.map(r => r.status), [200, 200, 200]);
    const streams = await Promise.all(panes.map(r => r.text()));
    assert.match(streams[0]!, /"type":"outcome"/);
    assert.equal(new Set(streams).size, 1);
    spent = 10;
    const again = await post("/run", { ...request, minPrice: "" });
    assert.equal(again.status, 200);
    assert.equal(await again.text(), streams[0]);
    assert.equal((await post("/run", { ...request, maxPrice: 50 })).status, 402);
    spent = 0;
    assert.equal((await post("/run", request, "another-account")).status, 409);
    assert.equal((await post("/run", { ...request, maxPrice: 50 })).status, 402, "edited criteria need their own allowance");
    assert.equal((await post("", request)).status, 409, "legacy discovery must not watch or start");
    assert.deepEqual(seen, [ids[0]]);
    assert.deepEqual(Object.keys((await balance.snapshot()).searches), [ids[0]]);
    assert.equal((await balance.status("a")).freeToday, false);
    assert.equal((await balance.status("another-account")).freeToday, true);
});

test("mirrored Find panes with the same edited condition share their separate run and charge", async t => {
    const { post, seen, balance } = await serve(t, async (_body, _signal, _batch, options) => emptyBatch(options!.searchId!));
    await balance.adjustPaid(randomUUID(), "admin", "a", 1);
    const permit = (await (await post("/interpret", { input: "Alakazam" })).json()).preparationId;
    const request = { ...card("Alakazam"), number: "001/102", condition: "near-mint", preparationId: permit };
    await (await post("/run", { ...request, condition: "mint" })).text();
    const copies = await Promise.all([post("/run", request), post("/run", request)]);
    assert.deepEqual(copies.map(r => r.status), [200, 200]);
    const streams = await Promise.all(copies.map(r => r.text()));
    assert.match(streams[0], /"type":"outcome"/);
    assert.equal(streams[1], streams[0]);
    assert.equal(seen.length, 2);
    assert.equal(seen[0], permit);
    assert.notEqual(seen[1], permit);
    const ledger = (await balance.snapshot()).searches;
    assert.deepEqual(seen.map(id => ledger[id].kind), ["free", "paid"]);
    assert.equal(Object.keys(ledger).length, 2);
});

test("separate balance stores agree on the run behind a shared alternate selection", async () => {
    const file = path.join(isolatedDataDir, "alternate-find.json");
    const open = () => createBalanceStore(file, () => Date.parse("2026-12-01T18:00:00Z"));
    const account = "collector", mint = JSON.stringify({ name: "Alakazam", condition: "mint" });
    const nearMint = JSON.stringify({ name: "Alakazam", condition: "near-mint" });
    const id = await open().prepare(account, "Alakazam", {}, false);
    await open().adjustPaid(randomUUID(), "admin", account, 1);
    // A one-shot request (or an older receipt) cannot be used as a watchable Find run.
    await open().charge(account, id, mint, { prepared: true });
    await assert.rejects(open().startSearch(account, id, mint, { prepared: true }, "find"), InvalidPlanError);
    const attempts = await Promise.all([open(), open()].map(store => store.startSearch(account, id, nearMint, { prepared: true }, "find")));
    assert.equal(attempts.filter(result => result.existing).length, 1);
    const alternate = attempts[0].searchId;
    assert.notEqual(alternate, id);
    assert.equal(attempts[1].searchId, alternate);
    assert.equal(await open().matchingFind(account, id, nearMint), alternate);
    assert.equal(await open().matchingFind("another-account", id, nearMint), undefined);
    assert.equal((await open().snapshot()).searches[alternate].kind, "paid");
    assert.equal((await open().status(account)).paid, 0);
});

test("disconnecting an extra viewer during a photo check does not cancel or repeat that check", async t => {
    let entered!: () => void, release!: () => void, checks = 0;
    const reviewing = new Promise<void>(resolve => { entered = resolve; });
    const wait = new Promise<void>(resolve => { release = resolve; });
    const { post, seen } = await serve(t, async (_body, _signal, _batch, options) => ({
        ...emptyBatch(options!.searchId!), totalFound: 1, searched: 1, identityCandidateIds: ["copy"],
        candidates: [{ id: "copy", title: "Alakazam 1/102", image: "fixture.jpg", images: [], price: 10, shipping: 0,
            total: 10, condition: null, seller: null, match: "candidate", reasons: [] }],
    }), undefined, undefined, {
        admit: async () => {},
        review: async () => { checks++; entered(); await wait; throw new Error("offline fixture"); },
    });
    const id = (await (await post("/interpret", { input: "Alakazam" })).json()).preparationId;
    const body = { ...card("Alakazam"), number: "1/102", preparationId: id };
    const first = await post("/run", body);
    const completed = first.text();
    try {
        await Promise.race([reviewing, completed.then(() => assert.fail("never entered review"))]);
        const other = await post("/run", body);
        assert.equal(other.status, 200);
        await other.body!.cancel();
    } finally { release(); }
    const stream = await completed;
    assert.match(stream, /"type":"reviewed"/);
    assert.match(stream, /"type":"outcome"/);
    assert.equal(checks, 1);
    assert.deepEqual(seen, [id]);
    assert.equal((await post("/run", body)).status, 409, "a partial outcome cannot be restarted by a duplicate");
});

test("a duplicate cannot follow a replacement run under the same ID", async () => {
    const id = randomUUID();
    const runs = createSearchRuns({ search: async () => ({ ...emptyBatch(id), mode: "discovery" as const }) });
    await runs.start(id, { kind: "new", prepared: true, criteria: card("Alakazam") });
    await runs.watch(id, () => {})!.done;
    const ready = await runs.prepareDuplicateWatch(id);
    assert.equal(ready?.(), true);
    await runs.start(id, { kind: "continue" });
    assert.equal(ready?.(), false);
    await runs.watch(id, () => {})!.done;
    assert.equal(await runs.prepareDuplicateWatch(id), null);
});

test("a duplicate cannot recover a run for another destination, or bypass seller redaction", async t => {
    const zip = t.mock.method(shippingDestination, "readLocal", () => ({ zip: null as string | null }));
    const { post, seen } = await serve(t, async (_b, _s, _e, options) => emptyBatch(options!.searchId!));
    const id = (await (await post("/interpret", { input: "Alakazam" })).json()).preparationId;
    const body = { ...card("Alakazam"), preparationId: id };
    await (await post("/run", body)).text();
    zip.mock.mockImplementation(() => ({ zip: "12345" }));
    assert.equal((await post("/run", body)).status, 409);
    zip.mock.mockImplementation(() => ({ zip: null }));
    const redaction = t.mock.method(activeSellerPrivacy, "redactLive", async () => { throw new Error("privacy offline"); });
    assert.equal((await post("/run", body)).status, 503);
    assert.equal(redaction.mock.callCount(), 1);
    assert.deepEqual(seen, [id]);
});

test("an expired, missing, legacy or failed preparation never starts more work through /run", async t => {
    const { post, seen, clock } = await serve(t, async () => { throw new Error("fixture failure"); });
    const expired = (await (await post("/interpret", { input: "Lugia" })).json()).preparationId;
    clock.now += 86_400_000;
    for (const preparationId of [expired, randomUUID()])
        assert.equal((await post("/run", { ...card("Lugia"), preparationId })).status, 409);
    for (const path of ["", "/run"]) {
        const preparationId = (await (await post("/interpret", { input: "Lugia" })).json()).preparationId;
        const body = { ...card("Lugia"), preparationId };
        const first = await post(path, body);
        await first.text();
        assert.equal((await post("/run", body)).status, 409);
    }
    assert.equal(seen.length, 2);
});

test("a burst of edits stops before the seventh interpretation reaches a provider", async t => {
    const { post, planned } = await serve(t, async () => found);
    const replies = await Promise.all(Array.from({ length: 8 }, (_, i) => post("/interpret", { input: "Card " + i })));
    assert.equal(replies.filter(r => r.status === 429).length, 2);
    assert.equal(planned.length, 6);
    assert.equal(new Set(planned).size, 1);
});

test("two app instances share the same pending cent, rate history and search debit", async () => {
    const file = path.join(isolatedDataDir, "parallel-plans.json");
    const now = Date.parse("2026-12-01T19:00:00Z");
    const open = () => createBalanceStore(file, () => now);
    const prepare = (account: string) => open().prepare(account, "Dragonite", { ip: "203.0.113.1" }, false);
    const [id, other] = await Promise.all([prepare("a"), prepare("a")]);
    assert.equal(id, other);
    const guard = createAiSpendingGuard({ directory: path.join(isolatedDataDir, "planning-guard"), holdWaitMs: 0 });
    await guard.configure({ paused: false, perSearchCapUsd: null });
    const request = { model: "gpt-6-luna", max_output_tokens: 12000 };
    await guard.reserve(request, {searchId: id}, "prepare");
    await assert.rejects(guard.reserve(request, {searchId: await prepare("a")}, "prepare"), { code: "AI_BUDGET" });
    for (let i = 0; i < 15; i++) await prepare("member-" + i);
    await assert.rejects(prepare("another"));
    const duplicate = await Promise.allSettled([open(), open()].map(b => b.charge("a", id, criteria("Dragonite"), { prepared: true })));
    assert.equal(duplicate.filter(item => item.status === "fulfilled").length, 1);
});

test("networks are whole IPv4 addresses or IPv6 /64s; local addresses have none", () => {
    assert.equal(networkOf("203.0.113.5"), "203.0.113.5");
    assert.equal(networkOf("::ffff:203.0.113.5"), "203.0.113.5");
    assert.equal(networkOf("2001:db8:abcd:12:1:2:3:5"), "2001:db8:abcd:12::/64");
    assert.equal(networkOf("2001:db8::1"), "2001:db8:0:0::/64");
    for (const local of ["127.0.0.1", "10.1.2.3", "192.168.1.9", "172.20.0.1", "::1", "fe80::1", "fd00::1", undefined, ""]) assert.equal(networkOf(local), null);
});

test("extra Google accounts don't multiply free searches on one network or one browser", async () => {
    const clock = { now: Date.parse("2026-12-01T19:00:00Z") };
    const balance = fresh(clock);
    const home = "203.0.113.5";
    for (const id of ["a", "b", "c"]) assert.equal(await balance.charge(id, `s-${id}`, criteria(id), { ip: home, device: `browser-${id}` }), "free");
    assert.equal((await balance.status("d", { ip: home, device: "browser-d" })).freeToday, false);
    await assert.rejects(balance.charge("d", "s-d", criteria("d"), { ip: home, device: "browser-d" }), (error: NoSearchesLeftError) => error.reason === "shared");
    assert.equal(await balance.charge("d", "s-d2", criteria("d"), { ip: "198.51.100.7", device: "browser-d" }), "free", "another network still works");
    await assert.rejects(balance.charge("e", "s-e", criteria("e"), { ip: "192.0.2.44", device: "browser-d" }), (error: NoSearchesLeftError) => error.reason === "shared", "same browser, new account and new network");
    clock.now = Date.parse("2026-12-02T06:00:00Z");
    assert.equal(await balance.charge("d", "s-d3", criteria("d2"), { ip: home, device: "browser-d" }), "free", "midnight clears the network and browser counts");
});

test("a balance file from before network limits is upgraded, not refused", async () => {
    const file = path.join(isolatedDataDir, "balance-old.json");
    fs.writeFileSync(file, JSON.stringify({ version: 1, accounts: { a: { freeDay: "2026-12-01", paid: 0, recent: {} } }, searches: {} }));
    const balance = createBalanceStore(file, () => Date.parse("2026-12-01T19:00:00Z"));
    assert.equal((await balance.status("a", { ip: "203.0.113.5", device: "x" })).freeToday, false);
    assert.equal(await balance.charge("b", "s1", criteria("b"), { ip: "203.0.113.5", device: "y" }), "free");
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.match(saved.salt, /^[a-f0-9]{32}$/);
    assert.ok(!JSON.stringify(saved).includes("203.0.113.5"), "addresses are stored only as salted hashes");
});

test("the VPN check flags VPN, proxy and hosting connections, and never blocks when it can't tell", async () => {
    let calls = 0;
    const answer = (body: unknown, ok = true) => async () => { calls++; return new Response(JSON.stringify(body), { status: ok ? 200 : 500 }); };
    const vpnHit = { status: "ok", "203.0.113.5": { network: { type: "Business" }, detections: { proxy: false, vpn: true, anonymous: false } } };
    const check = createVpnCheck({ key: () => "k", request: answer(vpnHit) as typeof fetch });
    assert.equal(await check("203.0.113.5"), true);
    assert.equal(await check("203.0.113.5"), true); assert.equal(calls, 1, "answers are cached");
    assert.equal(await createVpnCheck({ key: () => "k", request: answer({ "198.51.100.7": { network: { type: "Hosting" }, detections: {} } }) as typeof fetch })("198.51.100.7"), true);
    assert.equal(await createVpnCheck({ key: () => "k", request: answer({ "198.51.100.8": { network: { type: "Residential" }, detections: { proxy: false, vpn: false } } }) as typeof fetch })("198.51.100.8"), false);
    assert.equal(await createVpnCheck({ key: () => null, request: answer(vpnHit) as typeof fetch })("203.0.113.5"), false, "no key, no check");
    calls = 0;
    assert.equal(await createVpnCheck({ key: () => "k", request: answer(vpnHit) as typeof fetch })("192.168.1.4"), false);
    assert.equal(calls, 0, "local addresses are never looked up");
    assert.equal(await createVpnCheck({ key: () => "k", request: (async () => { throw new Error("down"); }) as typeof fetch })("203.0.113.5"), false);
    assert.equal(await createVpnCheck({ key: () => "k", request: answer({}, false) as typeof fetch })("203.0.113.5"), false);
});

test("a VPN connection is told why its free search was refused", async t => {
    const { post } = await serve(t, async () => found, async () => 0, async () => true);
    const refused = await post("", card("Blastoise"));
    assert.equal(refused.status, 402);
    const body = await refused.json();
    assert.equal(body.reason, "vpn");
    assert.match(body.error, /VPN/);
});

test("one browser gets one free search a day, whichever account is signed in", async t => {
    const { post } = await serve(t, async () => found);
    assert.equal((await post("", card("Blastoise"), "a", "shared-browser")).status, 200);
    const second = await post("", card("Ampharos"), "b", "shared-browser");
    assert.equal(second.status, 402);
    assert.equal((await second.json()).reason, "shared");
});

test("accounts on the unlimited list search without limits and still own their searches", async t => {
    const previous = process.env.POKESCOUT_UNLIMITED_EMAILS;
    process.env.POKESCOUT_UNLIMITED_EMAILS = " Owner@Example.com , staff@example.com";
    t.after(() => { if (previous === undefined) delete process.env.POKESCOUT_UNLIMITED_EMAILS; else process.env.POKESCOUT_UNLIMITED_EMAILS = previous; });
    const { post, seen, balance } = await serve(t, async () => found, async () => 0, async () => true);
    for (const name of ["Blastoise", "Ampharos", "Lugia"]) assert.equal((await post("", card(name), "owner")).status, 200, "no search-credit or VPN limit");
    assert.equal((await post("/run/stop", { searchId: seen[2] }, "owner")).status, 204);
    assert.equal((await post("/run/stop", { searchId: seen[2] }, "someone")).status, 404);
    assert.equal((await balance.status("owner")).freeToday, true, "unlimited searches don't use up the free search");
    assert.equal((await post("", card("Celebi"), "someone")).status, 402, "everyone else keeps the normal limits");
});

test("unreadable provider costs pause free searches", async t => {
    let failed = false;
    const { post } = await serve(t, async () => ({ candidates: [] }), async () => { if (failed) throw new Error("unavailable"); return 0; });
    assert.equal((await post("", card("Lugia"))).status, 200);
    failed = true;
    const refused = await post("", card("Ampharos"));
    assert.equal(refused.status, 503);
    assert.equal((await refused.json()).reason, "unavailable");
});
