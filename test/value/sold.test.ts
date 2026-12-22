import test from "node:test";
import assert from "node:assert/strict";
import { justTcgSource, soldSummaries } from "../../server/value/sold.ts";

const value = {
    estimate: { price: 12.34, estimated: false, salesUsed: 4, windowDays: 30 },
    target: { kind: "raw", condition: "NM" }, printing: { variant: "Holofoil" }
};
const primary = { source: "pkmnprices", cents: 1234, estimated: false, salesUsed: 4, windowDays: 30 };

test("missing credentials and failed providers leave the sold estimate intact", async t => {
    assert.equal(justTcgSource(1, undefined, ""), null);
    t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 429 }));
    for (const source of [null, justTcgSource(1, undefined, "fixture"), { async summarize() { throw Error(); } }])
        assert.deepEqual(await soldSummaries(value, source), [primary]);
});

test("one product request, exact printing, weighted conditions and sale totals", async t => {
    const request = t.mock.method(globalThis, "fetch", async () => Response.json({ data: [{
        external_ids: { tcgplayer: "2" }, variants: [
            { printing: "Reverse Holofoil", condition: "Near Mint", price: 50 },
            { printing: "Holofoil", condition: "Near Mint", price: 12, avg: 11 },
            { printing: "Holofoil", condition: "Lightly Played", price: 8, avg: 7, sales: 12 }
        ].map(row => ({ ...row, language: "English", type: "raw", markets: [{ region: "US", currency: "USD", price_status: "current",
            price: row.price, periods: { "7d": { sales_count: row.sales ?? 4, change_pct: -43, avg: row.avg, min: row.avg - 1, max: row.avg + 1 } } }] }))
    }] }));
    const totals = (sales, average) => [{ days: 7, sales, average, low: average - 1, high: average + 1 }, { days: 30, sales: 0, average: null, low: null, high: null }];
    const source = justTcgSource(2, undefined, "fixture");
    assert.deepEqual(await soldSummaries(value, source), [primary, {
        source: "justtcg", cents: 1200, periods: totals(4, 11),
        // Every condition comes back whichever one is chosen, and a window JustTCG leaves out had no sales.
        conditions: [{ condition: "NM", windows: totals(4, 11) }, { condition: "LP", windows: totals(12, 7) }], estimated: true, salesUsed: 0, windowDays: 0
    }]);
    const any = { ...value, target: { kind: "raw", condition: "any" }, mix: { NM: .25, LP: .75 } };
    const quote = await justTcgSource(2, undefined, "fixture").summarize(any);
    assert.equal(quote.cents, 900);
    assert.equal(request.mock.callCount(), 1);
    // The average is over all 16 sales, not the middle of the two conditions' averages.
    assert.deepEqual(quote.periods[0], { days: 7, sales: 16, average: 8, low: 6, high: 12 });
    assert.equal(quote.periods[1].sales, 0);
    assert.equal((await source.summarize({ ...any, mix: { HP: 1 } })).cents, null);
    assert.equal(await source.summarize({ ...value, target: { kind: "graded" } }), null);
    assert.equal(await source.summarize({ ...value, printing: { variant: "1st Edition Holofoil" } }), null);
});

test("sale totals survive a condition JustTCG doesn't price, and say nothing when it gives no windows", async t => {
    t.mock.method(globalThis, "fetch", async () => Response.json({ data: [{ external_ids: { tcgplayer: "3" }, variants: [
        { printing: "Holofoil", condition: "Near Mint", language: "English", type: "raw", markets: [{ region: "US", currency: "USD", price_status: "stale", price: 12 }] },
    ] }] }));
    const quote = await justTcgSource(3, undefined, "fixture").summarize({ ...value, target: { kind: "raw", condition: "HP" } });
    assert.equal(quote.cents, null);
    assert.ok(quote.periods.every(p => p.sales === null && p.average === null));
    assert.deepEqual(quote.conditions, [{ condition: "NM", windows: [7, 30].map(days => ({ days, sales: null, average: null, low: null, high: null })) }]);
});

test("Value delivers the primary result before a delayed JustTCG patch on the same response", { timeout: 30000 }, async t => {
    const { default: express } = await import("express");
    const { valueRoutes } = await import("../../server/value/routes.ts");
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const router = valueRoutes({
        creditsLeft: async () => 5000,
        value: async request => {
            request.onPrimary({ ...value, sold: [primary] });
            await pending;
            return { ...value, sold: [primary, { source: "justtcg", periods: [{ days: 7, sales: 0, average: null, low: null, high: null }] }] };
        },
    });
    const server = express().use(express.json()).use("/value", router).listen(0, "127.0.0.1");
    t.after(() => { release(); server.closeAllConnections(); server.close(); });
    await new Promise(resolve => server.once("listening", resolve));
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/value", {
        method: "POST", headers: { Accept: "application/x-ndjson", "Content-Type": "application/json" },
        body: JSON.stringify({ catalogId: "pkmnprices-2", target: value.target }),
    });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    while (!buffer.includes("\n")) buffer += (await reader.read()).value;
    assert.deepEqual(JSON.parse(buffer).value.sold, [primary]);
    release();
    buffer = "";
    for (;;) {
        const part = await reader.read();
        if (part.done) break;
        buffer += part.value;
    }
    assert.equal(JSON.parse(buffer).sold[1].periods[0].sales, 0);
});
