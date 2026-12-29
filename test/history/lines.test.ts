import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import type { CopyNow, HistoryEntry, PastCopy } from "../../shared/history.ts";
import { latest } from "../../client/src/components/history/words.ts";
import { EbayError } from "../../server/ebay/api.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import { sellerKey } from "../../server/db/observations.ts";
import { cardOf, lines } from "../../server/history/lines.ts";
import { putAway } from "../../server/history/put-away.ts";
import { restore, withAsked, type SavedSearch } from "../../server/history/record.ts";
import { historyRoutes } from "../../server/history/routes.ts";
import { pastSearches } from "../../server/history/store.ts";
import { getProviderContext } from "../../server/lib/provider-context.ts";
import { copyNow } from "../../server/search/copy-now.ts";
import { listingSourceFingerprint } from "../../server/search/listing-source.ts";

const HOUR = 3_600_000, uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** One clock for the whole file, so entries made a moment apart keep the same age. */
const NOW = Date.now(), ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();
const find = (n: number, detail: string, hours = 1, name = "Charizard"): HistoryEntry => ({ id: uuid(n), kind: "find", at: ago(hours), name, detail, imageUrl: null, result: { kind: "find", bestCents: 68_900, copies: 2 } });
const value = (n: number, detail: string, hours = 1, name = "Charizard"): HistoryEntry => ({ id: uuid(n), kind: "value", at: ago(hours), name, detail, imageUrl: null, result: { kind: "value", pokescoutCents: 73_329, tcgplayerCents: null, estimateCents: null } });

test("a Find search and a price check are one line only for the same card in the same condition", () => {
    const same = (a: HistoryEntry, b: HistoryEntry) => JSON.stringify(cardOf(a)) === JSON.stringify(cardOf(b));
    assert.ok(same(find(1, "Base Set · 4/102 · Unlimited · Near mint"), value(2, "Base Set · 4/102 · Near Mint")));
    assert.ok(same(find(1, "Base Set · 4 · Near mint"), value(2, "Base Set · 4/102 · Unlimited · Near Mint")));
    assert.ok(same(find(1, "Base Set · 4/102"), value(2, "Base Set · 4/102 · Unlimited · Any condition")));
    assert.ok(same(find(1, "151 · 199/165 · PSA 10"), value(2, "151 · 199/165 · PSA 10")));
    for (const other of ["Base Set · 4/102 · 1st Edition · Near Mint", "Base Set · 4/102 · Shadowless · Near Mint", "Base Set · 4/102 · Reverse holo · Near Mint", "Base Set · 4/102 · Lightly Played", "Base Set · 4/102 · PSA 10",
        "Base Set · 5/102 · Near Mint", "Base Set 2 · 4/130 · Near Mint", "Base Set · 4/102 · Any condition"]) assert.ok(!same(find(1, "Base Set · 4/102 · Near mint"), value(2, other)), other);
    // Without a set or number only the very same search joins, and never a price check.
    assert.ok(same(find(1, "Near mint"), find(2, "Near mint")));
    assert.ok(!same(find(1, "Base Set · PSA 10"), value(2, "Base Set · PSA 10")));
    assert.ok(!same(find(1, "Base Set · 4/102"), { ...find(2, "Base Set · 4/102"), result: { kind: "auctions", auctions: 1, windowHours: 12 } }));
});

test("a line leads with the newest lookup, carries the newest of the other kind, and names them all", () => {
    const near = "Base Set · 4/102 · Near mint", [line, other] = lines([value(1, near, 1), value(2, near, 2), find(3, near, 3), find(4, near, 4), find(5, "Fossil · 5/62")]);
    assert.deepEqual([line!.id, line!.also?.id, line!.ids], [uuid(1), uuid(3), [1, 2, 3, 4].map(uuid)]);
    assert.deepEqual([other!.also, other!.ids], [undefined, undefined]);
    assert.equal(lines([value(1, near), find(2, near)], entry => entry.id === uuid(2)).length, 2);
});

test("a search for any condition shares a line with its card's newest price out of a slab, unless that condition has a search of its own", () => {
    const any = "Base Set · 2/102", near = `${any} · Near Mint`, ids = (entries: HistoryEntry[]) => lines(entries).map(line => line.ids?.map(id => Number(id.slice(-4))) ?? [Number(line.id.slice(-4))]);
    assert.deepEqual(ids([value(1, near, 1), find(2, any, 2)]), [[1, 2]]);
    assert.deepEqual(ids([find(1, any, 1), value(2, near, 2), value(3, `${any} · Lightly Played`, 3)]), [[1, 2], [3]]);
    assert.deepEqual(ids([value(1, near, 1), find(2, near, 2), find(3, any, 3)]), [[1, 2], [3]]);
    assert.deepEqual(ids([value(1, `${any} · PSA 9`, 1), find(2, any, 2)]), [[1], [2]]);
    assert.deepEqual(ids([value(1, `${any} · 1st Edition · Near Mint`, 1), find(2, any, 2)]), [[1], [2]]);
    // A search for one condition isn't about the price of another.
    assert.deepEqual(ids([value(1, near, 1), find(2, `${any} · Damaged`, 2)]), [[1], [2]]);
    // It moves up with its newest lookup.
    assert.deepEqual(ids([value(1, near, 1), find(2, "Fossil · 5/62", 2), find(3, any, 3)]), [[1, 3], [2]]);
});

const auctions = (n: number, hours: number, asked: Partial<CardSearchRequest> = {}, windowHours: number | null = 12): HistoryEntry => withAsked({ ...find(n, "151 · 232/091", hours, "Mew ex"), result: { kind: "auctions", auctions: 0, windowHours } },
    { kind: "auctions", criteria: { name: "Mew ex", set: "151", number: "232/091", ...asked }, catalogId: null, windowHours, auctions: 0, complete: true });
const idsOf = (entries: HistoryEntry[]) => lines(entries).map(line => line.ids?.map(id => Number(id.slice(-4))) ?? [Number(line.id.slice(-4))]);

test("the same auction search run again is one line, showing the newest, and joins nothing else", () => {
    const mew = "151 · 232/091";
    assert.deepEqual(idsOf([value(1, `${mew} · Near Mint`, 1, "Mew ex"), auctions(2, 2), auctions(3, 3, { finish: "any", maxPrice: null, name: "MEW ex" }), find(4, mew, 4, "Mew ex")]), [[1, 4], [2, 3]]);
});

test("an auction search that asked for anything else is a line of its own, and says what", () => {
    for (const [asked, says] of [[{ maxPrice: 20 }, "Up to $20"], [{ maxPrice: 200 }, "Up to $200"], [{ minPrice: 5.5 }, "From $5.50"], [{ minPrice: 5, maxPrice: 1_200 }, "$5 to $1,200"], [{ finish: "holo" }, "Holo"], [{ year: 2023 }, "2023"]] as const) {
        const other = auctions(2, 2, asked);
        assert.deepEqual(idsOf([auctions(1, 1), other, auctions(3, 3, asked)]), [[1], [2, 3]], says);
        assert.equal(other.limits, says);
    }
    assert.deepEqual(idsOf([auctions(1, 1), auctions(2, 2, {}, 10), auctions(3, 3)]), [[1, 3], [2]]);
    assert.deepEqual(idsOf([auctions(1, 1, { maxPrice: 20 }), auctions(2, 2, { maxPrice: 200 })]), [[1], [2]]);
    // One whose search can't be read may have asked for anything.
    const { same: _same, ...unread } = auctions(2, 2);
    assert.deepEqual(idsOf([auctions(1, 1), unread, { ...unread, id: uuid(3) }]), [[1], [2], [3]]);
    // Nor can two that didn't save their time window be told apart.
    assert.deepEqual(idsOf([auctions(1, 1, {}, null), auctions(2, 2), auctions(3, 3, {}, null)]), [[1], [2], [3]]);
});

test("only true reruns share a line or a place among the last few, whatever a search leaves unsaved", () => {
    const cap = { maxPrice: 20 }, { same: _eight, limits: _limits, ...bare } = auctions(10, 10, cap);
    const all = [auctions(1, 1, cap), auctions(2, 2, cap), auctions(3, 3, cap, 10), auctions(4, 4, { maxPrice: 200 }), auctions(5, 5, { minPrice: 5, maxPrice: 20 }), auctions(6, 6, { ...cap, finish: "holo" }), auctions(7, 7, { ...cap, year: 2023 }),
        auctions(8, 8, cap, null), auctions(9, 9, cap, null), bare, { ...bare, id: uuid(11), at: ago(11) }];
    assert.deepEqual(idsOf(all), [[1, 2], [3], [4], [5], [6], [7], [8], [9], [10], [11]]);
    const few = (from: number) => latest(all.slice(from)).map(entry => Number(entry.id.slice(-4)));
    assert.deepEqual([few(0), few(7), few(8)], [[1, 3, 4], [8, 9, 10], [9, 10, 11]]);
});

test("a damaged entry never keeps the others from the list, and stays saved", async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "damaged-")), store = pastSearches(directory, undefined), logged = t.mock.method(console, "error", () => {});
    for (const n of [1, 2, 3]) await store.save("me", saved(find(n, "Base Set · 4/102", n)));
    const [name] = (await fs.readdir(directory)).filter(file => file.endsWith(".json")), file = path.join(directory, name!), rows = JSON.parse(await fs.readFile(file, "utf8")) as SavedSearch[];
    delete (rows.find(row => row.entry.id === uuid(2))!.entry as Partial<HistoryEntry>).result;
    rows.find(row => row.entry.id === uuid(3))!.search = { kind: "auctions", criteria: { name: {} }, windowHours: 12 } as never;
    const damaged = JSON.stringify(rows);
    await fs.writeFile(file, damaged);
    assert.deepEqual((await store.list("me")).map(entry => entry.id), [uuid(1), uuid(3)]);
    assert.equal(logged.mock.callCount(), 2);
    assert.equal(await fs.readFile(file, "utf8"), damaged);
});

test("the list reads what each auction and unfinished search asked for from the saved search, older ones included", async () => {
    const store = pastSearches(await fs.mkdtemp(path.join(os.tmpdir(), "asked-")), undefined);
    const criteria = { name: "Mew ex", maxPrice: 20 }, bare = (n: number, result: HistoryEntry["result"]) => ({ ...find(n, "", n), result });
    await store.save("me", { entry: bare(1, { kind: "auctions", auctions: 1, windowHours: 12 }), search: { kind: "auctions", criteria, catalogId: null, windowHours: 12, auctions: 1, complete: true }, copies: [] });
    await store.save("me", { entry: bare(2, { kind: "unfinished" }), search: { kind: "unfinished", criteria, reason: "" }, copies: [] });
    await store.save("me", { entry: find(3, "", 3), search: { kind: "find", criteria, searched: 1, complete: true, copies: [] }, copies: [] });
    const rows = await store.list("me");
    assert.deepEqual(rows.map(row => row.limits), ["Up to $20", "Up to $20", undefined]);
    assert.deepEqual(rows.map(row => row.same !== undefined), [true, false, false]);
});

const copy = (n: number): PastCopy => ({ itemId: `v1|${n}|0`, title: `Copy ${n}`, url: `https://www.ebay.com/itm/${n}`, imageUrl: null, condition: "near-mint", psa: 8, cgc: 8, slab: null, totalCents: 68_900 });
const saved = (entry: HistoryEntry): SavedSearch => ({ entry, search: entry.kind === "find" ? { kind: "find", criteria: { name: entry.name }, searched: 9, complete: true, copies: [] } : { kind: "value", value: {} as never },
    copies: entry.kind === "find" ? [1, 2].map(n => ({ seller: sellerKey({ username: "alice" })!, readAt: entry.at, copy: { ...copy(n), assessedBack: true as const } })) : [] });

test("restoring a search preserves its history without showing unverified legacy raw picks", () => {
    const raw = { kind: "find" as const, criteria: { name: "Charizard" }, searched: 9, complete: true, copies: [] };
    const checked = { ...copy(2), assessedBack: true as const };
    assert.deepEqual(restore(raw, [copy(1), checked]), { ...raw, copies: [checked] });
    const graded = { ...raw, criteria: { ...raw.criteria, grader: "PSA" as const } };
    const slab = { ...copy(3), slab: "PSA 8" };
    assert.deepEqual(restore(graded, [slab]), { ...graded, copies: [slab] });
});
async function app(recheck: (copy: PastCopy, lookup: string) => Promise<CopyNow>, entries: HistoryEntry[]) {
    const temp = () => fs.mkdtemp(path.join(os.tmpdir(), "lines-")), store = pastSearches(await temp(), undefined);
    for (const entry of entries) await store.save("me", saved(entry));
    let owner = "me";
    const listener = express().use(express.json()).use((_req, res, next) => { res.locals.account = { id: owner }; next(); })
        .use("/api/history", historyRoutes({ searches: store, marks: putAway(await temp()), grades: { list: async () => [] }, recheck })).listen(0, "127.0.0.1");
    await once(listener, "listening");
    return { close: () => listener.close(), as: (id: string) => { owner = id; }, call: async (url = "", method = "GET", body?: unknown) => {
        const answer = await fetch(`http://127.0.0.1:${(listener.address() as AddressInfo).port}/api/history${url}`, { method, ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
        return { status: answer.status, body: await answer.json() as any };
    } };
}

test("the list shows one line a card under either filter, and a listing's price is never sent after six hours", async () => {
    const near = "Base Set · 4/102 · Near mint";
    const { call, close } = await app(async () => { throw new Error("not asked"); }, [find(1, near, 7), value(2, near, 1), find(3, "Fossil · 5/62", 1, "Gengar")]);
    try {
        const all = (await call()).body.entries;
        assert.deepEqual(all.map((entry: any) => [entry.id, entry.also?.id]).sort(), [[uuid(2), uuid(1)], [uuid(3), undefined]]);
        assert.deepEqual(all.find((entry: any) => entry.id === uuid(2)).also.result, { kind: "find", bestCents: null, copies: 2 });
        assert.equal(all.find((entry: any) => entry.id === uuid(3)).result.bestCents, 68_900);
        assert.equal((await call("/" + uuid(1))).body.entry.result.bestCents, null);
        for (const kind of ["find", "value"]) assert.ok((await call("?kind=" + kind)).body.entries.some((entry: any) => entry.id === uuid(2)), kind);
        assert.deepEqual((await call("?q=charizard")).body.entries.map((entry: any) => entry.ids), [[uuid(2), uuid(1)]]);
        assert.deepEqual((await call("/cards")).body.cards.map((card: any) => card.kinds).sort(), [["find"], ["value", "find"]]);
        // The archive counts cards, not lookups.
        await call("", "PATCH", { ids: [uuid(1), uuid(2)], put: "archived" });
        const archive = (await call("?archived=1")).body;
        assert.deepEqual([archive.archived, archive.entries.length, archive.entries[0].ids.length], [1, 1, 2]);
        assert.deepEqual((await call()).body.entries.map((entry: any) => entry.id), [uuid(3)]);
    } finally { close(); }
});

test("a recheck asks once about each copy still shown, under its own allowance, and changes nothing", async () => {
    const asked: string[] = [];
    const { call, close, as } = await app(async ({ itemId }, lookup) => { asked.push(`${lookup} ${itemId}`); if (itemId === "v1|2|0") throw new Error("eBay is down"); return { itemId, state: "here", totalCents: 70_000 }; },
        [find(1, "Base Set · 4/102", 1), find(2, "Fossil · 5/62", 7), value(3, "Fossil · 6/62")]);
    try {
        const before = (await call("/" + uuid(1))).body;
        assert.deepEqual((await call(`/${uuid(1)}/recheck`, "POST")).body, { copies: [{ itemId: "v1|1|0", state: "here", totalCents: 70_000 }, { itemId: "v1|2|0", state: "unknown" }] });
        assert.deepEqual(asked, [`${uuid(1)}-recheck v1|1|0`, `${uuid(1)}-recheck v1|2|0`]);
        assert.deepEqual((await call("/" + uuid(1))).body, before);
        assert.deepEqual((await call(`/${uuid(2)}/recheck`, "POST")).body, { copies: [] }, "too old to show, so nothing to ask");
        assert.equal((await call(`/${uuid(3)}/recheck`, "POST")).status, 404);
        as("someone-else");
        assert.equal((await call(`/${uuid(1)}/recheck`, "POST")).status, 404);
        assert.equal(asked.length, 2);
    } finally { close(); }
});

test("eBay's answer about a copy: still there, gone, a different listing now, or no price", async () => {
    const details = { id: "v1|1|0", title: "Copy 1", condition: "Ungraded", images: ["https://i.ebayimg.com/images/g/a/s-l1600.jpg"], price: 700, shipping: 5.5, availability: "ACTIVE" } as unknown as ListingDetails;
    const seen: unknown[] = [], ask = (over: Partial<ListingDetails> | Error, past: Partial<PastCopy> = { fingerprint: listingSourceFingerprint(details) }) => copyNow({ ...copy(1), ...past }, "lookup-1", new AbortController().signal,
        async (id, options) => { seen.push([id, options?.keepReserve, getProviderContext().searchId]); if (over instanceof Error) throw over; return { ...details, ...over }; }).then(({ itemId: _id, ...now }) => now);
    assert.deepEqual(await ask({}), { state: "here", totalCents: 70_550 });
    assert.deepEqual(seen, [["v1|1|0", true, "lookup-1"]]);
    assert.deepEqual(await ask({ price: 650 }), { state: "here", totalCents: 65_550 });
    assert.deepEqual(await ask({ availability: "UNAVAILABLE" }), { state: "gone" });
    assert.deepEqual(await ask(new Error("wrapped", { cause: new EbayError("not found", 404) })), { state: "gone" });
    await assert.rejects(ask(new EbayError("busy", 500)));
    assert.deepEqual(await ask({ images: ["https://i.ebayimg.com/images/g/b/s-l1600.jpg"] }), { state: "changed" });
    assert.deepEqual(await ask({ shipping: null }), { state: "unknown" });
    // Saved before the photos were noted: the title is all there is to go by.
    assert.deepEqual(await ask({ title: "Another card" }, {}), { state: "changed" });
    assert.deepEqual(await ask({}, {}), { state: "here", totalCents: 70_550 });
});
