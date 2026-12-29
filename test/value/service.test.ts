import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import express from "express";
import { DEEPER, deeperStep, OLDER, catalogQueries, findCardForValue, findListedCard, finishesOf, hasFirstEdition, printingFrom, printingOptions, valueCard, ValueInputError, variantFor } from "../../server/value/service.ts";
import { printedCatalogName, resolvePkmnPricesCatalog } from "../../server/search/catalog/pkmnprices-catalog.ts";
import { sameCatalogName } from "../../server/identity/catalog-name.ts";
import { valueCatalog } from "../../server/value/dated-catalog.ts";
import { resolveCatalog, type CatalogQuery } from "../../server/search/catalog/catalog.ts";
import { createSearchInterpreter, SearchInterpretationError } from "../../server/search/interpret.ts";
import { createSearchPlanner } from "../../server/search/plan.ts";
import { parseSale, parseVolume } from "../../server/value/market-data.ts";
import { createSalesStore, MAX_ROWS, storeKey } from "../../server/value/sales-store.ts";
import { READ_BATCH, type readTitles } from "../../server/value/condition.ts";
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

test("the valuation day limits streamed, saved and older sales before title reads and item deduplication", async () => {
    const today = "2026-12-18";
    const sale = (id: number, day: string, title = "Charizard 4/102 NM", item = id) => parseSale({
        id, title, sold_at: day, price: id * 100, currency: "USD", sale_type: "fixed_price", attribution: "exact",
        variant: "Holofoil", listing_url: `https://www.ebay.com/itm/${100000000000 + item}`,
    })!;
    const past = [sale(1, today), sale(2, "2026-12-17")];
    const future = [sale(3, "2026-12-19", undefined, 1),
        ...Array.from({ length: READ_BATCH }, (_, i) => sale(4 + i, "2026-12-19", "Charizard 4/102"))];
    async function lookup(includeFuture: boolean) {
        const asked: number[] = [], recalled: number[] = [];
        let loads = 0;
        const extra = includeFuture ? future : [];
        const result = await valueCard({ catalogId: "pkmnprices-12927", target: { kind: "raw", condition: "NM" }, today, older: true },
            undefined, {
                get: async () => fixture("charizard-base-detail.json"), creditsLeft: async () => 10000,
                sales: { current: async () => true, load: async (_query, onSales) => {
                    const first = ++loads === 1;
                    const sales = [...extra, ...past.slice(0, first ? 1 : 2)];
                    onSales?.(sales);
                    return { sales, first, rows: first ? sales.length : undefined, complete: !first };
                } },
                read: async batch => { asked.push(...batch.map(s => s.id)); return { reads: new Map(), failed: false }; },
                records: async ids => { recalled.push(...ids); return new Map(); },
            });
        assert.equal(loads, 2);
        return { asked, recalled, ids: result.sales.map(s => s.id), estimate: result.estimate,
            coverage: result.salesCoverage, conditions: result.conditions, price: result.pokescout };
    }
    const baseline = await lookup(false);
    assert.equal(baseline.estimate.salesUsed, 2);
    const replay = await lookup(true);
    assert.deepEqual(replay.asked, []);
    assert.deepEqual(replay, baseline);
});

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

test("a Movers lookup buys no sales until asked, and shows them at once when they are saved", async () => {
    const source = fakeListings(2, "2026-12-18"), detail = fixture("charizard-base-detail.json"), saved = memory();
    let pages = 0, clock = Date.parse("2026-12-18T12:00:00Z");
    const get = async (path: string) => path.includes("/listings/ebay?") ? (pages++, source.get(path)) : detail;
    const store = createSalesStore({ get, store: saved, now: () => clock, keep: async () => true });
    const deps = { get, sales: store, read: (async sales => ({ reads: new Map(sales.map(sale => [sale.id, { condition: "NM", confidence: 1, graded: false, lot: false, altered: false, edition: null }] as const)), failed: false })) as typeof readTitles, label: async () => null, log: async () => {} };
    const request = { catalogId: "pkmnprices-12927", target: { kind: "raw", condition: "NM" } as const, today: "2026-12-18" };
    const first = await valueCard({ ...request, deeper: true, salesLater: true }, undefined, deps);
    assert.equal(pages, 0);
    assert.equal(first.salesWaiting, true);
    assert.deepEqual([first.sales.length, first.estimate.price, first.tcgplayer.length], [0, null, 5]);
    const asked = await valueCard(request, undefined, deps), bought = pages;
    assert.ok(bought > 0 && asked.sales.length > 0 && !asked.salesWaiting);
    const again = await valueCard({ ...request, deeper: true, salesLater: true }, undefined, deps);
    assert.equal(pages, bought);
    assert.deepEqual([again.salesWaiting, again.sales.length], [undefined, asked.sales.length]);
    // Bringing yesterday's sales up to date costs credits, so that waits for a press too.
    clock += 24 * 3_600_000;
    assert.equal((await valueCard({ ...request, salesLater: true }, undefined, deps)).salesWaiting, true);
    assert.equal(pages, bought);
});

test("a new card's titles are read while its later sales pages load, with the same calls and the same value", async () => {
    const source = fakeListings(2, "2026-12-18"), detail = fixture("charizard-base-detail.json"), saved = memory();
    const events: string[] = [], calls: number[] = [];
    const get = async (path: string) => {
        if (!path.includes("/listings/ebay?")) return detail;
        await new Promise(resolve => setTimeout(resolve, 5));
        events.push("page");
        return source.get(path);
    };
    const read: typeof readTitles = async sales => {
        if (sales.length) { calls.push(sales.length); events.push("read"); }
        return { reads: new Map(sales.map(sale => [sale.id, { condition: sale.id % 2 ? "NM" : "LP", confidence: 1, graded: false, lot: false, altered: false, edition: null }] as const)), failed: false };
    };
    const request = { catalogId: "pkmnprices-12927", target: { kind: "raw", condition: "LP" } as const, today: "2026-12-18" };
    const quiet = { label: async () => null, log: async () => {} };
    const store = createSalesStore({ get, store: saved, now: () => Date.parse("2026-12-18T12:00:00Z"), keep: async () => true });
    const value = await valueCard(request, undefined, { get, sales: store, read, ...quiet });
    assert.equal(value.sales.length, MAX_ROWS);
    assert.deepEqual(calls, [20, 20, 20, 20, 20, 20]);
    assert.ok(events.indexOf("read") < events.lastIndexOf("page"), "reading starts before the last page is in");
    // Read again with every sale already saved: one request for all of them, and the same answer.
    calls.length = 0;
    const again = await valueCard(request, undefined, { get, sales: store, read, ...quiet });
    assert.deepEqual(calls, [MAX_ROWS]);
    assert.deepEqual({ ...again, checkedAt: null }, { ...value, checkedAt: null });

    // A price service that fails part way still fails the lookup, and a read already started is left to finish on its own.
    let pages = 0;
    const failing = async (path: string) => { if (path.includes("/listings/ebay?") && ++pages > 2) throw new Error("service down"); return get(path); };
    await assert.rejects(valueCard(request, undefined, { get: failing, sales: createSalesStore({ get: failing, store: memory(), keep: async () => true }),
        read: async () => { throw new Error("read down"); }, ...quiet }), /service down/);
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
    assert.deepEqual(value.otherSaleIds, [3, 2], "the first edition and the lot are not this card");
});

test("a condition with no sales of its own is priced from the ones beside it, never from TCGplayer's own figure", async () => {
    const source = fakeListings(2, "2026-12-18"), detail = fixture("charizard-base-detail.json");
    const get = async (path: string) => path.includes("/listings/ebay?") ? source.get(path) : detail;
    const read: typeof readTitles = async sales => ({ reads: new Map(sales.map(sale => [sale.id, { condition: "LP", confidence: 1, graded: false, lot: false, altered: false, edition: null }] as const)), failed: false });
    const lookup = (condition: "NM" | "LP") => valueCard({ catalogId: "pkmnprices-12927", target: { kind: "raw", condition }, today: "2026-12-18" }, undefined,
        { get, sales: createSalesStore({ get, store: memory(), now: () => Date.parse("2026-12-18T12:00:00Z"), keep: async () => true }), read, label: async () => null, log: async () => {} });
    const [nm, lp] = [(await lookup("NM")).pokescout!, (await lookup("LP")).pokescout!];
    assert.deepEqual([nm.basis, nm.salesUsed, nm.market, nm.nearby!.from.map(item => item.condition)], ["nearby", 0, null, ["LP"]]);
    assert.ok(Math.abs(nm.price - lp.price / .68) < lp.price * .05, `${nm.price} from ${lp.price}`);
});

test("on Aquapolis Lugia, a condition with no sale known to be this card has no price", async () => {
    const row = parseSale(fixture("charizard-base-raw.json").data[0])!;
    const sales = ["LP", "LP", "LP", "LP", "NM"].map((label, index) => ({ ...row, id: index + 1, itemId: String(100000000000 + index), title: "Lugia 149/147 Aquapolis " + label, price: index < 3 ? 400 : 90 }));
    const lookup = async (condition: "NM" | "LP", shows: ("this card" | "reprint")[]) => (await valueCard({ catalogId: "pkmnprices-15587", target: { kind: "raw", condition }, today: "2026-12-18" }, undefined,
        { get: async () => ({ ...fixture("charizard-base-detail.json"), id: 15587, name: "Lugia", set: { name: "Aquapolis" }, number: "149", total_set_number: 147 }), sales: { load: async () => ({ sales, complete: true }) } as any, read: async () => ({ reads: new Map(), failed: false }), label: async () => null, log: async () => {},
            records: async () => new Map(shows.map((what, index) => [index + 1, { edition: null, graded: false, shows: what }] as const)) })).pokescout?.price ?? null;
    assert.equal(await lookup("NM", ["this card", "this card", "this card"]), null);
    assert.equal(await lookup("NM", ["this card", "this card", "this card", "reprint"]), null);
    assert.equal(await lookup("LP", ["this card", "this card", "this card", "reprint"]), 400);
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
    const year = async (query: { name: string; year: number }) => { assert.equal(query.year, 1999); assert.equal(query.name, "charizard"); return { candidates: [choice(1, "Charizard", "Base", "4/102")].map(item => ({ ...item, catalogId: "base1-4", year: 1999, finishes: ["holo"] })) }; };
    // The price catalog pads numbers ("004/102"); TCGdex doesn't. They still match.
    const paths: string[] = [];
    const set = { id: 12, name: "Base Set", language: "English" };
    const card = { ...baseSet, id: 12927, name: "Charizard", number: "004", total_set_number: "102", set };
    const get = async (path: string) => {
        paths.push(path);
        if (path.startsWith("/cards?")) return { data: [card, { ...card, id: 99, number: "40" }], pagination: { total: 2, total_pages: 1 } };
        if (path === "/sets/12") return set;
        if (path === "/cards/12927?currency=usd") return card;
        throw Error("unexpected path " + path);
    };
    const resolve: typeof resolvePkmnPricesCatalog = (query, signal) => resolvePkmnPricesCatalog(query, signal, { get });
    const options = await printingOptions({ name: "1999 charizard holo" }, undefined, resolve, year as never, get);
    assert.deepEqual(options.map(option => option.catalogId), ["pkmnprices-12927"]);
    assert.equal(paths.filter(path => path.startsWith("/cards?")).length, 1);
    assert.equal(paths.filter(path => path.startsWith("/sets?")).length, 0);
});

const printed = { name: "Charizard", number: "4/102", set: "Base Set", year: 1999, finishes: ["holo"], catalogId: "base1-4" };
const priced = { name: "Charizard", set: "Base Set", number: "004/102", finish: "holo" as const,
    firstEdition: false, edition: null, image: null, catalogId: "pkmnprices-1" };
const unexpectedLookup = async (): Promise<never> => { throw new Error("unexpected provider lookup"); };

// Exercise both real catalog parsers against synthetic HTTP shapes. Names
// reproduce different provider conventions. No fixture supplies live prices.
const datedExamples = [
    [2016, "Charizard", "11/108", "Evolutions", "XY - Evolutions", "xy12"],
    [2019, "Pikachu", "33/181", "Team Up", "SM - Team Up", "sm9"],
    [2023, "Miraidon ex", "81/198", "Scarlet & Violet", "SV01: Scarlet & Violet Base Set", "sv01"],
    [2002, "Charizard", "6/165", "Expedition Base Set", "Expedition", "ecard1", "Expedition"],
    [2005, "Lugia ex", "105/115", "Unseen Forces", "EX Unseen Forces", "ex10", "EX Unseen Forces"],
    [2021, "Umbreon VMAX", "215/203", "Evolving Skies", "SWSH07: Evolving Skies", "swsh7"],
    [2022, "Pikachu V", "TG16/TG30", "Lost Origin Trainer Gallery", "SWSH11: Lost Origin Trainer Gallery", "swsh11tg"],
    [2023, "Mewtwo VSTAR", "GG44/GG70", "Crown Zenith Galarian Gallery", "SWSH: Crown Zenith: Galarian Gallery", "swsh12.5gg"],
    [2017, "Lunala GX", "66/149", "Sun & Moon", "SM - Sun and Moon Base Set", "sm1"],
    [2003, "Charizard", "100/97", "Dragon", "EX Dragon", "ex3", "EX Dragon"],
] as const;

type DatedExample = readonly [number, string, string, string, string, string, string?];
async function datedFixture(row: DatedExample, words: boolean, changes: { year?: number; number?: string; set?: string; priceName?: string; cardNumber?: string; typedName?: string; typedWords?: string; localId?: string; omitSet?: boolean; variants?: object } = {}) {
    const [year, name, number, set, priceSet, setId, typedSet = set] = row;
    const [local, total] = number.split("/");
    const localId = changes.localId ?? local;
    const printedNumber = changes.cardNumber ?? number;
    const typedName = changes.typedName ?? name;
    const card = { id: setId + "-" + localId, localId, name, set: { id: setId, name: set }, variants: changes.variants ?? { holo: true } };
    const setDetail = { ...card.set, cardCount: { official: Number(total) || 0 }, releaseDate: String(changes.year ?? year) + "-01-01" };
    const dated = async (request: CatalogQuery) => resolveCatalog(request, {
        preferred: null, ready: async () => {}, read: async () => null, write: async () => {},
        fetch: async address => {
            const url = new URL(address), path = url.pathname;
            if (path.endsWith("/sets")) return set.toLowerCase().includes((url.searchParams.get("name") ?? "").toLowerCase()) ? [card.set] : [];
            if (path.endsWith("/cards")) return [card];
            if (path.endsWith("/sets/" + setId)) return setDetail;
            if (path.endsWith("/cards/" + card.id)) return card;
            throw Error("unexpected catalog call");
        },
    });
    const price = { id: 12, name: changes.set ?? priceSet, language: "English" };
    const [priceNumber, count] = (changes.number ?? number).split("/");
    const detail = { ...baseSet, id: 321, name: changes.priceName ?? name, number: priceNumber, total_set_number: count ?? null, set: price };
    const paths: string[] = [];
    const get = async (path: string) => {
        paths.push(path);
        if (path.startsWith("/cards?")) return { data: [detail], pagination: { total: 1, total_pages: 1 } };
        if (path === "/sets/12") return price;
        if (path === "/cards/321?currency=usd") return detail;
        throw Error("unexpected price call");
    };
    const resolve: typeof resolvePkmnPricesCatalog = (request, signal) => resolvePkmnPricesCatalog(request, signal, { get });
    const printings: typeof printingOptions = (request, signal) => printingOptions(request, signal, resolve, dated, get);
    const plan = createSearchPlanner({
        interpret: async input => {
            if (words) throw new SearchInterpretationError("Unsupported grade");
            return { input, criteria: { name: typedName, set: changes.omitSet ? "" : typedSet, number: printedNumber }, year, source: "ai", notes: [], ambiguous: [] };
        },
        catalog: (query, options) => valueCatalog(query, options, dated), photoEditions: async items => items,
    });
    const input = changes.typedWords ?? [year, typedName, printedNumber, changes.omitSet ? "" : typedSet, words ? "SGC 9" : ""].join(" ").trim();
    const result = await findCardForValue(input, undefined, { plan, get, printings });
    return { options: result.options, paths };
}

for (const row of datedExamples) for (const words of [false, true])
    test("dated provider spellings " + row[3] + (words ? " by words" : " by planner"), async () => {
        const { options, paths } = await datedFixture(row, words);
        assert.deepEqual(options.map(option => [option.name, option.number, option.set]), [[row[1], row[2], row[4]]]);
        assert.equal(paths.filter(path => path.startsWith("/cards?")).length, 1);
        assert.equal(paths.filter(path => path.startsWith("/sets?")).length, 0);
        // A set and card detail may also be read. A second call to the same
        // card detail can hit the real cache. This fixture has no cache.
        assert.equal(new Set(paths).size, 3);
        assert.ok(paths.length <= 4);
    });

const reviewedSets: DatedExample[] = [
    [2023, "Charizard ex", "199/165", "151", "SV: Scarlet & Violet 151", "sv03.5", "151"],
    [2025, "Bulbasaur", "1/132", "Mega Evolution", "ME01: Mega Evolution", "me01"],
    [2025, "Oddish", "1/94", "Phantasmal Flames", "ME02: Phantasmal Flames", "me02"],
    [2026, "Okidogi", "122/217", "Ascended Heroes", "ME: Ascended Heroes", "me02.5"],
    [2026, "Spinarak", "1/88", "Perfect Order", "ME03: Perfect Order", "me03"],
    [2026, "Weedle", "1/86", "Chaos Rising", "ME04: Chaos Rising", "me04"],
    [2026, "Tropius", "1/84", "Pitch Black", "ME05: Pitch Black", "me05"],
    [2026, "Heracross", "1/103", "Delta Reign", "ME06: Delta Reign", "me06"],
    [2026, "Cherrim", "7/128", "30th Celebration", "ME: 30th Celebration", "30th"],
    [2017, "Lunala GX", "66/149", "Sun & Moon", "SM Base Set", "sm1", "SM Base Set"],
    [2014, "Venusaur ex", "1/146", "XY", "XY Base Set", "xy1", "XY Base Set"],
    [2021, "Charizard", "4/102", "Celebrations Classic Collection", "Celebrations: Classic Collection", "cel25cc", "Celebrations: Classic Collection"],
    [2022, "Pikachu V", "TG16/TG30", "Lost Origin Trainer Gallery", "SWSH11: Lost Origin Trainer Gallery", "swsh11tg", "Lost Origin"],
    [2023, "Mewtwo VSTAR", "GG44/GG70", "Crown Zenith Galarian Gallery", "SWSH: Crown Zenith: Galarian Gallery", "swsh12.5gg", "Crown Zenith"],
];
for (const row of reviewedSets) for (const words of [false, true]) {
    test(`typed year finds ${row[4]} via ${words ? "words" : "planner"}`, async () => {
        const localId = row[5] === "cel25cc" ? "CC002" : undefined;
        for (const omitSet of [false, true]) {
            const { options, paths } = await datedFixture(row, words, { omitSet, localId });
            assert.deepEqual(options.map(o => [o.name, o.set, o.number]), [[row[1], row[4], row[2]]], omitSet ? "without set" : "with set");
            assert.equal(paths.filter(p => p.startsWith("/cards?")).length, 1);
            assert.equal(paths.filter(p => p.startsWith("/sets?")).length, 0);
            assert.deepEqual((await datedFixture(row, words, { omitSet, localId, year: row[0] - 1 })).options, []);
            if (!/^(?:TG|GG)/.test(row[2])) {
                assert.equal((await datedFixture(row, words, { cardNumber: "", omitSet, localId })).options.length, 1);
            }
        }
        if (/^(?:TG|GG)/.test(row[2])) {
            assert.equal((await datedFixture(row, words, { cardNumber: row[2].split("/")[0] })).options.length, 1);
        }
    });
}

test("a parent-set gallery number cannot match a sibling set or different fraction", async () => {
    const tg = reviewedSets.find(row => row[2] === "TG16/TG30")!;
    const gg = reviewedSets.find(row => row[2] === "GG44/GG70")!;
    for (const words of [false, true]) {
        for (const [row, otherParent, wrongNumber] of [[tg, "Silver Tempest", "TG16/TG29"], [gg, "Lost Origin", "GG44/GG69"]] as const) {
            const [year, name, number, set, priceSet, id] = row;
            assert.deepEqual((await datedFixture([year, name, number, set, priceSet, id, otherParent], words)).options, []);
            assert.deepEqual((await datedFixture(row, words, { cardNumber: wrongNumber })).options, []);
        }
        const classic = reviewedSets.find(row => row[5] === "cel25cc")!;
        for (const change of [{ number: "4/130" }, { set: "Celebrations" }, { set: "Base Set" }, { localId: "CC003" }]) {
            assert.deepEqual((await datedFixture(classic, words, { localId: "CC002", ...change })).options, []);
        }
        const mega = reviewedSets.find(row => row[5] === "me02.5")!;
        for (const set of ["ME02: Ascended Heroes", "SV: Ascended Heroes", "ME: SV01: Ascended Heroes"]) {
            assert.deepEqual((await datedFixture(mega, words, { set })).options, []);
        }
    }
});

test("the words path keeps Mega in a printed name when a year and set follow", async () => {
    const row: DatedExample = [2026, "Mega Lucario ex", "113/217", "Ascended Heroes", "ME: Ascended Heroes", "me02.5"];
    assert.deepEqual((await datedFixture(row, true)).options.map(o => o.name), ["Mega Lucario ex"]);
});

test("Classic Collection preserves named reprints and the price catalog's printed-number conventions", async () => {
    const classic = "Celebrations Classic Collection", label = "Celebrations: Classic Collection";
    for (const [name, priceName, number, localId] of [
        ["Shining Magikarp", "Shining Magikarp", "66/64", "CC010"],
        ["_____'s Pikachu", "______'s Pikachu", "24/53", "CC008"],
        ["Gardevoir ex", "Gardevoir ex (Delta Species)", "93/101", "CC014"],
    ] as const) for (const words of [false, true]) {
        const row: DatedExample = [2021, name, number, classic, label, "cel25cc", label];
        const { options } = await datedFixture(row, words, { priceName, localId });
        assert.deepEqual(options.map(o => [o.name, o.number, o.set]), [[priceName, number, label]], name);
        assert.equal((await datedFixture(row, words, { priceName, localId, cardNumber: "" })).options.length, 1);
        if (localId === "CC008")
            assert.equal((await datedFixture(row, words, { priceName, localId, cardNumber: "#24" })).options.length, 1);
        if (localId === "CC014") {
            assert.equal((await datedFixture(row, words, { typedName: priceName, priceName, localId, omitSet: true, cardNumber: "" })).options.length, 1);
            assert.deepEqual((await datedFixture(row, words, { priceName: "Gardevoir ex (Primal Clash)", localId })).options, []);
        }
        assert.deepEqual((await datedFixture(row, words, { priceName, localId, set: "Celebrations" })).options, []);
    }
});

test("collectors' short names find the Classic Collection reprints, never the main Celebrations set's own cards", async () => {
    const label = "Celebrations: Classic Collection", full = "Celebrations Classic Collection";
    for (const words of [false, true]) for (const typed of ["Classic Collection", "Celebrations"]) {
        const row: DatedExample = [2021, "Charizard", "4/102", full, label, "cel25cc", typed];
        for (const cardNumber of ["4/102", "#4", ""]) {
            const { options } = await datedFixture(row, words, { localId: "CC002", cardNumber });
            assert.deepEqual(options.map(o => [o.name, o.number, o.set]), [["Charizard", "4/102", label]], [typed, cardNumber, words].join(" "));
        }
        assert.deepEqual((await datedFixture(row, words, { localId: "CC002", year: 2020 })).options, []);
        assert.deepEqual((await datedFixture(row, words, { localId: "CC002", cardNumber: "4/130" })).options, []);
        const reshiram: DatedExample = [2021, "Reshiram", "113/114", full, label, "cel25cc", typed];
        assert.equal((await datedFixture(reshiram, words, { localId: "CC020" })).options.length, 1);
    }
    // The same Pokemon printed in the main set keeps its own set, with or without a number.
    for (const words of [false, true]) for (const cardNumber of ["2/25", "#2", ""]) {
        const main: DatedExample = [2021, "Reshiram", "2/25", "Celebrations", "Celebrations", "cel25"];
        assert.deepEqual((await datedFixture(main, words, { cardNumber })).options.map(o => [o.number, o.set]), [["2/25", "Celebrations"]]);
    }
});

test("a finish the two catalogs disagree on never hides a dated card", async () => {
    const cherrim: DatedExample = [2026, "Cherrim", "7/128", "30th Celebration", "ME: 30th Celebration", "30th"];
    for (const words of [false, true]) for (const omitSet of [false, true]) {
        const { options } = await datedFixture(cherrim, words, { omitSet, variants: { normal: true } });
        assert.deepEqual(options.map(o => [o.name, o.number, o.finish]), [["Cherrim", "7/128", "holo"]]);
    }
    for (const [typed, count] of [["holo", 1], ["reverse holo", 0]] as const) {
        const { options } = await datedFixture(cherrim, true, { variants: { normal: true }, typedWords: `2026 Cherrim 7/128 30th Celebration ${typed} SGC 9` });
        assert.equal(options.length, count, typed);
    }
});

test("a numbered series label still needs the catalog to confirm it", async () => {
    for (const words of [false, true]) for (const set of ["ME02: 30th Celebration", "EX 30th Celebration", "ME: Celebrations"])
        assert.deepEqual((await datedFixture(reviewedSets.find(row => row[5] === "30th")!, words, { set })).options, []);
});

test("provider spelling keeps the year and finish on either side of an EX set", async () => {
    const dragon = datedExamples[9];
    for (const typedWords of ["Charizard 100/97 EX Dragon 2003 SGC 9", "2003 Charizard 100/97 EX Dragon holo SGC 9",
        "Charizard 100/97 holo EX Dragon 2003 SGC 9"]) {
        const result = await datedFixture(dragon, true, { typedWords });
        assert.deepEqual(result.options.map(o => [o.name, o.number, o.set, o.finish]), [["Charizard", "100/97", "EX Dragon", "holo"]], typedWords);
    }
    for (const typedWords of ["Charizard 100/97 EX Dragon 2004 SGC 9", "2003 Charizard 100/97 EX Dragon non-holo SGC 9",
        "Charizard 100/97 EX Dragon Frontiers 2003 SGC 9", "Charizard ex 100/97 EX Dragon 2003 SGC 9"])
        assert.deepEqual((await datedFixture(dragon, true, { typedWords })).options, [], typedWords);
});

test("provider spelling aliases never grant a different printing or invent a missing year", async () => {
    for (const words of [false, true]) {
        for (const change of [{ year: 2015 }, { set: "XY - Evolutions (2017)" }, { set: "XY - Ancient Origins" },
            { priceName: "Charizard ex" }, { number: "11/130" }, { number: "11" }])
            assert.deepEqual((await datedFixture(datedExamples[0], words, change)).options, []);
        for (const change of [{ number: "TG16/TG31" }, { number: "GG16/GG70" }, { number: "TG16" },
            { cardNumber: "TG16/TG29" }, { set: "Brilliant Stars Trainer Gallery" }])
            assert.deepEqual((await datedFixture(datedExamples[6], words, change)).options, []);
        assert.deepEqual((await datedFixture([2003, "Charizard", "100/97", "Dragon", "EX Dragon Frontiers", "ex3"], words)).options, []);
        assert.deepEqual((await datedFixture(datedExamples[9], words, { priceName: "Charizard ex" })).options, []);
        assert.deepEqual((await datedFixture(datedExamples[4], words, { priceName: "Lugia" })).options, []);
        for (const year of [2019, 2022]) {
            // A promo set's launch year says nothing about this card's year, so set and number decide.
            const promo = await datedFixture([year, "Charizard V", "SWSH260", "SWSH Black Star Promos", "SWSH Black Star Promos", "swshp"], words, { year: 2019 });
            assert.deepEqual(promo.options.map(o => [o.name, o.number]), [["Charizard V", "SWSH260"]]);
            const wrong = await datedFixture([year, "Charizard V", "SWSH260", "SWSH Black Star Promos", "SWSH Black Star Promos", "swshp"], words, { number: "SWSH261" });
            assert.deepEqual(wrong.options, []);
            // Without a number, a promo's year can't be checked, so no card is guessed.
            const unnumbered = await datedFixture([year, "Charizard V", "SWSH260", "SWSH Black Star Promos", "SWSH Black Star Promos", "swshp"], words, { year: 2019, cardNumber: "" });
            if (year !== 2019) assert.deepEqual(unnumbered.options, []);
        }
    }
});

for (const row of [
    [2016, "Charizard", "11/108", "Evolutions", "SM - Evolutions", "xy12"],
    [2016, "Charizard", "11/108", "Evolutions", "XY - SV01: Evolutions", "xy12"],
    [2023, "Miraidon ex", "81/198", "Scarlet & Violet", "SV02: Scarlet & Violet Base Set", "sv01"],
    [2016, "Charizard", "11/108", "Evolutions", "XY - Evolutions", "xy12", "SM - Evolutions"],
] as const) test("provider spelling cannot override a conflicting series in " + (row[6] ? "request " + row[6] : "price " + row[4]), async () => {
    for (const words of [false, true]) assert.deepEqual((await datedFixture(row, words)).options, []);
});

test("Value does not widen an empty, unavailable or undated catalog to a yearless price lookup", async () => {
    for (const modelYear of [1999, null, 2000]) for (const evidence of ["not-found", "unavailable", "undated", "wrong-year"]) {
        const years: (number | undefined)[] = [];
        const plan = createSearchPlanner({
            interpret: createSearchInterpreter({ interpret: async () => ({ name: "Charizard", set: null, number: null,
                finish: "holo", year: modelYear, grader: null, grade: null, condition: null, edition: null, unsupported: [] }) }),
            catalog: async query => {
                years.push(query.year);
                if (evidence === "not-found" || evidence === "unavailable") return { status: evidence, candidates: [], truncated: false };
                return { status: "matched", truncated: false, candidates: [{ ...printed, finishes: ["holo"],
                    year: evidence === "undated" ? null : 2000, sourceUrl: "" }] };
            },
            photoEditions: async choices => choices,
        });
        let lookups = 0;
        const result = findCardForValue("1999 Charizard holo", undefined, {
            plan, printings: async () => { lookups++; return [{ ...priced, set: "Base Set 2", number: "4/130" }]; }, get: unexpectedLookup,
        });
        if (evidence === "unavailable") await assert.rejects(result, /catalog.*unavailable/i);
        else assert.deepEqual((await result).options, [], evidence);
        assert.deepEqual(years, [1999]);
        assert.equal(lookups, 0);
    }
});

test("Value binds dated cross-catalog results to the printed name, set, fraction and finish", async () => {
    const plan = async () => ({ input: "1999 Charizard holo", criteria: { name: "Charizard", finish: "holo" },
        catalogStatus: "matched", year: 1999, source: "ai", choices: [printed], notes: [] });
    for (const changes of [{ name: "Charizard ex" }, { set: "Base Set 2" }, { set: "Base Set (2000)" }, { number: "004/130" }, { number: "004" },
        { finish: "reverse-holo" }, { number: "5/102" }]) {
        const wrong = { ...priced, ...changes, catalogId: "pkmnprices-2" };
        for (const both of [true, false]) {
            const result = await findCardForValue("1999 Charizard holo", undefined, { plan: plan as never, get: unexpectedLookup,
                printings: async () => both ? [wrong, priced] : [wrong] });
            assert.deepEqual(result.options, both ? [priced] : [], JSON.stringify(changes));
        }
    }
});

test("a dated word fallback keeps the year with a fraction and never retries without it", async () => {
    for (const fraction of ["", " 4/102"]) {
        const reads: unknown[] = [];
        const printings: typeof printingOptions = (query, signal) => printingOptions(query, signal, unexpectedLookup,
            async request => { reads.push(request); return { status: "not-found", candidates: [], truncated: false }; }, unexpectedLookup);
        const result = await findCardForValue("1999 Charizard holo" + fraction + " SGC 9", undefined,
            { plan: async () => { throw new SearchInterpretationError("Unsupported grade"); }, printings, get: unexpectedLookup });
        assert.deepEqual(result.options, []);
        assert.equal(result.target?.kind, "graded");
        assert.deepEqual(reads, [{ name: "Charizard", year: 1999, ...(fraction ? { number: "4/102" } : { finish: "holo" }) }]);
    }
});

test("dated printing lookup drops conflicting records before detail reads and preserves provider failures", async () => {
    const query = { name: "1999 Charizard holo" };
    const record = { ...choice(1, "Charizard", "Base Set", "004/102"), year: null, finishes: ["holo"] };
    const matches = async () => ({ candidates: [printed], status: "matched", truncated: false });
    for (const change of [{ set: "Base Set 2" }, { set: "Base Set (2000)" }, { name: "Charizard ex" }, { number: "4/130" }, { year: 2000 }]) {
        let details = 0;
        const options = await printingOptions(query, undefined, (async () => ({ candidates: [{ ...record, ...change }] })) as never,
            matches as never, async () => { details++; return { ...baseSet, name: "Charizard", number: "4" }; });
        assert.deepEqual(options, []);
        assert.equal(details, 0);
    }
    const unavailable = new Error("catalog unavailable");
    await assert.rejects(printingOptions(query, undefined, unexpectedLookup,
        async () => ({ status: "unavailable", candidates: [], truncated: false }), unexpectedLookup), /catalog.*unavailable/i);
    await assert.rejects(printingOptions(query, undefined, unexpectedLookup, async () => { throw unavailable; }, unexpectedLookup),
        error => error === unavailable);
});

test("a dated fallback keeps an explicit Base Set and number through the SGC word path", async () => {
    const asked: unknown[] = [];
    const printings: typeof printingOptions = (query, signal) => printingOptions(query, signal,
        async () => ({ status: "matched", truncated: false, candidates: [
            { ...printed, finishes: ["holo"], sourceUrl: "", catalogId: priced.catalogId, year: null },
        ] }), async request => {
            asked.push(request);
            return { status: "matched", truncated: false, candidates: [{ ...printed, finishes: ["holo"], sourceUrl: "" }] };
        }, async () => ({ ...baseSet, name: "Charizard", number: "004" }));
    for (const suffix of ["", " #4/102"]) {
        const result = await findCardForValue("1999 Charizard Base Set" + suffix + " SGC 9", undefined,
            { plan: async () => { throw new SearchInterpretationError("Unsupported grade"); }, printings, get: unexpectedLookup });
        assert.deepEqual(result.options.map(row => row.catalogId), [priced.catalogId]);
        assert.deepEqual(asked.pop(), { name: "Charizard", set: "Base Set", year: 1999, ...(suffix && { number: "4/102" }) });
        assert.equal(asked.length, 0);
    }
});

test("ambiguous printing years are correctable input errors before provider work", async () => {
    await assert.rejects(printingOptions({ name: "1999 or 2000 Charizard" }, undefined, unexpectedLookup, unexpectedLookup, unexpectedLookup),
        error => error instanceof ValueInputError && /one release year/i.test(error.message));
});

test("a merged price row cannot contradict the requested year or set, even with a matching year field", async () => {
    for (const set of ["Base Set (2000)", "Deck Exclusives"]) {
        const result = await findCardForValue("1999 Base Set Charizard", undefined, {
            plan: async () => ({ input: "1999 Base Set Charizard", criteria: { name: "Charizard", set: "Base Set" },
                catalogStatus: "matched", year: 1999, source: "ai", choices: [{ ...printed, catalogId: priced.catalogId, set }], notes: [] }),
            printings: unexpectedLookup, get: unexpectedLookup,
        });
        assert.deepEqual(result.options, []);
    }
});

test("edition recovery stays bound to the dated card before price detail reads", async () => {
    const shadow = { ...shadowless, name: "Charizard", number: "4" };
    for (const year of [null, 1999, 2000]) {
        const paths: string[] = [];
        const printings: typeof printingOptions = (query, signal) => printingOptions(query, signal, async request => {
            assert.deepEqual(request, { name: "Charizard", number: "4/102", set: "Base Set (Shadowless)" });
            return { status: "matched", truncated: false, candidates: [{ ...printed, sourceUrl: "", finishes: ["holo"],
                set: "Base Set (Shadowless)", catalogId: "pkmnprices-19079", year }] };
        }, unexpectedLookup, async path => { paths.push(path); return shadow; });
        const result = await findCardForValue("1999 1st edition Charizard", undefined, {
            plan: async () => ({ input: "1999 1st edition Charizard", criteria: { name: "Charizard", set: "Base Set" },
                catalogStatus: "matched", year: 1999, source: "ai", choices: [{ ...printed, catalogId: priced.catalogId }], notes: [] }),
            printings, get: async () => ({ ...baseSet, name: "Charizard", number: "4" }),
        });
        assert.deepEqual(result.options.map(o => [o.catalogId, o.firstEdition]), year === 2000 ? [] : [["pkmnprices-19079", true]]);
        assert.equal(paths.length, year === 2000 ? 0 : 1);
    }
});

test("word fallback keeps marked numbers alongside a different release year and preserves No. 1 Trainer", async () => {
    for (const prefix of ["", "1999 "]) for (const [text, name, number] of [
        ["Charizard #2016", "Charizard", "2016"], ["Charizard No. 2016", "Charizard", "2016"],
        ["Charizard number 2016", "Charizard", "2016"], ["Charizard No. 4", "Charizard", "4"],
        ["Pikachu No. 1 Trainer", "Pikachu No. 1 Trainer", null],
        ["Pikachu 9/10 condition #2016", "Pikachu", "2016"],
        ["Charizard 4/102 10/10 centering", "Charizard", "4/102"],
        ["Charizard 9/10 condition 4/102", "Charizard", "4/102"],
        ["Charizard #9/10", "Charizard", "9/10"], ["Charizard 9/10", "Charizard", "9/10"],
    ] as const) {
        const queries: unknown[] = [];
        await findCardForValue(prefix + text + " SGC 9", undefined, {
            plan: async () => { throw new SearchInterpretationError("Unsupported grade"); },
            printings: async query => { queries.push(query); return []; }, get: unexpectedLookup,
        });
        assert.deepEqual(queries, [{ name: prefix + name, number, set: null }]);
    }
});

test("a marked collector number alone cannot activate the dated EX-set split", async () => {
    const queries: unknown[] = [];
    await findCardForValue("Charizard #2016 EX Dragon SGC 9", undefined, {
        plan: async () => { throw new SearchInterpretationError("Unsupported grade"); },
        printings: async query => { queries.push(query); return []; }, get: unexpectedLookup,
    });
    // The second look leaves out the set's EX, and is just as undated.
    assert.deepEqual(queries, ["Charizard EX Dragon", "Charizard Dragon"].map(name => ({ name, number: "2016", set: null })));
});

test("yearless Machamp and ex/V recovery retain their targeted fallbacks", async () => {
    for (const [name, set, found] of [["Machamp", "Base Set", "Machamp"], ["Charizard", "151", "Charizard ex"], ["Lugia", "Silver Tempest", "Lugia V"]]) {
        const result = await findCardForValue(name + " " + set, undefined, {
            plan: async () => ({ input: name, criteria: { name, set }, catalogStatus: "not-found", year: null,
                source: "ai", choices: [], notes: [] }),
            printings: async query => query.name === found && (found !== "Machamp" || query.number === "8/102")
                ? [{ ...priced, name: found, set }] : [], get: unexpectedLookup,
        });
        assert.deepEqual(result.options.map(o => o.name), [found]);
    }
});

test("a TCGdex plan never widens or reads price details for a mismatching price record", async () => {
    const queries: unknown[] = [];
    let details = 0;
    const printings: typeof printingOptions = (query, signal) => printingOptions(query, signal, async request => {
        queries.push(request);
        return { candidates: [{ ...printed, catalogId: "pkmnprices-2", set: "Base Set 2", number: "4/130", year: null }] };
    }, unexpectedLookup, async () => { details++; return baseSet; });
    const result = await findCardForValue("1999 Charizard holo", undefined, {
        plan: async () => ({ input: "1999 Charizard holo", criteria: { name: "Charizard", finish: "holo" },
            catalogStatus: "matched", year: 1999, source: "ai", choices: [printed], notes: [] }),
        printings, get: unexpectedLookup,
    });
    assert.deepEqual(result.options, []);
    assert.deepEqual(queries, [{ name: "Charizard", number: "4/102", set: "Base Set" }]);
    assert.equal(details, 0);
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
    assert.deepEqual(empty, { sales: [], complete: true, first: true });
    // A plain grade asks PKMNPrices to leave Pristine and Black Label sales out, so they aren't paid for.
    const slabs = fakeListings(1, "2026-12-18");
    await createSalesStore({ get: slabs.get, store: memory() }).load({ ...query, target: { kind: "graded", grader: "PSA", grade: "10", qualifier: null } });
    assert.match(slabs.paths[0]!, /grade_qualifier=none/);
});

test("a card that sold more than one top-up reads gets the rest later, each sale bought once", async () => {
    const start = Date.parse("2026-12-18T00:00:00Z"), hour = 3_600_000;
    let now = start + 12 * hour, broken = false, bought: number[] = [];
    const listed: Json[] = [];
    // One sale a minute from `from` on, so ids, sold order and collected order agree.
    const sell = (from: number, count: number) => {
        for (let n = 0; n < count; n++) {
            const id = listed.length + 1, at = new Date(from + n * 60_000).toISOString();
            listed.push({ id, title: `Charizard 4/102 ${id}`, price: 300, currency: "USD", sold_at: at.slice(0, 10), variant: "Holofoil", ingested_at: at, listing_url: `https://www.ebay.com/itm/${100000000000 + id}` });
        }
    };
    const get = async (path: string) => {
        const query = new URL(path, "https://x").searchParams, cursor = Number(query.get("cursor") ?? Infinity);
        if (broken && query.get("cursor")) throw new Error("service down");
        const rows = listed.filter(row => row.id < cursor && row.ingested_at > (query.get("since") ?? "")).reverse(), data = rows.slice(0, 20);
        bought.push(...data.map(row => row.id));
        return { data, pagination: { has_more: rows.length > 20, next_cursor: String(data.at(-1)?.id) } };
    };
    const store = createSalesStore({ get, store: memory(), now: () => now, keep: async () => true });
    const query = { cardId: 12927, variant: "Holofoil", target: { kind: "raw", condition: "NM" } as const };
    const load = async () => { bought = []; return store.load(query); };
    sell(start, 10);
    assert.equal((await load()).complete, true);

    now += 24 * hour; sell(start + 24 * hour, 150);
    const first = await load();
    assert.equal(bought.length, 60);
    assert.equal(first.complete, false, "sales are still missing");
    // Next time: the 5 new ones, then 60 of the 90 left over.
    now += 24 * hour; sell(start + 48 * hour, 5);
    const second = await load();
    assert.equal(bought.length, 65);
    assert.equal(second.sales.length, 135);
    // The page of new sales is kept when the older ones can't be read.
    now += 24 * hour; sell(start + 72 * hour, 5); broken = true;
    assert.equal((await load()).sales.length, 140);
    broken = false; now += 24 * hour;
    const last = await load();
    assert.equal(bought.length, 30);
    assert.equal(last.complete, true);
    assert.deepEqual(last.sales.map(sale => sale.id).sort((x, y) => x - y), listed.map(row => row.id));
    now += 24 * hour;
    await load();
    assert.equal(bought.length, 0, "nothing left to read");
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

test("a card from Movers is found by its id, on the printing listed, without reading any text", async () => {
    const detail = (variants: string[], set = "Hidden Legends") => ({ id: 77, tcg_player_id: 86550, name: "Jirachi (8)", number: "008", total_set_number: "101", rarity: "Holo Rare", set: { name: set },
        prices: variants.map(variant => ({ variant, condition: "Near Mint", market_price: 57.59 })) });
    const find = (record: ReturnType<typeof detail>, printing: string, id = "86550") => findListedCard({ tcgplayerId: id, printing }, "Jirachi 8/101", undefined,
        async path => path.startsWith("/cards?") ? { data: path.includes("tcg_player_id=86550&") ? [record] : [] } : record);
    const shape = (found: Awaited<ReturnType<typeof find>>) => found!.options.map(option => [option.finish, option.firstEdition]);

    const holo = await find(detail(["Holofoil", "Reverse Holofoil"]), "Holofoil");
    assert.deepEqual(shape(holo), [["holo", false]], "the other finish is another card on the list");
    assert.deepEqual([holo!.options[0]!.catalogId, holo!.options[0]!.name, holo!.options[0]!.number, holo!.target], ["pkmnprices-77", "Jirachi", "8/101", { kind: "raw", condition: "NM" }]);
    assert.deepEqual(shape(await find(detail(["Holofoil", "Reverse Holofoil"]), "Reverse Holofoil")), [["reverse-holo", false]]);
    // The listed edition comes first and the other stays one tap away.
    const both = ["Unlimited Holofoil", "1st Edition Holofoil"];
    assert.deepEqual(shape(await find(detail(both, "Neo Genesis"), "1st Edition Holofoil")), [["holo", true], ["holo", false]]);
    assert.deepEqual(shape(await find(detail(both, "Neo Genesis"), "Unlimited Holofoil")), [["holo", false], ["holo", true]]);
    // A label the record doesn't use never picks a finish for the person, unless there is only one.
    assert.equal(shape(await find(detail(["Holofoil", "Reverse Holofoil"]), "Cosmos")).length, 2);
    assert.deepEqual(shape(await find(detail(["Holofoil"]), "Cosmos")), [["holo", false]]);
    assert.equal(await find(detail(["Holofoil"]), "Holofoil", "1"), null);
    assert.equal(await find({ ...detail(["Holofoil"]), tcg_player_id: 5 }, "Holofoil"), null, "a record for another id is not this card");
});

test("the find route opens the listed card, and reads the text only when the catalog lacks it or the card is malformed", async t => {
    const calls: string[] = [];
    const app = express(); app.use(express.json());
    app.use("/api/value", valueRoutes({ creditsLeft: async () => null, find: async () => { calls.push("text"); return { from: "text", options: [] }; },
        listed: async (card: { tcgplayerId: string }) => { calls.push("id " + card.tcgplayerId); return card.tcgplayerId === "404" ? null : { from: "id", options: [] }; } } as any));
    const server = app.listen(0, "127.0.0.1"); t.after(() => server.close());
    await new Promise(done => server.once("listening", done));
    const post = async (card?: unknown) => (await (await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/value/find`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input: "Jirachi 8/101", card }) })).json()).from;
    assert.equal(await post({ tcgplayerId: "86550", printing: "Holofoil" }), "id");
    assert.equal(await post({ tcgplayerId: "404", printing: "Holofoil" }), "text");
    assert.equal(await post({ tcgplayerId: "1&per_page=100", printing: "Holofoil" }), "text");
    assert.equal(await post(), "text");
    assert.deepEqual(calls, ["id 86550", "id 404", "text", "text", "text"]);
});

test("a set's own EX is not taken for the card's, and a real ex is never looked up again", async () => {
    const jirachi = { ...priced, name: "Jirachi", set: "Hidden Legends", number: "8/101" };
    const search = async (input: string, known: string) => {
        const asked: string[] = [];
        const plan = async ({ input }: { input: string }) => {
            asked.push(input);
            if (input !== known) throw new SearchInterpretationError("The interpretation omitted part of the card's printed name.");
            return { input, criteria: { name: "Jirachi" }, catalogStatus: "not-found", year: null, source: "ai", choices: [], notes: [] };
        };
        const { options, input: shown } = await findCardForValue(input, undefined, { plan: plan as never, get: unexpectedLookup,
            printings: async query => query.name === "Jirachi" ? [jirachi] : [] });
        return { asked, found: options.length, shown };
    };
    const typed = "Jirachi EX Hidden Legends 8/101", plain = "Jirachi Hidden Legends 8/101";
    assert.deepEqual(await search(typed, plain), { asked: [typed, plain], found: 1, shown: typed });
    assert.deepEqual(await search(typed, typed), { asked: [typed], found: 1, shown: typed });
    assert.deepEqual(await search("Jirachi EX Unknown Set", ""), { asked: ["Jirachi EX Unknown Set"], found: 0, shown: "Jirachi EX Unknown Set" });
});

test("Check value reads older sales only while the chosen condition is short, within its cap and the day's credits", async () => {
    const detail = fixture("charizard-base-detail.json"), now = () => Date.parse("2026-12-18T12:00:00Z");
    // Ten sales a day, one in ten of them Near Mint: the newest 120 rows hold 12.
    const lookup = async ({ nearMint = 10, credits = 15_000 as number | null, deeper = true, condition = "NM" as "NM" | "any" } = {}) => {
        const source = fakeListings(10, "2026-12-18"), saved = memory();
        const get = async (path: string) => {
            if (!path.includes("/listings/ebay?")) return detail;
            const page = await source.get(path);
            return { ...page, data: page.data.map((row: Json) => ({ ...row, title: `Charizard 4/102 ${row.id % nearMint === 0 ? "Near Mint" : "Lightly Played"}` })) };
        };
        const deps = { get, sales: createSalesStore({ get, store: saved, now, keep: async () => true }), read: async () => ({ reads: new Map(), failed: false }),
            label: async () => null, log: async () => {}, creditsLeft: async () => credits };
        const request = { catalogId: "pkmnprices-12927", target: { kind: "raw", condition } as const, today: "2026-12-18", deeper };
        const value = await valueCard(request, undefined, deps), first = source.paths.length;
        await valueCard(request, undefined, deps);
        assert.equal(source.paths.length, first, "a repeat buys nothing");
        assert.equal(new Set(source.paths).size, first, "no page is bought twice");
        return { rows: value.sales.length, used: value.estimate.salesUsed };
    };
    assert.deepEqual(await lookup({ deeper: false }), { rows: MAX_ROWS, used: 12 });
    assert.deepEqual(await lookup(), { rows: 200, used: DEEPER.enough });
    assert.deepEqual(await lookup({ nearMint: 2 }), { rows: MAX_ROWS, used: 60 }, "enough already");
    assert.equal((await lookup({ nearMint: 7000 })).rows, DEEPER.most, "a condition that hardly sells stops at the cap");
    assert.equal((await lookup({ condition: "any" })).rows, MAX_ROWS);
    assert.equal((await lookup({ credits: DEEPER.reserve - 1 })).rows, MAX_ROWS, "the day's credits are low");
    assert.equal((await lookup({ credits: null })).rows, MAX_ROWS, "or unknown");
});

test("a lookup that reads further back sends what is in hand first, then the whole answer", async () => {
    const detail = fixture("charizard-base-detail.json");
    const run = async (nearMint: number) => {
        const source = fakeListings(10, "2026-12-18"), sent: { sales: number; priced: boolean; pages: number }[] = [];
        const get = async (path: string) => {
            if (!path.includes("/listings/ebay?")) return detail;
            const page = await source.get(path);
            return { ...page, data: page.data.map((row: Json) => ({ ...row, title: `Charizard 4/102 ${row.id % nearMint === 0 ? "Near Mint" : "Lightly Played"}` })) };
        };
        const value = await valueCard({ catalogId: "pkmnprices-12927", target: { kind: "raw", condition: "NM" }, today: "2026-12-18", deeper: true,
            onPrimary: part => { sent.push({ sales: part.sales.length, priced: part.pokescout != null, pages: source.paths.length }); } }, undefined,
            { get, sales: createSalesStore({ get, store: memory(), now: () => Date.parse("2026-12-18T12:00:00Z"), keep: async () => true }),
                read: async () => ({ reads: new Map(), failed: false }), label: async () => null, log: async () => {}, creditsLeft: async () => 15_000 });
        return { sent, sales: value.sales.length };
    };
    const deep = await run(10);
    assert.deepEqual(deep, { sent: [{ sales: MAX_ROWS, priced: true, pages: MAX_ROWS / 20 }, { sales: 200, priced: true, pages: 10 }], sales: 200 });
    assert.deepEqual((await run(2)).sent, [], "nothing to wait for, so nothing is sent early");
});

test("when older sales can't be read, the ones in hand still price the card", async () => {
    const detail = fixture("charizard-base-detail.json"), source = fakeListings(10, "2026-12-18");
    let pages = 0;
    const get = async (path: string) => {
        if (!path.includes("/listings/ebay?")) return detail;
        if (++pages > 7) throw new Error("service down");
        const page = await source.get(path);
        return { ...page, data: page.data.map((row: Json) => ({ ...row, title: `Charizard 4/102 ${row.id % 1000 === 0 ? "Near Mint" : "Lightly Played"}` })) };
    };
    const value = await valueCard({ catalogId: "pkmnprices-12927", target: { kind: "raw", condition: "NM" }, today: "2026-12-18", deeper: true }, undefined,
        { get, sales: createSalesStore({ get, store: memory(), now: () => Date.parse("2026-12-18T12:00:00Z"), keep: async () => true }),
            read: async () => ({ reads: new Map(), failed: false }), label: async () => null, log: async () => {}, creditsLeft: async () => 15_000 });
    assert.equal(value.estimate.salesUsed, 12);
});

test("reading further back stops when title reads fail, and never pays again for sales a saved list already holds", async () => {
    const detail = fixture("charizard-base-detail.json"), now = () => Date.parse("2026-12-18T12:00:00Z");
    const run = async (saved: ReturnType<typeof memory>, reads: "fail" | "work") => {
        const source = fakeListings(10, "2026-12-18");
        let asked = 0;
        const get = async (path: string) => path.includes("/listings/ebay?") ? source.get(path) : detail;
        await valueCard({ catalogId: "pkmnprices-12927", target: { kind: "raw", condition: "NM" }, today: "2026-12-18", deeper: true }, undefined,
            { get, sales: createSalesStore({ get, store: saved, now, keep: async () => true }), label: async () => null, log: async () => {}, creditsLeft: async () => 15_000,
                read: async sales => { asked += sales.length; return reads === "fail" ? { reads: new Map(), failed: sales.length > 0 }
                    : { reads: new Map(sales.map(sale => [sale.id, { condition: "LP", confidence: 1, graded: false, lot: false, altered: false, edition: null }] as const)), failed: false }; } });
        return { pages: source.paths.length, asked };
    };
    assert.deepEqual(await run(memory(), "fail"), { pages: MAX_ROWS / 20, asked: MAX_ROWS });
    // Read to the cap, then the cursor put back where an older version left it.
    const full = memory();
    assert.equal((await run(full, "work")).pages, DEEPER.most / 20);
    const key = storeKey({ cardId: 12927, variant: "Holofoil", target: { kind: "raw", condition: "NM" } }), list = (await full.read(key))!;
    await full.write(key, { ...list, backfill: { cursor: "120", rows: 120 } });
    assert.equal((await run(full, "work")).pages, 0);
    await full.write(key, { ...list, sales: list.sales.slice(0, 300), backfill: { cursor: "120", rows: 120 } });
    assert.equal((await run(full, "work")).pages, DEEPER.step / 20, "one step finds nothing new and ends it");
});

test("older sales load a step at a time, and older or unstated ones are listed without setting the price", async () => {
    const detail = fixture("charizard-base-detail.json"), source = fakeListings(10, "2026-12-18"), saved = memory();
    const get = async (path: string) => {
        if (!path.includes("/listings/ebay?")) return detail;
        const page = await source.get(path);
        return { ...page, data: page.data.map((row: Json) => ({ ...row, title: `Charizard 4/102 ${row.id % 2 ? "Near Mint" : row.id % 10 ? "Holo" : "Near Mint lot of 3"}` })) };
    };
    const look = (credits: number, older = false) => valueCard({ catalogId: "pkmnprices-12927", target: { kind: "raw", condition: "NM" }, today: "2026-12-18", deeper: true, older }, undefined,
        { get, sales: createSalesStore({ get, store: saved, now: () => Date.parse("2026-12-18T12:00:00Z"), keep: async () => true }),
            read: async sales => ({ reads: new Map(sales.map(sale => [sale.id, { condition: "unknown", confidence: 1, graded: false, lot: false, altered: false, edition: null }] as const)), failed: false }),
            label: async () => null, log: async () => {}, creditsLeft: async () => credits });
    const first = await look(15_000);
    assert.deepEqual(first.salesCoverage, { sampled: MAX_ROWS, complete: false, older: true });
    assert.equal(first.otherSaleIds!.length, 48, "the unstated ones, not the lots");
    assert.equal((await look(100, true)).sales.length, MAX_ROWS, "not when the day's credits are low");
    const more = await look(15_000, true);
    assert.equal(more.sales.length, MAX_ROWS + OLDER.step);
    let last = more;
    for (let press = 0; press < 12; press++) last = await look(15_000, true);
    assert.equal(last.sales.length, OLDER.most);
    assert.deepEqual(last.salesCoverage, { sampled: OLDER.most, complete: false });
    assert.equal(new Set(source.paths).size, source.paths.length, "no page is bought twice");
    // Only the newest month sets the price of a card that sells this fast; the older ones are still listed.
    const set = last.sales.filter(sale => sale.counted), other = last.sales.filter(sale => last.otherSaleIds!.includes(sale.id));
    assert.equal(set.every(sale => sale.condition === "NM" && sale.soldOn >= "2026-11-18"), true);
    assert.equal(set.length + other.length, OLDER.most * 0.9);
});

test("a longer look back asks for as many sales as it needs, and reads their titles while the next page loads", async () => {
    assert.equal(deeperStep(120, 12), 80);
    assert.equal(deeperStep(120, 19), DEEPER.step);
    assert.equal(deeperStep(120, 2), DEEPER.longest);
    assert.equal(deeperStep(120, 0), 120);
    const detail = fixture("charizard-base-detail.json"), source = fakeListings(10, "2026-12-18"), log: string[] = [];
    let steps = 0;
    const get = async (path: string) => {
        if (!path.includes("/listings/ebay?")) return detail;
        log.push("page");
        const page = await source.get(path);
        return { ...page, data: page.data.map((row: Json) => ({ ...row, title: "Charizard 4/102 Holo" })) };
    };
    const store = createSalesStore({ get, store: memory(), now: () => Date.parse("2026-12-18T12:00:00Z"), keep: async () => true });
    const read = async (sales: readonly { id: number }[]) => { if (sales.length) log.push("titles");
        return { reads: new Map(sales.map(sale => [sale.id, { condition: sale.id % 24 ? "LP" : "NM", confidence: 1, graded: false, lot: false, altered: false, edition: null }] as const)), failed: false }; };
    const value = await valueCard({ catalogId: "pkmnprices-12927", target: { kind: "raw", condition: "NM" }, today: "2026-12-18", deeper: true }, undefined,
        { get, sales: { load: (...args) => { steps++; return store.load(...args); } }, read: read as never, label: async () => null, log: async () => {}, creditsLeft: async () => 15_000 });
    assert.ok(value.estimate.salesUsed >= DEEPER.enough || value.sales.length === DEEPER.most);
    assert.ok(steps <= 4, `${steps} rounds`);
    const older = log.slice(log.length - 6);
    assert.ok(older.join().includes("page,titles,page"), "titles are read between the pages");
});

test("a Base Set card typed without an edition offers Shadowless and 1st Edition beside Unlimited", async () => {
    const base = { catalogId: "pkmnprices-1", name: "Blastoise", number: "2/102", set: "Base Set", finish: "holo", firstEdition: false, edition: null, image: null } as const;
    const shadow = { ...base, catalogId: "pkmnprices-2", set: "Base Set (Shadowless)", edition: "shadowless" } as const, first = { ...shadow, firstEdition: true, edition: "first-edition" } as const;
    const look = async (criteria: object, failing = false) => (await findCardForValue("blastoise 2/102", undefined, { get: unexpectedLookup,
        plan: (async () => ({ input: "", criteria: { name: "Blastoise", number: "2/102", ...criteria }, catalogStatus: "not-found", year: null, source: "ai", choices: [], notes: [] })) as never,
        printings: async query => { if (!/shadowless/i.test(query.set ?? "")) return [base] as never; if (failing) throw new Error("down"); return [shadow, first, { ...shadow, number: "3/102" }] as never; } })).options;
    assert.deepEqual(await look({}), [base, shadow, first]);
    assert.deepEqual(await look({ edition: "any" }), [base, shadow, first]);
    assert.deepEqual(await look({ edition: "unlimited" }), [base]);
    assert.deepEqual(await look({}, true), [base], "the card itself still comes");
});

test("a wrong number or a series name still leads to the card, and says what was wrong", async () => {
    const card = (name: string, set: string, number: string, catalogId: string) => ({ catalogId, name, number, set, finish: "holo", firstEdition: false, edition: null, image: null }) as never;
    const look = async (input: string, criteria: object, cards: Record<string, never[]>, year: number | null = null) => {
        const { options, notes } = await findCardForValue(input, undefined, { get: unexpectedLookup,
            plan: (async () => ({ input, criteria, catalogStatus: "not-found", year, source: "ai", choices: [], notes: [] })) as never,
            printings: async query => query.number ? [] : cards[query.set ?? ""] ?? [] });
        return { found: options.map(option => `${option.set} ${option.number}`), notes };
    };
    const charizard = { "Base Set": [card("Charizard", "Base Set", "4/102", "pkmnprices-1")] };
    assert.deepEqual(await look("charizard 5/102 base", { name: "Charizard", set: "Base Set", number: "5/102" }, charizard),
        { found: ["Base Set 4/102"], notes: ["Base Set has no Charizard 5/102. It’s 4/102."] });
    for (const criteria of [{ name: "Charizard", set: "base" }, { name: "Charizard" }, { name: "Charizard base" }])
        assert.deepEqual(await look("charizard 5/102 base", { ...criteria, number: "5/102" }, charizard), { found: ["Base Set 4/102"], notes: ["Base Set has no Charizard 5/102. It’s 4/102."] });
    assert.deepEqual(await look("charizard 5/130 base set 2", { name: "Charizard", set: "Base Set 2", number: "5/130" }, charizard), { found: [], notes: [] }, "never another set");
    assert.deepEqual(await look("charizard 5/102", { name: "Charizard", number: "5/102" }, charizard), { found: [], notes: [] });
    assert.deepEqual(await look("1999 charizard 5/102 base", { name: "Charizard", set: "Base Set", number: "5/102" }, charizard, 1999), { found: [], notes: [] });
    assert.deepEqual(await look("1st edition charizard 5/102 base", { name: "Charizard", set: "Base Set", number: "5/102" }, charizard), { found: [], notes: [] }, "never another edition");
    const umbreon = { "Neo Discovery": [card("Umbreon", "Neo Discovery", "13/75", "pkmnprices-2"), card("Umbreon", "Neo Discovery", "32/75", "pkmnprices-3")] };
    for (const set of ["Neo", "Neo Genesis"]) assert.deepEqual(await look("umbreon neo", { name: "Umbreon", set }, umbreon), { found: ["Neo Discovery 13/75", "Neo Discovery 32/75"], notes: [] });
    assert.deepEqual(await look("umbreon neo genesis", { name: "Umbreon", set: "Neo Genesis" }, umbreon), { found: [], notes: [] });
});

test("the last name tried keeps the card's form", () => {
    assert.equal(catalogQueries({ name: "Charizard VMAX shiny gold" }).at(-1)!.name, "Charizard VMAX");
    assert.ok(!catalogQueries({ name: "Charizard VMAX shiny" }).some(query => query.name === "Charizard"));
    assert.ok(catalogQueries({ name: "Rayquaza EX Dragon" }).some(query => query.name === "Rayquaza" && query.set === "EX Dragon"));
});

// PKMNPrices files the original as "145" with no set total, so a search for 145/147 returns only its reprint.
function garchompCatalog() {
    const file = (id: number, setId: number, set: string, total: string | null) => ({ id, name: "Garchomp C Lv.X", number: "145", total_set_number: total,
        set: { id: setId, name: set }, prices: [{ variant: "Holofoil", market_price: 30 }] });
    const cards = [file(16880, 1, "Celebrations: Classic Collection", "147"), file(18833, 2, "Supreme Victors", null), file(5, 3, "DP Black Star Promos", null)];
    const searches: (string | null)[] = [];
    const get = async (path: string) => {
        const url = new URL(path, "https://api.pkmnprices.com/v1"), id = Number(url.pathname.split("/")[2]);
        if (url.pathname.startsWith("/sets/")) return { ...cards.find(card => card.set.id === id)!.set, language: "English" };
        if (id) return cards.find(card => card.id === id);
        const total = url.searchParams.get("total_set_number");
        searches.push(total);
        const data = cards.filter(card => !total || card.total_set_number === total);
        return { data, pagination: { total: data.length, total_pages: 1 } };
    };
    const resolve: typeof resolvePkmnPricesCatalog = (request, signal) => resolvePkmnPricesCatalog(request, signal, { get });
    const printings: typeof printingOptions = (card, signal) => printingOptions(card, signal, resolve, (async () => null) as never, get);
    return { searches, get, resolve, printings };
}
const REPRINT = "Celebrations: Classic Collection";

test("a card the price catalog files without its set total is offered beside its reprint", async () => {
    const typed = { name: "Garchomp C LV.X", number: "145/147" };
    const sets = async (card: Parameters<typeof printingOptions>[0]) => (await garchompCatalog().printings(card)).map(option => option.set);
    assert.deepEqual(await sets(typed), ["Supreme Victors", REPRINT]);
    assert.deepEqual(await sets({ ...typed, set: "Supreme Victors" }), ["Supreme Victors", REPRINT], "a scan that read the set");
    // The reprint asked for by name is one card, and costs no second search.
    const named = garchompCatalog();
    assert.deepEqual((await named.printings({ ...typed, set: REPRINT })).map(option => option.set), [REPRINT]);
    assert.deepEqual(named.searches, ["147"]);
    // With no reprint and no set, nothing backs up the total, so the record isn't chosen.
    assert.deepEqual(await sets({ ...typed, number: "145/150" }), []);
});

test("a typed search the planner matched to the reprint offers the original too", async () => {
    const { get, resolve, printings } = garchompCatalog();
    const find = (input: string, set = "") => findCardForValue(input, undefined, { get, printings, plan: createSearchPlanner({
        interpret: async text => ({ input: text, criteria: { name: "Garchomp C LV.X", set, number: "145/147" }, year: null, source: "ai", notes: [], ambiguous: [] }),
        catalog: async query => (await resolve(query))!, photoEditions: async items => items }) });
    assert.deepEqual((await find("Garchomp C LV.X 145/147")).options.map(option => [option.catalogId, option.set]),
        [["pkmnprices-18833", "Supreme Victors"], ["pkmnprices-16880", REPRINT]]);
    assert.deepEqual((await find("Garchomp C LV.X 145/147 Celebrations Classic Collection", REPRINT)).options.map(option => option.set), [REPRINT]);
});

// Classic Collection reprints keep the original's name, number and total. [reprint's name, number, total, original's set, original's own name when it differs]
const REPRINTED: [string, string, string, string, string?][] = [["Blastoise", "2", "102", "Base Set"], ["Venusaur", "15", "102", "Base Set"], ["Charizard", "4", "102", "Base Set"], ["Imposter Professor Oak", "73", "102", "Base Set"],
    ["Dark Gyarados", "8", "82", "Team Rocket"], ["Here Comes Team Rocket!", "15", "82", "Team Rocket"], ["Rocket's Zapdos", "15", "132", "Gym Challenge"], ["Cleffa", "20", "111", "Neo Genesis"],
    ["Shining Magikarp", "66", "64", "Neo Revelation"], ["Mew ex", "88", "92", "Legend Maker"], ["Gardevoir ex (Delta Species)", "93", "101", "Dragon Frontiers"], ["Umbreon Star", "17", "17", "POP Series 5"],
    ["Reshiram", "113", "114", "Black and White", "Reshiram (113 Full Art)"], ["Zekrom", "114", "114", "Black and White", "Zekrom (114 Full Art)"], ["Mewtwo EX", "54", "99", "Next Destinies"], ["M Rayquaza EX", "76", "108", "XY - Roaring Skies"]];

test("the set in the words decides between a card and its reprint, and another set never opens in its place", async () => {
    for (const [name, number, total, set, filed = name] of REPRINTED) {
        const find = async (typed: string, held: string[]) => {
            const cards = [[1, set, filed], [2, REPRINT, name]].filter(([, set]) => held.includes(set as string)).map(([id, set, name]) => ({ id: id as number, name: name as string, number, total_set_number: total,
                set: { id: id as number, name: set as string }, prices: [{ variant: "Holofoil", market_price: 30 }] }));
            const get = async (path: string) => {
                const url = new URL(path, "https://api.pkmnprices.com/v1"), id = Number(url.pathname.split("/")[2]);
                if (url.pathname.startsWith("/sets/")) return { ...cards.find(card => card.set.id === id)!.set, language: "English" };
                return id ? cards.find(card => card.id === id) : { data: cards, pagination: { total: cards.length, total_pages: 1 } };
            };
            const resolve: typeof resolvePkmnPricesCatalog = (request, signal) => resolvePkmnPricesCatalog(request, signal, { get });
            const { options, notes } = await findCardForValue(`${name} ${number}/${total} ${typed}`, undefined, { get, printings: (card, signal) => printingOptions(card, signal, resolve, (async () => null) as never, get),
                plan: createSearchPlanner({ interpret: async text => ({ input: text, criteria: { name, set: typed, number: `${number}/${total}` }, year: null, source: "ai", notes: [], ambiguous: [] }),
                    catalog: async query => (await resolve(query))!, photoEditions: async items => items }) });
            return { sets: [...new Set(options.map(option => option.set))], notes: notes.join(" ") };
        };
        assert.deepEqual(await find(set, [set, REPRINT]), { sets: [set], notes: "" }, `${name}, ${set}`);
        assert.deepEqual((await find(REPRINT, [set, REPRINT])).sets, [REPRINT], name);
        assert.deepEqual((await find("", [set, REPRINT])).sets.sort(), [set, REPRINT].sort(), `${name} with no set offers both`);
        for (const [asked, held] of [[set, REPRINT], [REPRINT, set]] as const) {
            const { sets, notes } = await find(asked, [held]);
            assert.deepEqual(sets, [], `${name}: ${held} opened for ${asked}`);
            assert.ok(notes.includes(asked) && notes.includes(held), notes);
        }
    }
});

test("a catalog label beside the card's own number isn't part of its name", () => {
    const named = (name: string, number: string, total: string) => printedCatalogName({ name, number, total_set_number: total });
    for (const [filed, number, total, name] of [["Zekrom (114 Full Art)", "114", "114", "Zekrom"], ["M Mewtwo EX (160 Full Art)", "160", "162", "M Mewtwo EX"], ["Giratina VSTAR (201) (Secret)", "201", "196", "Giratina VSTAR"],
        ["Mewtwo EX (163 Secret Full Art)", "163", "162", "Mewtwo EX"], ["M Kangaskhan EX (109 Secret Rare)", "109", "106", "M Kangaskhan EX"], ["Zekrom (115 Full Art Secret Rare)", "115", "113", "Zekrom"],
        ["Raichu (#19 Non-Holo)", "19", "30", "Raichu"], ["Ampharos (H1)", "H01", "H32", "Ampharos"]] as const)
        assert.ok(sameCatalogName(named(filed, number, total), name), filed);
    for (const [filed, number, total] of [["Zekrom (99 Full Art)", "114", "114"], ["Metal Energy (2023)", "8", "8"], ["Electabuzz (Best of Game 1 Promo)", "1", "9"], ["Natu (28 Delta)", "28", "108"], ["Potion (#15 - Wigglytuff)", "15", "30"]] as const)
        assert.ok(!sameCatalogName(named(filed, number, total), filed.split(" (")[0]), filed);
});
