import { PHOTO_GRADES_SHOWN } from "../../shared/photo-grades.ts";
import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import type { FlipMarket } from "../../shared/calculators/market.ts";
import type { CardValue } from "../../shared/market-value.ts";
import type { SavedGrade } from "../../shared/collection/saved-grade.ts";
import type { CardSearchResponse } from "../../shared/card-search.ts";
import type { WorkflowOutcome } from "../../shared/search-pipeline.ts";
import { FLIP_DEFAULTS } from "../../shared/calculators/market.ts";
import { auctionsRouter } from "../../server/auctions/router.ts";
import { sellerKey } from "../../server/db/observations.ts";
import { flipsRouter } from "../../server/flips/router.ts";
import { createFlipSearches } from "../../server/flips/saved.ts";
import { findRecord, flipRecord, flipSettings, valueRecord, type SavedSearch } from "../../server/history/record.ts";
import { putAway } from "../../server/history/put-away.ts";
import { historyRoutes } from "../../server/history/routes.ts";
import { PAGE, pastSearches, remember } from "../../server/history/store.ts";
import { unfinishedSearches } from "../../server/history/unfinished.ts";
import { SearchInterpretationError } from "../../server/search/interpret.ts";
import { cardSearchRoutes } from "../../server/search/routes.ts";
import { createSearchRuns } from "../../server/search/search-run.ts";
import { localApi } from "../../server/lib/local-api.ts";
import { searchPicture } from "../../server/search/catalog/past-picture.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const key = (name: string) => sellerKey({ username: name })!;
const listing = (n: number, itemCents: number) => ({ itemId: `v1|10000000000${n}|0`, title: `Copy ${n}`, url: `https://www.ebay.com/itm/10000000000${n}`, itemCents, shippingCents: 0, acceptsOffers: false });
const market = (over: Partial<FlipMarket> = {}): FlipMarket => ({ label: "Delta Reign", searchedAt: "2026-12-23T18:00:00.000Z", next: "more", coverage: { priced: 1, cards: 2, next: 1, uncheckedCopies: 0 }, cards: [{
    id: "card-1", name: "Eevee", set: "Delta Reign", number: "114/103", imageUrl: "https://i.ebayimg.com/seller.jpg", condition: { kind: "raw", label: "Near Mint" },
    resale: { cents: 20_000, sales: 40, salesPerDay: 2 } as never, listings: [listing(1, 6_000), listing(2, 9_000)] }], ...over });
const sellers = new Map([[listing(1, 0).itemId, key("alice")], [listing(2, 0).itemId, key("bob")]]);
const flip = (n = 1, over: Partial<FlipMarket> = {}) => flipRecord(uuid(n), "delta reign", market(over), sellers, FLIP_DEFAULTS, new Date());
const value = (condition: "NM" | "LP" | "any" = "NM") => ({ printing: { catalogId: "pkmnprices-1", cardId: 1, name: "Gengar ex", number: "154/128", set: "30th Celebration", finish: "holo", edition: null, variant: "Holofoil", image: "https://img.example/g.png" },
    target: { kind: "raw", condition }, estimate: { price: 151.25 }, sales: [{ title: "SELLER WORDS" }], mix: { NM: .5, LP: .5 }, tcgplayer: [{ condition: "NM", price: 186 }, { condition: "LP", price: 150 }], conditions: [], checkedAt: "2026-12-23T18:00:00Z", notes: [] }) as unknown as CardValue;
/** Minutes after the searches in these tests. */
const soon = () => Date.parse("2026-12-23T18:10:00Z");
const temp = () => fs.mkdtemp(path.join(os.tmpdir(), "past-searches-"));

test("a flip search keeps its copies apart from the card, so a deleted seller's copy goes and the rest stays", async () => {
    const row = flip();
    assert.deepEqual(row.entry.result, { kind: "flip", flips: 1, bestProfitCents: (row.entry.result as { bestProfitCents: number }).bestProfitCents });
    assert.ok((row.entry.result as { bestProfitCents: number }).bestProfitCents > 0);
    // No seller's words, links or photos outside the copies, and nothing that names a seller anywhere.
    assert.doesNotMatch(JSON.stringify([row.entry, row.search]), /Copy 1|ebay/);
    assert.doesNotMatch(JSON.stringify(row), /alice|bob/);
    const directory = await temp(), store = pastSearches(directory, undefined, undefined, soon);
    await store.save("me", row);
    const itemIds = async () => { const found = await store.get("me", uuid(1)); return found!.search.kind === "flip" ? found!.search.market.cards[0]!.listings.map(copy => copy.itemId) : null; };
    assert.equal((await itemIds())!.length, 2);
    await store.purgeSellers([key("Alice")]);
    assert.deepEqual(await itemIds(), [listing(2, 0).itemId]);
});

test("eBay copies open for six hours; after that the entry opens as its summary, with nothing deleted", async () => {
    const directory = await temp(), read = Date.parse("2026-12-23T18:00:00Z"), hour = 60 * 60_000;
    const at = (hours: number) => pastSearches(directory, undefined, undefined, () => read + hours * hour);
    await at(0).save("me", flip());
    const listings = async (hours: number) => { const found = (await at(hours).get("me", uuid(1)))!; return [found.search.kind === "flip" && found.search.market.cards[0]!.listings.length, found.listingsExpired]; };
    assert.deepEqual(await listings(5.99), [2, false]);
    assert.deepEqual(await listings(6), [0, true]);
    const old = (await at(500).get("me", uuid(1)))!;
    assert.doesNotMatch(JSON.stringify(old), /Copy 1|ebay\.com/);
    assert.equal((old.entry.result as { flips: number }).flips, 1);
    assert.deepEqual(await listings(1), [2, false]);
    // Each copy goes by when eBay was read for it, not by when the search ended.
    const row = flip(2);
    await at(0).save("me", { ...row, copies: row.copies.map((copy, n) => n ? copy : { ...copy, readAt: new Date(read - 5 * hour).toISOString() }) });
    const mixed = (await at(2).get("me", uuid(2)))!;
    assert.equal(mixed.search.kind === "flip" && mixed.search.market.cards[0]!.listings.length, 1);
    assert.equal(mixed.listingsExpired, true);
    // Prices looked up in the price catalog aren't eBay listings.
    const looked = valueRecord({ ...value(), pokescout: { price: 160 } } as unknown as CardValue, new Date(read));
    await at(0).save("me", looked);
    assert.equal((looked.entry.result as { pokescoutCents: number }).pokescoutCents, 16_000);
    assert.equal((await at(500).get("me", looked.entry.id))!.listingsExpired, false);
});

test("no saved eBay copy is ever deleted for its age, only by its owner or the seller's own deletion", async () => {
    const directory = await temp(), read = Date.parse("2026-12-23T18:00:00Z"), hour = 60 * 60_000;
    const at = (hours: number) => pastSearches(directory, undefined, undefined, () => read + hours * hour);
    await at(0).save("me", flip(1));
    // Using history weeks later, then asking with an early clock, so a copy that is only hidden still shows.
    await at(500).save("me", valueRecord(value(), new Date(read)));
    await at(500).list("me"); await at(500).get("me", uuid(1));
    const { search } = (await at(1).get("me", uuid(1)))!;
    assert.equal(search.kind === "flip" && search.market.cards[0]!.listings.length, 2);
    const allowed = /^DELETE FROM dbo\.saved_search_(?:replaced_)?copies WHERE (?:seller_key|owner_id=@owner AND search_id) IN/, root = new URL("../../server/", import.meta.url);
    for (const name of await fs.readdir(root, { recursive: true })) if (name.endsWith(".ts")) {
        const source = await fs.readFile(new URL(name.replaceAll("\\", "/"), root), "utf8");
        for (const [found] of source.matchAll(/DELETE[^;`"]*saved_search_(?:replaced_)?copies[^;`"]*/g)) assert.match(found, allowed, name);
    }
});

test("saving a search again keeps the copies it replaces, which only a seller's deletion clears", async () => {
    const directory = await temp(), store = pastSearches(directory, undefined, undefined, soon), first = flip(1);
    const [stays, goes] = first.copies as [SavedSearch["copies"][number], SavedSearch["copies"][number]];
    await store.save("me", first);
    await store.save("me", first);
    const saved = async () => JSON.parse(await fs.readFile(path.join(directory, (await fs.readdir(directory)).find(name => name.endsWith(".json"))!), "utf8"))[0] as SavedSearch;
    assert.equal((await saved()).replaced, undefined, "the same copies again are not a second version");
    await store.save("me", { ...first, copies: [stays] });
    await store.save("me", { ...first, copies: [{ ...stays, readAt: "2026-12-23T18:05:00.000Z" }] });
    assert.deepEqual((await saved()).replaced, [goes, stays]);
    const { search } = (await store.get("me", uuid(1)))!;
    assert.equal(search.kind === "flip" && search.market.cards[0]!.listings.length, 1, "only the newest version is shown");
    await store.purgeSellers([goes.seller]);
    assert.deepEqual((await saved()).replaced, [stays]);
});

test("an auction search keeps what was asked and how many there were, never the auctions", async () => {
    const store = pastSearches(await temp(), undefined), saved: Promise<void>[] = [];
    let stopped: null | "interrupted" = null;
    const find = (async (_request: unknown, _id: string, send: (event: any) => void) => {
        send({ type: "auction", auction: { id: "v1|1|0", url: "https://www.ebay.com/itm/1", title: "SELLER WORDS", seller: "alice" } });
        send({ type: "done", shown: 1, checked: 4, nextEndTime: null, stopped });
    }) as never;
    const app = await server(store, [], app => app.use("/api/auctions", auctionsRouter({ find, audit: async () => {}, history: { save: (owner, row) => { const done = store.save(owner, row); saved.push(done); return done; } } })));
    const run = (extra: object = {}) => app.text("/api/auctions/run", { criteria: { name: "Charizard", set: "Base Set", number: "4/102", grader: "PSA", grade: "9" }, windowHours: 12, ...extra });
    try {
        await run();
        await run({ skip: ["v1|1|0"] });
        stopped = "interrupted"; await run();
        await Promise.all(saved);
        const { entries } = (await app.call("/api/history?kind=find")).body;
        assert.equal(entries.length, 1);
        assert.deepEqual([entries[0].name, entries[0].detail, entries[0].result], ["Charizard", "Base Set · 4/102 · PSA 9", { kind: "auctions", auctions: 1, windowHours: 12 }]);
        const opened = (await app.call("/api/history/" + entries[0].id)).body;
        assert.equal(opened.search.criteria.name, "Charizard");
        assert.doesNotMatch(JSON.stringify(opened), /SELLER WORDS|alice|ebay\.com/);
    } finally { app.close(); }
});

test("copies with no known seller are left out, and only the cheapest are kept", () => {
    assert.equal(flipRecord(uuid(1), "q", market(), new Map(), FLIP_DEFAULTS, new Date()).copies.length, 0);
    const many = Array.from({ length: 9 }, (_, n) => listing(n, 9_000 - n * 100)), all = new Map(many.map(({ itemId }) => [itemId, key("alice")]));
    const row = flipRecord(uuid(1), "q", market({ cards: [{ ...market().cards[0]!, listings: many }] }), all, FLIP_DEFAULTS, new Date());
    assert.deepEqual(row.copies.map(({ copy }) => "listing" in copy && copy.listing.itemCents), [8_200, 8_300, 8_400, 8_500, 8_600]);
});

test("a person's own goals decide what counts as a flip; nonsense falls back to the defaults", () => {
    assert.equal(flipSettings({ targets: { minProfitCents: "lots" } }), FLIP_DEFAULTS);
    assert.equal(flipSettings(undefined), FLIP_DEFAULTS);
    const strict = flipSettings({ targets: { minProfitCents: 1_000_000 } });
    assert.equal(strict.targets.minProfitCents, 1_000_000);
    assert.deepEqual(flipRecord(uuid(1), "q", market(), sellers, strict, new Date()).entry.result, { kind: "flip", flips: 0, bestProfitCents: null });
});

test("one card looked up for two conditions in a day is one line, showing the last", async () => {
    const store = pastSearches(await temp(), undefined, undefined, soon), at = new Date("2026-12-23T18:00:00Z");
    await store.save("me", valueRecord(value("NM"), at));
    await store.save("me", valueRecord(value("any"), new Date("2026-12-23T19:00:00Z")));
    const rows = await store.list("me");
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0]!.result, { kind: "value", pokescoutCents: null, tcgplayerCents: 16_800, estimateCents: 15_125 });
    assert.match(rows[0]!.detail, /Any condition$/);
    assert.doesNotMatch(JSON.stringify(await store.get("me", rows[0]!.id)), /SELLER WORDS/);
    // The next Central day is a new line: 05:30 UTC is still the 23rd there, 06:30 isn't.
    assert.equal(valueRecord(value(), new Date("2026-12-24T05:30:00Z")).entry.id, rows[0]!.id);
    assert.notEqual(valueRecord(value(), new Date("2026-12-24T06:30:00Z")).entry.id, rows[0]!.id);
});

test("a Find search is kept once it settles, not while it waits for a choice", () => {
    const data = { searchId: uuid(3), searched: 40, verified: [], candidates: [], shippingDestination: "60601" } as unknown as CardSearchResponse;
    const outcome = (status: WorkflowOutcome["status"]) => ({ status, note: "", reviews: {}, evaluation: null, criteria: { name: "Charizard", set: "Base Set", number: "4/102", grader: "PSA", grade: "9", edition: "unlimited", finish: "holo" },
        groups: [{ key: "k", card: { name: "Charizard", set: "Base Set", number: "4/102", image: "https://img.example/c.png" }, criteria: { set: "Base Set", number: "4/102" }, listingIds: [] }] }) as unknown as WorkflowOutcome;
    assert.equal(findRecord(uuid(3), data, outcome("needs-selection"), new Date()), null);
    const { entry, search } = findRecord(uuid(3), data, outcome("limited"), new Date())!;
    assert.equal(entry.detail, "Base Set · 4/102 · Unlimited · PSA 9");
    assert.deepEqual(entry.result, { kind: "find", bestCents: null, copies: 0 });
    assert.equal(search.kind === "find" && search.complete, false);
});

test("a search that ends without an answer is one line that says why, beside the card's good search, and goes once the same search works", async t => {
    const marks = putAway(await temp()), store = pastSearches(await temp(), undefined, undefined, soon, marks), unfinished = unfinishedSearches(store, marks);
    const app = await server(store, [], undefined, marks);
    t.after(app.close);
    const criteria = { name: "Blastoise", set: "Base Set", number: "2/102" }, list = async () => (await app.call("/api/history")).body.entries as { id: string; name: string; result: { kind: string } }[];
    await store.save("me", findRecord(uuid(1), { searched: 9, verified: [], candidates: [] } as unknown as CardSearchResponse, { status: "no-listings", criteria, reviews: {}, groups: [], evaluation: null } as unknown as WorkflowOutcome, new Date("2026-12-23T18:00:00Z"))!);
    await unfinished.failed("me", criteria, "eBay is temporarily limiting listing searches. Try again later.");
    await unfinished.failed("me", { ...criteria, name: "blastoise " }, "The search could not finish.");
    await unfinished.failed(null, { name: "Nobody's" }, "Not saved.");
    assert.deepEqual((await list()).map(entry => entry.result.kind), ["unfinished", "find"]);
    const [{ id }] = await list() as [{ id: string }], opened = (await app.call("/api/history/" + id)).body;
    assert.deepEqual([opened.search.reason, opened.search.criteria.set, opened.listingsExpired], ["The search could not finish.", "Base Set", false]);
    await unfinished.worked("me", { name: "Blastoise", number: "4/102" });
    assert.equal((await list()).length, 2, "another search working says nothing about this one");
    await unfinished.worked("me", criteria);
    assert.deepEqual((await list()).map(entry => entry.result.kind), ["find"]);
    await unfinished.failed("me", criteria, "Down again.");
    assert.equal((await list()).length, 2, "it is back when it fails again");
});

test("words Find can't read are kept with the reason, and a failed run tells once", async t => {
    const told: unknown[] = [];
    let answer: () => unknown = () => { throw new SearchInterpretationError("This search supports one English card."); };
    const app = await server(pastSearches(await temp()), [], app => app.use("/api/card-search", cardSearchRoutes({ prepare: async () => answer() as never, read: (...args) => { told.push(args); } })));
    t.after(app.close);
    const ask = (input: string) => app.call("/api/card-search/interpret", "POST", { input });
    await ask(" Pikachu 58/102 yellow cheeks ");
    answer = () => { throw new SearchInterpretationError("Search interpretation is unavailable.", "INTERPRETATION_UNAVAILABLE", 503); };
    await ask("Pikachu 58/102");
    answer = () => ({ criteria: {} });
    await ask("Pikachu 58/102");
    assert.deepEqual(told, [["me", "Pikachu 58/102 yellow cheeks", { reason: "This search supports one English card.", invalid: true }],
        ["me", "Pikachu 58/102", { reason: "Search interpretation is unavailable.", invalid: false }], ["me", "Pikachu 58/102", null]]);

    const failed: unknown[] = [], runs = createSearchRuns({ search: async () => { throw new Error("offline"); }, failed: (_id, criteria, reason) => { failed.push([criteria.name, reason]); }, replay: () => "off" });
    t.mock.method(console, "error", () => {});
    await runs.start(uuid(3), { kind: "new", criteria: { name: "Blastoise", set: "Base Set", number: "2/102" } });
    for (let n = 0; n < 200 && !failed.length; n++) await new Promise(resolve => { setTimeout(resolve, 20); });
    assert.deepEqual(failed, [["Blastoise", "The search stopped before any listings arrived. Try the search again."]]);
});

async function server(store: ReturnType<typeof pastSearches>, grades: SavedGrade[] = [], extra?: (app: express.Express) => void, given?: ReturnType<typeof putAway>) {
    const marks = given ?? putAway(await temp());
    const app = express().use(express.json());
    let account: { id: string } | undefined = { id: "me" };
    app.use((_req, res, next) => { res.locals.account = account; next(); });
    app.use("/api/history", historyRoutes({ searches: store, marks, grades: { list: async owner => owner === "me" ? grades : [] } }));
    extra?.(app);
    const listener = app.listen(0, "127.0.0.1");
    await once(listener, "listening");
    const base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
    return { as: (id?: string) => { account = id ? { id } : undefined; }, close: () => listener.close(),
        text: async (url: string, body: unknown, accept = "*/*") => (await fetch(base + url, { method: "POST", headers: { "content-type": "application/json", accept }, body: JSON.stringify(body) })).text(),
        call: async (url: string, method = "GET", body?: unknown) => { const answer = await fetch(base + url, { method, ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) }); return { status: answer.status, body: await answer.json() as any }; } };
}
const grade = (n: number, at: string): SavedGrade => ({ id: uuid(900 + n), gradedAt: at, title: null, card: { name: "Umbreon VMAX", set: "Evolving Skies", number: "215/203" }, psa: 9, cgc: 9.5, condition: "NM", thumbnailUrl: null, notes: null, answers: [] });

test("the list joins searches and grades by date, filters, and belongs only to its owner", async () => {
    const store = pastSearches(await temp(), undefined, undefined, soon);
    await store.save("me", flip(1));
    await store.save("me", valueRecord(value(), new Date("2026-12-23T20:00:00Z")));
    const app = await server(store, [grade(1, "2026-12-23T19:00:00.000Z")]);
    try {
        const kinds = async (query = "") => (await app.call("/api/history" + query)).body.entries.map((entry: any) => entry.kind);
        assert.deepEqual(await kinds(), ["value", "grade", "flip"]);
        assert.deepEqual(await kinds("?kind=grade"), ["grade"]);
        assert.deepEqual(await kinds("?kind=flip"), ["flip"]);
        assert.deepEqual(await kinds("?q=UMBREON%20evolving"), ["grade"]);
        assert.deepEqual(await kinds("?q=100%25"), []);
        assert.deepEqual(await kinds("?q=gengar%20near%20mint"), ["value"]);
        assert.deepEqual(await kinds(PHOTO_GRADES_SHOWN ? "?q=psa%209" : "?q=umbreon%20near%20mint"), ["grade"]);
        assert.deepEqual(await kinds("?q=psa%209&kind=flip"), []);
        const { cards } = (await app.call("/api/history/cards")).body;
        assert.deepEqual(cards.map(({ kinds, name, set, states }: any) => [kinds[0], name, set, states]), [["value", "Gengar ex", "30th Celebration", ["Near mint"]], ["grade", "Umbreon VMAX", "Evolving Skies", PHOTO_GRADES_SHOWN ? ["PSA 9", "CGC 9.5"] : ["Near mint"]], ["flip", "Delta Reign", "Delta Reign", []]]);
        assert.equal((await app.call("/api/history/" + uuid(1))).body.search.market.cards[0].listings.length, 2);
        assert.equal((await app.call("/api/history/nope")).status, 404);
        app.as("someone-else");
        assert.deepEqual(await kinds(), []);
        assert.deepEqual((await app.call("/api/history/cards")).body, { cards: [] });
        assert.equal((await app.call("/api/history/" + uuid(1))).status, 404);
        await app.call("/api/history", "PATCH", { ids: [uuid(1)], put: "deleted" });
        app.as();
        assert.equal((await app.call("/api/history")).status, 401);
        app.as("me");
        assert.deepEqual(await kinds(), ["value", "grade", "flip"], "another account can't delete it");
        const put = (ids: string[], put: unknown) => app.call("/api/history", "PATCH", { ids, put });
        assert.equal((await put(["x"], "deleted")).status, 400);
        assert.equal((await put([uuid(1)], "gone")).status, 400);
        assert.equal((await put([uuid(1)], "deleted")).status, 200);
        assert.deepEqual(await kinds(), ["value", "grade"]);
        assert.equal((await app.call("/api/history/" + uuid(1))).status, 404);
        assert.ok(await store.get("me", uuid(1)), "a deleted search is only hidden");
        await put([uuid(1)], null);
        assert.deepEqual(await kinds(), ["value", "grade", "flip"], "Undo brings it back");
    } finally { app.close(); }
});

test("archived ones leave the list for the archive, a search still finds them, and looking one up again brings it back", async () => {
    const marks = putAway(await temp()), store = pastSearches(await temp(), undefined, undefined, soon, marks);
    await store.save("me", flip(1));
    await store.save("me", valueRecord(value(), new Date("2026-12-23T20:00:00Z")));
    const app = await server(store, [grade(1, "2026-12-23T19:00:00.000Z")], undefined, marks);
    try {
        const list = async (query = "") => { const { entries, archived } = (await app.call("/api/history" + query)).body; return [entries.map((entry: any) => entry.kind + (entry.archived ? "*" : "")), archived]; };
        const put = (ids: string[], put: unknown) => app.call("/api/history", "PATCH", { ids, put });
        await put([uuid(1), uuid(901)], "archived");
        assert.deepEqual(await list(), [["value"], 2]);
        assert.deepEqual(await list("?archived=1"), [["grade*", "flip*"], 2]);
        assert.deepEqual(await list("?archived=1&kind=flip"), [["flip*"], 2]);
        assert.deepEqual(await list("?q=eevee%20umbreon"), [[], 2]);
        assert.deepEqual(await list("?q=umbreon"), [["grade*"], 2]);
        await put([uuid(901)], "deleted");
        assert.deepEqual((await app.call("/api/history/cards")).body.cards.map((card: any) => [card.kinds[0], card.archived]), [["value", undefined], ["flip", true]]);
        assert.deepEqual(await list("?archived=1"), [["flip*"], 1]);
        assert.deepEqual(await list("?q=umbreon"), [[], 1]);
        // Undo puts a deleted one back where it was: the archive.
        await put([uuid(901)], "archived");
        assert.deepEqual(await list("?archived=1"), [["grade*", "flip*"], 2]);
        await store.save("me", flip(1));
        assert.deepEqual(await list(), [["value", "flip"], 1]);
    } finally { app.close(); }
});

test("while Flip is hidden its saved searches are in no list, count or search box, and stay saved", async () => {
    const marks = putAway(await temp()), store = pastSearches(await temp(), undefined, undefined, soon, marks);
    // More flips than a page holds, all newer, so a page can't come back short.
    for (let n = 1; n <= PAGE + 1; n++) await store.save("me", flip(n, { searchedAt: `2026-12-24T18:${String(n % 60).padStart(2, "0")}:00.000Z` }));
    await store.save("me", valueRecord(value(), new Date("2026-12-23T20:00:00Z")));
    const app = await server(store, [grade(1, "2026-12-23T19:00:00.000Z")], undefined, marks);
    try {
        const list = async (query: string) => { const { entries, archived, next } = (await app.call("/api/history?hide=flip" + query)).body; return [entries.map((entry: any) => entry.kind), archived, next]; };
        await app.call("/api/history", "PATCH", { ids: [uuid(1), uuid(901)], put: "archived" });
        assert.deepEqual(await list(""), [["value"], 1, null]);
        assert.deepEqual(await list("&archived=1"), [["grade"], 1, null]);
        assert.deepEqual(await list("&q=eevee"), [[], 1, null]);
        assert.deepEqual(await list("&kind=flip"), [[], 1, null]);
        assert.deepEqual((await app.call("/api/history/cards?hide=flip")).body.cards.map((card: any) => card.kinds[0]), ["value", "grade"]);
        assert.equal((await app.call("/api/history?archived=1")).body.archived, 2, "nothing was removed");
        assert.equal((await app.call("/api/history?kind=flip")).body.entries.length, PAGE);
    } finally { app.close(); }
});

test("older entries come a page at a time with none missed or repeated", async () => {
    const store = pastSearches(await temp(), undefined, undefined, soon), count = PAGE + 5;
    for (let n = 0; n < count; n++) await store.save("me", flip(n + 1, { searchedAt: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString() }));
    const app = await server(store, [grade(1, "2026-11-01T00:00:00.000Z")]);
    try {
        const first = (await app.call("/api/history")).body, second = (await app.call("/api/history?before=" + encodeURIComponent(first.next))).body;
        assert.equal(first.entries.length, PAGE);
        assert.equal(second.next, null);
        assert.equal(new Set([...first.entries, ...second.entries].map((entry: any) => entry.id)).size, count + 1);
    } finally { app.close(); }
});

test("a flip answer is saved for the person who asked; seeing it again, or pricing more of it, updates the same line", async () => {
    const saved: [string, SavedSearch][] = [], store = pastSearches(await temp(), undefined, undefined, soon);
    const find = createFlipSearches({ start: async () => ({ market: market(), sellers, more: async () => market({ label: "Delta Reign, more" }) }) });
    const app = await server(store, [], app => app.use("/api/flips", flipsRouter({ enabled: true, find, history: { save: async (owner, row) => { saved.push([owner, row]); } } })));
    try {
        const first = await app.call("/api/flips/search", "POST", { query: "delta reign" });
        assert.doesNotMatch(JSON.stringify(first.body), new RegExp(key("alice")), "sellers' fingerprints stay on the server");
        await app.call("/api/flips/search", "POST", { query: "delta reign" });
        await app.call("/api/flips/search", "POST", { query: "delta reign", more: true });
        await app.call("/api/flips/search", "POST", { query: "delta reign", fresh: true });
        assert.deepEqual(saved.map(([owner]) => owner), ["me", "me", "me", "me"]);
        const ids = saved.map(([, row]) => row.entry.id);
        assert.equal(new Set(ids.slice(0, 3)).size, 1);
        assert.notEqual(ids[3], ids[0]);
        assert.equal(saved[2]![1].copies.length, 2);
        // The page reads its answer as it comes in; that one is saved too, and names no seller either.
        assert.doesNotMatch(await app.text("/api/flips/search", { query: "delta reign", fresh: true }, "application/x-ndjson"), new RegExp(key("alice")));
        assert.equal(saved.length, 5);
        assert.equal(new Set(saved.map(([, row]) => row.entry.id)).size, 3);
    } finally { app.close(); }
});

test("a history that can't be written never fails the search, and nothing is saved without an owner", async () => {
    const quiet = console.error; console.error = () => {};
    try { await remember({ save: async () => { throw new Error("offline"); } }, "me", () => flip()); } finally { console.error = quiet; }
    await remember({ save: async () => assert.fail("no owner") }, null, () => flip());
});

test("opening an unfinished Find search only reads the saved copy: nothing is resumed, sent out or written", async () => {
    const data = { searchId: uuid(7), searched: 40, verified: [], candidates: [], shippingDestination: "60601" } as unknown as CardSearchResponse;
    // "partial" is the state the live search page would retry.
    const outcome = { status: "partial", note: "", reviews: {}, evaluation: null, groups: [], criteria: { name: "Charizard", set: "Base Set", number: "4/102", grader: "raw" } } as unknown as WorkflowOutcome;
    const directory = await temp(), store = pastSearches(directory, undefined, undefined, soon), row = findRecord(uuid(7), data, outcome, new Date("2026-12-23T18:00:00Z"))!;
    const copy = { assessedBack: true as const, itemId: "v1|100000000007|0", title: "Charizard", url: "https://www.ebay.com/itm/100000000007", imageUrl: null, condition: "near-mint", psa: 8, cgc: 8, slab: null, totalCents: 41_250 };
    await store.save("me", { ...row, copies: [{ seller: key("alice"), readAt: row.entry.at, copy }] });
    const files = async () => Promise.all((await fs.readdir(directory)).sort().map(async name => [name, await fs.readFile(path.join(directory, name), "utf8")]));
    const before = await files(), app = await server(store), real = globalThis.fetch, outside: string[] = [];
    globalThis.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.hostname === "127.0.0.1") return real(input, init);
        outside.push(url.href);
        return Promise.reject(new Error("History must not call out."));
    };
    try {
        const first = await app.call("/api/history/" + uuid(7)), again = await app.call("/api/history/" + uuid(7));
        assert.equal(first.status, 200);
        assert.equal(first.body.entry.at, "2026-12-23T18:00:00.000Z", "it keeps the time it was checked");
        assert.equal(first.body.search.complete, false);
        assert.deepEqual(first.body.search.copies, [copy]);
        assert.deepEqual(again.body, first.body);
        await app.call("/api/history");
        assert.deepEqual(outside, []);
        assert.deepEqual(await files(), before);
    } finally { globalThis.fetch = real; app.close(); }
});

test("history has no way to run a search, a price lookup or a photo check", async () => {
    const root = new URL("../../server/history/", import.meta.url);
    for (const name of await fs.readdir(root)) {
        const source = await fs.readFile(new URL(name, root), "utf8");
        for (const [, from] of source.matchAll(/from "(\.\.\/[^"]+)"/g))
            assert.doesNotMatch(from!, /^\.\.\/(?:search|value|flips|ebay|ai|pricing|auctions)\//, `${name} imports ${from}`);
    }
});

test("the condition someone asked for is on the search's line", () => {
    const data = { searchId: uuid(3), searched: 40, verified: [], candidates: [], shippingDestination: "60601" } as unknown as CardSearchResponse;
    const detail = (criteria: object) => findRecord(uuid(3), data, { status: "complete", note: "", reviews: {}, evaluation: null, groups: [], criteria: { name: "Haunter", set: "Fossil", number: "6/62", ...criteria } } as unknown as WorkflowOutcome, new Date())!.entry.detail;
    assert.equal(detail({ grader: "raw", condition: "near-mint" }), "Fossil · 6/62 · Near mint");
    assert.equal(detail({ grader: "raw", condition: "any" }), "Fossil · 6/62");
});

test("a Find search that named its card up front still gets its picture, by the edition asked for", async () => {
    const store = pastSearches(await temp(), undefined, undefined, soon);
    const data = { searchId: uuid(3), searched: 40, verified: [], candidates: [], shippingDestination: "60601" } as unknown as CardSearchResponse;
    // The search never sorts listings into printings when the set and number are known, so there are no groups.
    const save = (n: number, criteria: object) => store.save("me", findRecord(uuid(n), data, { status: "complete", note: "", reviews: {}, evaluation: null, groups: [], criteria: { grader: "raw", ...criteria } } as unknown as WorkflowOutcome, new Date("2026-12-23T18:00:00Z"))!);
    await save(1, { name: "Growlithe", set: "Base Set", number: "28/102", edition: "unlimited", finish: "non-holo" });
    await save(2, { name: "Growlithe", set: "Base Set", number: "28/102", edition: "first-edition", finish: "non-holo" });
    await save(3, { name: "Growlithe" });
    const peek = async ({ number, full }: { number?: unknown; full?: unknown }) => { assert.equal(full, undefined, "a full look may pay for an AI reading"); return number ? { catalogId: "base1-28", name: "Growlithe", set: "Base Set", number: "28/102", year: 1999, finishes: ["non-holo" as const],
        art: { url: "https://assets.tcgdex.net/any.webp" }, photos: { unlimited: ["https://images.scrydex.com/u"] }, scans: [] } : null; };
    const app = express();
    app.use("/api", localApi);
    app.use((req, res, next) => { res.locals.account = { id: String(req.headers["x-me"] ?? "me") }; next(); });
    app.use("/api/history", historyRoutes({ searches: store, marks: putAway(await temp()), grades: { list: async () => [] }, picture: (criteria, signal) => searchPicture(criteria, signal, peek) }));
    const listener = app.listen(0, "127.0.0.1");
    await once(listener, "listening");
    try {
        const base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
        const get = async (path: string, me = "me") => { const answer = await fetch(base + path, { redirect: "manual", headers: { "x-me": me, "x-pokemon-flipper": "1" } }); return [answer.status, answer.ok ? (await answer.json() as { url: string | null }).url : null]; };
        const { entries } = await (await fetch(`${base}/api/history`, { headers: { "x-pokemon-flipper": "1" } })).json() as { entries: { id: string; imageUrl: string }[] };
        const path = (n: number) => entries.find(entry => entry.id === uuid(n))!.imageUrl;
        assert.deepEqual(await get(path(1)), [200, "https://images.scrydex.com/u"]);
        assert.deepEqual(await get(path(2)), [200, null], "another edition's picture is never shown for the one asked for");
        assert.deepEqual(await get(path(3)), [200, null]);
        assert.deepEqual(await get(path(1), "someone-else"), [404, null]);
        assert.equal(await searchPicture({ name: "Growlithe", set: "Base Set", number: "28/102" } as Parameters<typeof searchPicture>[0], undefined, peek), "https://images.scrydex.com/u");
    } finally { listener.close(); }
});
