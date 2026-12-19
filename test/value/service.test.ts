import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import express from "express";
import { catalogQueries, finishesOf, hasFirstEdition, printingFrom, printingOptions, valueCard, variantFor } from "../../server/value/service.ts";
import { parseSale, parseVolume } from "../../server/value/market-data.ts";
import { createSalesStore, MAX_ROWS, storeKey } from "../../server/value/sales-store.ts";
import { parseTarget, valueRoutes, VALUE_CREDIT_RESERVE } from "../../server/value/routes.ts";
import { PriceResearchBudgetError } from "../../server/pricing/research-budget.ts";

const fixture = (name: string) => JSON.parse(fs.readFileSync(new URL(`../fixtures/value/${name}`, import.meta.url), "utf8"));

test("the printing comes from the catalog's own variant label", () => {
    const detail = fixture("charizard-base-detail.json");
    assert.deepEqual(finishesOf(detail), ["holo"]);
    const printing = printingFrom(detail, "holo");
    assert.equal(printing.number, "4/102");
    assert.equal(printing.variant, "Holofoil");
    assert.equal(printing.edition, null);
    assert.throws(() => printingFrom(detail, "reverse-holo"), /no prices in this finish/);
});

// A store that keeps everything in memory.
const memory = () => { const saved = new Map<string, any>(); return { read: async (key: string) => saved.get(key) ?? null, write: async (key: string, value: any) => { saved.set(key, value); } }; };

test("a card value from recorded responses, graded: no title reads are asked", async () => {
    const pages: Record<string, unknown> = { "/cards/12927?currency=usd": fixture("charizard-base-detail.json") };
    const psa = fixture("charizard-base-psa8.json");
    const get = async (path: string) => pages[path] ?? (path.includes("/listings/ebay?") ? { ...psa, pagination: { has_more: false } } : null);
    let asked = 0;
    const value = await valueCard({ catalogId: "pkmnprices-12927", target: { kind: "graded", grader: "PSA", grade: "8", qualifier: null }, today: "2026-12-18" }, undefined,
        { get, sales: createSalesStore({ get, store: memory() }), read: async sales => { asked += sales.length; return { reads: new Map(), failed: false }; } });
    assert.equal(value.printing.finish, "holo");
    assert.equal(asked, 0);
    assert.ok(value.sales.every(sale => sale.reason !== null || sale.counted));
    assert.ok(value.estimate.price! > 1000);
    assert.equal(value.tcgplayer.length, 5);
    assert.deepEqual(value.notes, []);
});

test("an incomplete saved sales sample is identified without buying another page", async () => {
    const detail = fixture("charizard-base-detail.json"), page = fixture("charizard-base-psa8.json");
    const sales = page.data.map(parseSale).filter(Boolean);
    let providerReads = 0;
    const value = await valueCard({ catalogId: "pkmnprices-12927", target: { kind: "graded", grader: "PSA", grade: "8", qualifier: null }, today: "2026-12-18" }, undefined, {
        get: async () => { providerReads++; return detail; },
        sales: { load: async () => ({ sales, complete: false }) } as any,
        read: async () => ({ reads: new Map(), failed: false }),
    });
    assert.deepEqual(value.salesCoverage, { sampled: sales.length, complete: false });
    assert.match(value.estimate.basis, /limited saved sample/);
    assert.equal(providerReads, 1, "only the supplied cached card metadata was requested");
});

test("more sales are the Any condition evidence for the same printing, never extra NM votes", async () => {
    const row = parseSale(fixture("charizard-base-raw.json").data[0])!;
    const sales = ["NM", "LP", "HP", "1st Edition NM", "NM Lot"].map((label, index) =>
        ({ ...row, id: index + 1, itemId: String(100000000000 + index), title: "Charizard 4/102 " + label, price: 500 - index * 80 }));
    const value = await valueCard({ catalogId: "pkmnprices-12927", target: { kind: "raw", condition: "NM" }, today: "2026-12-18" },
        undefined, { get: async () => fixture("charizard-base-detail.json"), sales: { load: async () => ({ sales, complete: true }) },
            read: async () => ({ reads: new Map(), failed: false }) });
    assert.equal(value.estimate.price, 500);
    assert.deepEqual(value.sales.filter(row => row.counted).map(row => row.id), [1]);
    assert.deepEqual(value.anyConditionSaleIds, [3, 2, 1]);
});

test("targets: conditions, graders, half grades and qualifier tiers", () => {
    assert.deepEqual(parseTarget({ kind: "raw", condition: "LP" }), { kind: "raw", condition: "LP" });
    assert.deepEqual(parseTarget({ kind: "raw", condition: "any" }), { kind: "raw", condition: "any" });
    assert.equal(parseTarget({ kind: "raw", condition: "EX" }), null);
    assert.deepEqual(parseTarget({ kind: "graded", grader: "CGC", grade: 9.5 }), { kind: "graded", grader: "CGC", grade: "9.5", qualifier: null });
    assert.deepEqual(parseTarget({ kind: "graded", grader: "CGC", grade: "10", qualifier: "Pristine" }), { kind: "graded", grader: "CGC", grade: "10", qualifier: "Pristine" });
    assert.equal(parseTarget({ kind: "graded", grader: "PSA", grade: "10", qualifier: "Pristine" }), null);
    assert.equal(parseTarget({ kind: "graded", grader: "PSA", grade: "11" }), null);
});

// Printing search: what people type in a store.
const choice = (id: number, name: string, set: string, number = "2/102") => ({ catalogId: `pkmnprices-${id}`, name, set, number, finishes: [], score: 1, image: null });
const shadowless = { id: 19079, name: "Blastoise", number: "2", total_set_number: 102, set: { name: "Base Set (Shadowless)" }, prices: [
    { source: "tcgplayer", currency: "USD", variant: "1st Edition Holofoil", condition: "Near Mint", market_price: 4000 },
    { source: "tcgplayer", currency: "USD", variant: "Unlimited Holofoil", condition: "Near Mint", market_price: 700 }] };
const baseSet = { id: 12933, name: "Blastoise", number: "2", total_set_number: 102, set: { name: "Base Set" }, prices: [
    { source: "tcgplayer", currency: "USD", variant: "Holofoil", condition: "Near Mint", market_price: 300 }] };

test("printing search: name and set, name and number, and loose words each get a lookup", () => {
    assert.deepEqual(catalogQueries({ name: "blastoise base set" }).map(query => [query.name, query.set ?? null]),
        [["blastoise base set", null], ["blastoise", "base set"], ["blastoise base", "set"], ["blastoise", null]]);
    assert.deepEqual(catalogQueries({ name: "Charizard", number: "4/102", set: "Base Set" }).map(query => [query.name, query.number, query.set ?? null]),
        [["Charizard", "4/102", "Base Set"], ["Charizard", "4/102", null]]);
    const loose = catalogQueries({ name: "1999 pokemon charizard holo" });
    assert.equal(loose[1]!.name, "charizard");
    assert.ok(loose.length <= 4);
});

test("printing search: a typed name and set finds the card, with Shadowless 1st Edition as its own choice", async () => {
    const asked: unknown[] = [];
    const resolve = async (query: { name: string; set?: string }) => { asked.push(query); return query.set === "base set" ? { candidates: [choice(12933, "Blastoise", "Base Set"), choice(19079, "Blastoise", "Base Set (Shadowless)")] } : { candidates: [] }; };
    const get = async (path: string) => path.startsWith("/cards/19079") ? shadowless : baseSet;
    const options = await printingOptions({ name: "blastoise base set" }, undefined, resolve as never, (async () => null) as never, get);
    assert.deepEqual(options.map(option => [option.set, option.finish, option.firstEdition]),
        [["Base Set", "holo", false], ["Base Set (Shadowless)", "holo", false], ["Base Set (Shadowless)", "holo", true]]);
    assert.equal(asked.length, 2);
});

test("printing search: a year with no set goes through the dated catalog first", async () => {
    const year = async (query: { name: string; year: number }) => { assert.equal(query.year, 1999); assert.equal(query.name, "charizard"); return { candidates: [choice(1, "Charizard", "Base", "4/102")].map(item => ({ ...item, catalogId: "base1-4" })) }; };
    // The price catalog pads numbers ("004/102"); TCGdex doesn't. They still match.
    const resolve = async (query: { name: string; number?: string }) => ({ candidates: query.number === "4/102" ? [choice(12927, "Charizard", "Base Set", "004/102"), choice(99, "Charizard", "Base Set", "40/102")] : [] });
    const options = await printingOptions({ name: "1999 charizard holo" }, undefined, resolve as never, year as never, async () => baseSet);
    assert.deepEqual(options.map(option => option.catalogId), ["pkmnprices-12927"]);
});

test("Shadowless: Unlimited and 1st Edition are priced apart; a card with a 1st Edition reads every printing so unlabeled sales come too", async () => {
    assert.equal(variantFor(shadowless, "holo"), "Unlimited Holofoil");
    assert.equal(variantFor(shadowless, "holo", true), "1st Edition Holofoil");
    assert.equal(hasFirstEdition(shadowless, "holo"), true);
    assert.equal(hasFirstEdition(baseSet, "holo"), false);
    assert.equal(printingFrom(shadowless, "holo", true).edition, "first-edition");
    assert.throws(() => printingFrom(baseSet, "holo", true), /no 1st Edition prices/);
    const row = { id: 1, title: "Shadowless Blastoise 2/102", price: 500, currency: "USD", sold_at: "2026-12-10T00:00:00Z", variant: null, listing_url: "https://www.ebay.com/itm/123456789012" };
    assert.equal(parseSale(row)!.variant, null);
    assert.equal(parseSale(row)!.url, "https://www.ebay.com/itm/123456789012?nordt=true&orig_cvip=true");
    const page = { data: [row, { ...row, id: 2, variant: "1st Edition Holofoil", price: 4000 }], pagination: { has_more: false } };
    const paths: string[] = [];
    const store = createSalesStore({ get: async path => { paths.push(path); return page; }, store: memory() });
    const { sales } = await store.load({ cardId: 19079, variant: null, target: { kind: "raw", condition: "NM" } });
    assert.deepEqual(sales.map(sale => sale.id).sort(), [1, 2]);
    assert.ok(!paths[0]!.includes("variant="));
    const volume = { data: [{ date: "2026-12-10", currency: "USD", variant: null, graded: false, sales: 3, median: 500 }, { date: "2026-12-10", currency: "USD", variant: "Unlimited Holofoil", graded: false, sales: 1, median: 700 },
        { date: "2026-12-11", currency: "USD", variant: "1st Edition Holofoil", graded: false, sales: 1, median: 4000 }] };
    // An unfiltered day's unlabeled and labeled rows add up.
    assert.deepEqual(parseVolume(volume, "Unlimited Holofoil", false, true), [{ date: "2026-12-10", sales: 4, median: 550 }]);
    assert.deepEqual(parseVolume(volume, "Unlimited Holofoil", false).map(day => day.sales), [1]);
});

// A pretend PKMNPrices listings endpoint: `perDay` sales a day for 180 days, honoring period, sort, since and the cursor.
function fakeListings(perDay: number, today: string, extra: () => Json[] = () => [], every = 1) {
    const end = Date.parse(today), rows: Json[] = [];
    for (let back = 0; back < 180; back += every) for (let n = 0; n < perDay; n++) {
        const day = new Date(end - back * 86_400_000).toISOString().slice(0, 10);
        rows.push({ id: back * 1000 + n, title: "Charizard 4/102", price: 300, currency: "USD", sold_at: day, variant: "Holofoil", ingested_at: `${day}T01:00:00Z`, listing_url: `https://www.ebay.com/itm/${100000000000 + back * 1000 + n}` });
    }
    const paths: string[] = [];
    const get = async (path: string) => {
        paths.push(path);
        const query = new URL(path, "https://x").searchParams;
        if (query.get("since")) return { data: extra(), pagination: { has_more: false } };
        const days = Number(query.get("period")!.replace("d", "")), from = new Date(end - (days - 1) * 86_400_000).toISOString().slice(0, 10);
        const all = rows.filter(row => row.sold_at >= from).sort((x, y) => query.get("sort") === "date_asc" ? x.sold_at.localeCompare(y.sold_at) || x.id - y.id : y.sold_at.localeCompare(x.sold_at) || y.id - x.id);
        const start = Number(query.get("cursor") ?? 0);
        return { data: all.slice(start, start + 20), pagination: { has_more: start + 20 < all.length, next_cursor: String(start + 20) } };
    };
    return { get, paths };
}
type Json = Record<string, any>;

test("old saved samples resume from cached cursors without rebuying pages, even concurrently", async () => {
    const now = Date.parse("2026-12-18T12:00:00Z"), source = fakeListings(10, "2026-12-18"), saved = memory();
    const query = { cardId: 56789, variant: "Holofoil", target: { kind: "raw", condition: "NM" } as const };
    const base = `/cards/${query.cardId}/listings/ebay?graded=false&period=180d&sort=date_desc&limit=20&variant=Holofoil`;
    const pages = new Map<string, Json>();
    for (const suffix of ["", "&cursor=20", "&cursor=40"]) pages.set(base + suffix, await source.get(base + suffix));
    const sales = [...pages.values()].flatMap(page => page.data.map(parseSale).filter(Boolean));
    await saved.write(storeKey(query), { version: 1, checkpoint: "2026-12-18T01:00:00Z", filledAt: new Date(now).toISOString(),
        refreshedAt: new Date(now).toISOString(), complete: false, sales, unmirrored: [] });
    source.paths.length = 0;
    const store = createSalesStore({ get: source.get, store: saved, now: () => now, keep: async () => false, cachedPage: async path => pages.get(path) ?? null });
    const [first, second] = await Promise.all([store.load(query), store.load(query)]);
    assert.equal(first.sales.length, MAX_ROWS);
    assert.equal(second.sales.length, MAX_ROWS);
    assert.deepEqual(source.paths.map(path => new URL(path, "https://x").searchParams.get("cursor")), ["60", "80", "100"]);
    await store.load(query);
    assert.equal(source.paths.length, 3, "later lookups buy no additional old pages");
});

test("old samples with missing cached pages never re-buy the first page", async () => {
    const now = Date.parse("2026-12-18T12:00:00Z"), saved = memory();
    const query = { cardId: 56790, variant: "Holofoil", target: { kind: "raw", condition: "NM" } as const };
    await saved.write(storeKey(query), { version: 1, checkpoint: "2026-12-18T01:00:00Z", filledAt: new Date(now).toISOString(),
        refreshedAt: new Date(now).toISOString(), complete: false, sales: [], unmirrored: [] });
    let calls = 0;
    const store = createSalesStore({ get: async () => { calls++; throw new Error("unexpected purchase"); }, store: saved,
        now: () => now, keep: async () => false, cachedPage: async () => null });
    assert.equal((await store.load(query)).complete, false);
    assert.equal(calls, 0);
});

test("an exhausted lookup budget returns saved sales without dispatching more pages", async () => {
    const now = Date.parse("2026-12-18T12:00:00Z"), saved = memory(), source = fakeListings(10, "2026-12-18");
    const query = { cardId: 56791, variant: "Holofoil", target: { kind: "raw", condition: "NM" } as const };
    const page = await source.get("/cards/56791/listings/ebay?graded=false&period=180d&sort=date_desc&limit=20&variant=Holofoil");
    const sales = page.data.map(parseSale).filter(Boolean);
    await saved.write(storeKey(query), { version: 1, checkpoint: "2026-12-18T01:00:00Z", filledAt: new Date(now).toISOString(),
        refreshedAt: new Date(now).toISOString(), complete: false, sales, unmirrored: [], backfill: { cursor: "20", rows: 20 } });
    let attempts = 0;
    const store = createSalesStore({ get: async () => { attempts++; throw new PriceResearchBudgetError("limit", "LIMIT"); },
        store: saved, now: () => now, keep: async () => false });
    const value = await store.load(query);
    assert.equal(value.sales.length, sales.length);
    assert.equal(value.complete, false);
    assert.equal(attempts, 1);
});

test("a first lookup that reaches its budget retains the pages it bought", async () => {
    const now = Date.parse("2026-12-18T12:00:00Z"), saved = memory(), source = fakeListings(10, "2026-12-18");
    const query = { cardId: 56792, variant: "Holofoil", target: { kind: "raw", condition: "NM" } as const };
    let allowed = 2;
    const store = createSalesStore({ get: async path => {
        if (allowed-- <= 0) throw new PriceResearchBudgetError("limit", "LIMIT");
        return source.get(path);
    }, store: saved, now: () => now, keep: async () => false });
    const partial = await store.load(query);
    assert.equal(partial.sales.length, 40);
    assert.equal(partial.complete, false);
    assert.equal((await saved.read(storeKey(query))).sales.length, 40);
    assert.equal((await saved.read(storeKey(query))).backfill.cursor, "40");
    allowed = 4;
    const resumed = await store.load(query);
    assert.equal(resumed.sales.length, MAX_ROWS);
    assert.deepEqual(source.paths.map(path => new URL(path, "https://x").searchParams.get("cursor")), [null, "20", "40", "60", "80", "100"]);
});

test("the sales store: a first read takes only what the value needs, and later lookups, a week on too, ask only for new sales", async () => {
    let now = Date.parse("2026-12-18T12:00:00Z");
    const busy = fakeListings(10, "2026-12-18", () => [{ id: 99999, title: "Charizard 4/102", price: 310, currency: "USD", sold_at: "2026-12-18", variant: "Holofoil", ingested_at: "2026-12-18T11:00:00Z", listing_url: "https://www.ebay.com/itm/199999999999" }]);
    const store = createSalesStore({ get: busy.get, store: memory(), now: () => now });
    const query = { cardId: 12927, variant: "Holofoil", target: { kind: "raw", condition: "NM" } as const };
    const first = await store.load(query);
    // A busy raw card uses up to six pages and one catalog credit.
    assert.equal(busy.paths.length * 20 + 1, 121);
    assert.equal(first.sales.length, MAX_ROWS);
    assert.equal(busy.paths.length, MAX_ROWS / 20);
    assert.equal(first.sales[0]!.soldOn, "2026-12-18");
    assert.equal(first.complete, false);
    const reads = busy.paths.length;
    await store.load(query);
    assert.equal(busy.paths.length, reads, "fresh: nothing read");
    now += 13 * 3_600_000;
    const topped = await store.load(query);
    assert.match(busy.paths.at(-1)!, /since=2026-12-18T01%3A00%3A00Z/);
    assert.equal(topped.sales.length, first.sales.length + 1);
    assert.equal(topped.sales[0]!.id, 99999);
    now += 7 * 86_400_000;
    const before = busy.paths.length;
    await store.load(query);
    assert.equal(busy.paths.length - before, 1, "a week on, one page of new sales");
    assert.match(busy.paths.at(-1)!, /since=/);
    // A medium card (one sale a day) stops at MAX_ROWS; a quiet one (one a week) reads its whole 180 days.
    const daily = fakeListings(1, "2026-12-18");
    const medium = await createSalesStore({ get: daily.get, store: memory(), now: () => Date.parse("2026-12-18T12:00:00Z") }).load({ ...query, cardId: 3 });
    assert.equal(medium.sales.length, MAX_ROWS);
    assert.equal(daily.paths.length, MAX_ROWS / 20);
    const sparse = fakeListings(1, "2026-12-18", undefined, 7);
    const slow = await createSalesStore({ get: sparse.get, store: memory(), now: () => Date.parse("2026-12-18T12:00:00Z") }).load({ ...query, cardId: 1 });
    assert.ok(slow.sales.length >= 20, String(slow.sales.length));
    assert.ok(slow.sales.at(-1)!.soldOn < "2026-07-01");
    assert.equal(slow.complete, true);
    const empty = await createSalesStore({ get: fakeListings(0, "2026-12-18").get, store: memory() }).load({ ...query, cardId: 2 });
    assert.deepEqual(empty, { sales: [], complete: true });
    // A plain grade asks PKMNPrices to leave Pristine and Black Label sales out, so they aren't paid for.
    const slabs = fakeListings(1, "2026-12-18");
    await createSalesStore({ get: slabs.get, store: memory() }).load({ ...query, target: { kind: "graded", grader: "PSA", grade: "10", qualifier: null } });
    assert.match(slabs.paths[0]!, /grade_qualifier=none/);
});

test("value lookups pause when today's PKMNPrices credits run low", async () => {
    const router = valueRoutes({ value: (async () => { throw new Error("should not run"); }) as never, printings: (async () => []) as never, volume: (async () => []) as never, scan: (async () => { throw new Error("should not run"); }) as never,
        creditsLeft: async () => VALUE_CREDIT_RESERVE - 1 });
    const app = express().use(express.json()).use("/value", router);
    const server = app.listen(0);
    try {
        const port = (server.address() as { port: number }).port;
        const response = await fetch(`http://127.0.0.1:${port}/value/printings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "x" }) });
        assert.equal(response.status, 429);
        assert.match((await response.json() as { error: string }).error, /6 PM Central/);
    } finally { server.close(); }
    // The admin is never held back by the app's own reserve.
    const admin = express().use(express.json()).use((_req, res, next) => { res.locals.account = { email: "boss@example.com" }; next(); }).use("/value", valueRoutes({
        value: (async () => { throw new Error("should not run"); }) as never, printings: (async () => [{ catalogId: "x" }]) as never, volume: (async () => []) as never,
        scan: (async () => { throw new Error("should not run"); }) as never, creditsLeft: async () => 0 } as never));
    const before = process.env.POKESCOUT_ADMIN_EMAILS;
    process.env.POKESCOUT_ADMIN_EMAILS = "boss@example.com";
    const adminServer = admin.listen(0);
    try {
        const port = (adminServer.address() as { port: number }).port;
        const response = await fetch(`http://127.0.0.1:${port}/value/printings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "x" }) });
        assert.notEqual(response.status, 429);
    } finally { adminServer.close(); if (before === undefined) delete process.env.POKESCOUT_ADMIN_EMAILS; else process.env.POKESCOUT_ADMIN_EMAILS = before; }
});
