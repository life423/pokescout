import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import express from "express";
import { catalogQueries, finishesOf, hasFirstEdition, printingFrom, printingOptions, valueCard, variantFor } from "../../server/value/service.ts";
import { loadSoldSales, parseSale, parseVolume } from "../../server/value/market-data.ts";
import { parseTarget, valueRoutes, VALUE_CREDIT_RESERVE } from "../../server/value/routes.ts";
import { parseTitleVerdicts, titleCheckRequest } from "../../server/value/title-check.ts";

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

test("a card value from recorded responses, with title verdicts applied", async () => {
    const pages: Record<string, unknown> = { "/cards/12927?currency=usd": fixture("charizard-base-detail.json") };
    const psa = fixture("charizard-base-psa8.json");
    const get = async (path: string) => pages[path] ?? (path.includes("/listings/ebay?") ? { ...psa, pagination: { has_more: false } } : null);
    let asked = 0;
    const value = await valueCard({ catalogId: "pkmnprices-12927", target: { kind: "graded", grader: "PSA", grade: "8", qualifier: null }, today: "2026-12-18" }, undefined, {
        get, titles: async sales => {
            asked = sales.length;
            const lonely = sales.find(sale => /New Cert/.test(sale.title))!;
            return { verdicts: new Map([[lonely.id, { keep: false, reason: "Title doesn't fit this card", condition: null }]]), complete: true };
        } });
    assert.equal(value.printing.finish, "holo");
    assert.ok(asked > 0 && asked < 20);
    assert.equal(value.sales.find(sale => /New Cert/.test(sale.title))!.reason, "ai-title");
    assert.equal(value.estimate.method, "ebay");
    assert.ok(value.estimate.price! > 1000);
    assert.equal(value.tcgplayer.length, 5);
    assert.deepEqual(value.notes, []);
});

test("title verdicts: a drop needs a reason, and conditions are checked", () => {
    const request = titleCheckRequest(["a", "b"], printingFrom(fixture("charizard-base-detail.json"), "holo"), { kind: "raw", condition: "NM" });
    assert.match(request.instructions, /Charizard 4\/102, Base Set, Holofoil, English/);
    assert.deepEqual(JSON.parse(request.prompt), { titles: [{ index: 0, title: "a" }, { index: 1, title: "b" }] });
    const parsed = parseTitleVerdicts({ verdicts: [{ index: 0, keep: false, reason: "lot", condition: null }, { index: 1, keep: true, reason: null, condition: "XX" }, { index: 9, keep: false }] }, 2);
    assert.deepEqual(parsed, [{ keep: false, reason: "Title describes more than one card", condition: null }, { keep: true, reason: null, condition: null }]);
});

test("targets: conditions, graders, half grades and qualifier tiers", () => {
    assert.deepEqual(parseTarget({ kind: "raw", condition: "LP" }), { kind: "raw", condition: "LP" });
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

test("Shadowless: Unlimited and 1st Edition are priced apart, and unlabeled sales belong to Unlimited", async () => {
    assert.equal(variantFor(shadowless, "holo"), "Unlimited Holofoil");
    assert.equal(variantFor(shadowless, "holo", true), "1st Edition Holofoil");
    assert.equal(hasFirstEdition(shadowless, "holo"), true);
    assert.equal(hasFirstEdition(baseSet, "holo"), false);
    assert.equal(printingFrom(shadowless, "holo", true).edition, "first-edition");
    assert.throws(() => printingFrom(baseSet, "holo", true), /no 1st Edition prices/);
    const row = { id: 1, title: "Shadowless Blastoise 2/102", price: 500, currency: "USD", sold_at: "2026-12-10T00:00:00Z", variant: null };
    assert.equal(parseSale(row), null);
    assert.equal(parseSale(row, "Unlimited Holofoil")!.variant, "Unlimited Holofoil");
    const page = { data: [row, { ...row, id: 2, variant: "1st Edition Holofoil", price: 4000 }], pagination: { has_more: false } };
    const paths: string[] = [];
    const { sales } = await loadSoldSales(19079, "Unlimited Holofoil", { kind: "raw", condition: "NM" }, async path => { paths.push(path); return page; }, true);
    assert.deepEqual(sales.map(sale => sale.id), [1]);
    assert.ok(!paths[0]!.includes("variant="));
    const volume = { data: [{ date: "2026-12-10", currency: "USD", variant: null, graded: false, sales: 3, median: 500 }, { date: "2026-12-11", currency: "USD", variant: "1st Edition Holofoil", graded: false, sales: 1, median: 4000 }] };
    assert.deepEqual(parseVolume(volume, "Unlimited Holofoil", false, true).map(day => day.sales), [3]);
    assert.deepEqual(parseVolume(volume, "Unlimited Holofoil", false), []);
});

test("a busy raw card reads on until two weeks are covered, a graded one stops at three pages", async () => {
    let calls = 0;
    const get = async () => { calls++; return { data: Array.from({ length: 20 }, (_, index) => ({ id: calls * 100 + index, title: "Charizard 4/102", price: 300, currency: "USD", sold_at: `2026-12-${String(18 - calls).padStart(2, "0")}`, variant: "Holofoil" })), pagination: { has_more: true, next_cursor: `c${calls}` } }; };
    await loadSoldSales(12927, "Holofoil", { kind: "raw", condition: "NM" }, get);
    assert.equal(calls, 5);
    calls = 0;
    await loadSoldSales(12927, "Holofoil", { kind: "graded", grader: "PSA", grade: "9", qualifier: null }, get);
    assert.equal(calls, 3);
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
});
