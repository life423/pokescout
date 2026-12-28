import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import type { SoldSale } from "../../shared/market-value.ts";
import { withProviderContext } from "../../server/lib/provider-context.ts";
import type { Observation } from "../../server/db/observations.ts";
import { valueRoutes } from "../../server/value/routes.ts";
import { valueCard, type ValueRequest } from "../../server/value/service.ts";
import type { QuoteProjection } from "../../server/value/final-quote.ts";
import { estimateFacts, saveFlowQuotes } from "../../server/value/flow-quote.ts";

const catalogId = "pkmnprices-54321";
const raw = { kind: "raw", condition: "NM" } as const;
const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
function sale(id: number, price: number, title = "Mew 1/10 NM"): SoldSale {
    return { id, price, title, currency: "USD", soldOn: day, saleType: "fixed_price", grader: null, grade: null, qualifier: null,
        variant: "Holofoil", attribution: "exact", sellerCountry: "US", itemId: "listing-" + id, url: "https://example.invalid/" + id };
}
function offline(sales: SoldSale[]) {
    const get = async () => ({ id: 54321, tcg_player_id: 777, name: "Mew", number: "1", total_set_number: 10, set: { name: "Fixture" },
        prices: [{ source: "tcgplayer", variant: "Holofoil", currency: "USD", condition: "Lightly Played", market_price: 65 }] });
    return { get, sales: { current: async () => true, load: async () => ({ sales, complete: false }) },
        creditsLeft: async () => 0, read: async () => ({ reads: new Map(), failed: false }) };
}

async function endpoint(t: TestContext, value: typeof valueCard) {
    const rows: Observation[] = [];
    const app = express().use(express.json()).use(valueRoutes({ value, creditsLeft: async () => null },
        undefined, (_card, photo) => photo, project => rows.push(project())));
    const server = app.listen(0, "127.0.0.1");
    t.after(() => { server.closeAllConnections(); server.close(); });
    await once(server, "listening");
    const post = (stream = false, extra = {}) => fetch("http://127.0.0.1:" + (server.address() as AddressInfo).port + "/", {
        method: "POST", headers: { "Content-Type": "application/json", Accept: stream ? "application/x-ndjson" : "application/json" },
        body: JSON.stringify({ catalogId, target: raw, ...extra })
    });
    return { rows, post };
}

test("one final price per successful JSON or streamed answer includes the reconciled market and the actual fixed sales", async t => {
    const fixed = [80, 90, 100, 110, 120].map((p, i) => sale(i + 1, p));
    fixed[0]!.saleType = "best_offer_accepted";
    const auctions = [55, 60].map((p, i) => ({ ...sale(i + 6, p), saleType: "auction" as const }));
    const deps = offline([...fixed, ...auctions, sale(8, 1, "Mew 1/10 NM Lot"), sale(9, 110, "Mew 1/10")]);
    let quotes = 0;
    const opinion = { summarize: async () => null, quotes: async () => {
        quotes++;
        return [{ condition: "Near Mint", price: 120, status: "current", windows: [] }];
    } };
    const { rows, post } = await endpoint(t, (request, signal) => valueCard(request, signal, { ...deps, opinion }));
    const lines = (await (await post(true)).text()).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(lines.length, 2);
    const [first, last] = lines;
    assert.equal(first.value.pokescout.price, 100);
    assert.equal(first.value.estimate.price, 90);
    assert.ok(last.pokescout.price > 100);
    assert.equal(rows.length, 1);
    const { data, table } = rows[0]!;
    assert.equal(table, "value_snapshots");
    assert.deepEqual([data.kind, data.version, data.formulaVersion], ["value-final-quote", 2, 4]);
    assert.deepEqual([data.tcgplayerId, data.build], [777, process.env.POKESCOUT_VERSION?.trim() || null]);
    assert.deepEqual([data.price, data.salesOnlyPrice, data.marketUsed, data.basis], [last.pokescout.price, 90, 120, "buy-it-now"]);
    assert.equal(data.preliminary, 100, "the price shown first stays beside the final one");
    assert.deepEqual([data.newestDays, data.range], [1, null]);
    assert.ok(data.spread > 0.1 && data.spread < 0.2);
    assert.deepEqual(data.marketInputs.map(m => m.condition), ["NM"], "daily-only LP was not used by the formula");
    assert.deepEqual(data.used.map(s => s.id), [5, 4, 3, 2, 1]);
    assert.equal(data.used.at(-1).saleType, "best_offer_accepted");
    assert.deepEqual(data.excluded, { unread: [9], lot: [8], "outside-selection": [7, 6] });
    assert.deepEqual(data.coverage, { sampled: 9, complete: false, unread: 1 });
    assert.ok(Date.parse(data.finalizedAt) >= Date.parse(data.checkedAt));
    assert.doesNotMatch(JSON.stringify(rows), /listing-|example\.invalid|Mew 1\/10|"(?:image|title|seller|url|itemId)":/i);
    assert.doesNotMatch(JSON.stringify(lines), /value-final-quote|marketInputs/);
    const json = await (await post(false, { salesLater: true })).json();
    assert.equal(rows.length, 2);
    assert.equal(rows[1]!.data.price, json.pokescout.price);
    assert.equal(rows[1]!.data.preliminary, undefined, "a plain answer shows nothing first");
    assert.notEqual(rows[0]!.key, rows[1]!.key);
    assert.equal(quotes, 2, "saving adds no requests");
});

test("completed no-price targets count for coverage, pending, mixed, nested, dated and replay lookups do not", async t => {
    const deps = offline([]);
    const saved: Observation[] = [];
    const collect = (project: QuoteProjection) => saved.push(project());
    const run = (extra: Partial<ValueRequest> = {}) => valueCard({ catalogId, target: raw, onFinalQuote: collect, ...extra }, undefined, deps);
    assert.equal((await run()).pokescout, null);
    assert.equal(saved.length, 1);
    assert.equal(saved[0]!.data.price, null);
    assert.equal(saved[0]!.data.salesUsed, 0);
    deps.sales.current = async () => false;
    assert.equal((await run({ salesLater: true })).salesWaiting, true);
    await run({ target: { kind: "raw", condition: "any" } });
    await run({ today: day });
    await withProviderContext({ creditCap: 100, feature: "flip" }, () => run());
    const previous = process.env.POKESCOUT_REPLAY;
    t.after(() => { if (previous === undefined) delete process.env.POKESCOUT_REPLAY; else process.env.POKESCOUT_REPLAY = previous; });
    process.env.POKESCOUT_REPLAY = "pipeline";
    await run();
    assert.equal(saved.length, 1);
});

test("nearby conditions retain their own evidence without inflating the target count or storing chart history", async () => {
    const saved: Observation[] = [];
    const deps = offline([1, 2, 3].map(id => sale(id, 68, "Mew 1/10 LP")));
    const result = await valueCard({ catalogId, target: raw, onFinalQuote: p => saved.push(p()) }, undefined, deps);
    const { data } = saved[0]!;
    assert.equal(data.price, result.pokescout?.price);
    assert.equal(data.basis, "nearby");
    assert.deepEqual(data.used, []);
    assert.deepEqual(data.nearby.from, [{ condition: "LP", sales: 3, ids: [3, 2, 1] }]);
    assert.ok(!("days" in data.nearby));
});

test("an older-sales refresh for a slab preserves grade, qualifier and distinct evidence", async t => {
    const target = { kind: "graded", grader: "CGC", grade: "10", qualifier: "Pristine" } as const;
    const matching = { ...sale(1, 150, "Mew 1/10 CGC Pristine 10"), grader: "CGC", grade: "10", qualifier: "Pristine" };
    const other = { ...sale(2, 50, "Mew 1/10 CGC 10"), grader: "CGC", grade: "10" };
    const deps = offline([matching, other]);
    const { rows, post } = await endpoint(t, (request, signal) => valueCard(request, signal, deps));
    const answer = await (await post(false, { target, older: true })).json();
    assert.equal(answer.pokescout.price, 150);
    assert.equal(rows.length, 1);
    const { data } = rows[0]!;
    assert.deepEqual(data.target, target);
    assert.deepEqual(data.used.map(s => s.id), [1]);
    assert.deepEqual(data.excluded, { "other-grade": [2] });
    assert.equal(data.price, answer.pokescout.price);
});

test("flow quotes take counted sale IDs from the exact auction band or slab, without changing the lookup", async () => {
    const rows = [sale(1, 150), sale(2, 95, "Mew 1/10 LP"), sale(3, 105, "Mew 1/10 LP")];
    const value = await withProviderContext({ creditCap: 121, feature: "auctions" }, () =>
        valueCard({ catalogId, target: { kind: "raw", condition: "any" } }, undefined, offline(rows)));
    const before = structuredClone(value);
    assert.deepEqual(estimateFacts(value, "LP").used.map(row => row.id).sort(), [2, 3]);
    assert.deepEqual(estimateFacts(value, "NM").used.map(row => row.id), [1]);
    assert.deepEqual(value, before);
    const target = { kind: "graded", grader: "PSA", grade: "8", qualifier: null } as const;
    const slab = await withProviderContext({ creditCap: 121, feature: "auctions" }, () =>
        valueCard({ catalogId, target }, undefined, offline([{ ...sale(4, 175, "Mew 1/10 PSA 8"), grader: "PSA", grade: "8" }, sale(5, 40)])));
    assert.deepEqual(estimateFacts(slab, null).used.map(row => row.id), [4]);
    assert.deepEqual(estimateFacts(slab, null).target, target);
});

test("flow quotes skip all three flows during replay", async t => {
    const previous = process.env.POKESCOUT_REPLAY;
    t.after(() => { if (previous === undefined) delete process.env.POKESCOUT_REPLAY; else process.env.POKESCOUT_REPLAY = previous; });
    process.env.POKESCOUT_REPLAY = "pipeline";
    let writes = 0;
    for (const flow of ["find", "flip", "auctions"] as const) saveFlowQuotes(flow, () => [], () => { writes++; });
    await new Promise(setImmediate);
    assert.equal(writes, 0);
});

test("every flow's row says which version of the shared sale checks it used", async () => {
    const rows: Observation[] = [];
    saveFlowQuotes("find", () => [{ role: "worth", price: 1 }], project => rows.push(...project()));
    await new Promise(setImmediate);
    assert.deepEqual(rows.map(({ data }) => [data.flow, data.formulaVersion, data.salesVersion]), [["find", 1, 4]]);
});

test("an optional market outage leaves the final quote on its actual sales basis", async () => {
    const saved: Observation[] = [];
    const offlineMarket = async () => { throw new Error("offline"); };
    const deps = { ...offline([sale(1, 70)]), opinion: { summarize: offlineMarket, quotes: offlineMarket } };
    const answer = await valueCard({ catalogId, target: raw, onFinalQuote: p => saved.push(p()) }, undefined, deps);
    assert.equal(answer.pokescout?.price, 70);
    assert.deepEqual([saved[0]!.data.price, saved[0]!.data.marketInputs, saved[0]!.data.marketUsed], [70, [], null]);
});

test("a failed stream can finish with HTTP 200 without a final quote", async t => {
    t.mock.method(console, "error", () => {});
    const { rows, post } = await endpoint(t, async (request, signal) => {
        const answer = await valueCard(request, signal, offline([sale(1, 100)]));
        request.onPrimary!(answer);
        throw new Error("failed after initial evidence");
    });
    const response = await post(true);
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(await response.text()).value.pokescout.price, 100);
    assert.deepEqual(rows, []);
});
