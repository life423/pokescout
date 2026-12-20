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

test("one product request, exact printing, weighted conditions and 24h dollar change", async t => {
    const request = t.mock.method(globalThis, "fetch", async () => Response.json({ data: [{
        tcgplayerId: "2", variants: [
            { printing: "Reverse Holofoil", condition: "Near Mint", price: 50 },
            { printing: "Holofoil", condition: "Near Mint", price: 12, priceChange24hr: 20 },
            { printing: "Holofoil", condition: "Lightly Played", price: 8, priceChange24hr: -20 }
        ]
    }] }));
    const source = justTcgSource(2, undefined, "fixture");
    assert.deepEqual(await soldSummaries(value, source), [primary, {
        source: "justtcg", cents: 1200, change24hCents: 200, estimated: true, salesUsed: 0, windowDays: 0
    }]);
    const any = { ...value, target: { kind: "raw", condition: "any" }, mix: { NM: .25, LP: .75 } };
    const quote = await justTcgSource(2, undefined, "fixture").summarize(any);
    assert.equal(quote.cents, 900);
    assert.equal(quote.change24hCents, -100);
    assert.equal(request.mock.callCount(), 1);
    assert.equal(await source.summarize({ ...any, mix: { HP: 1 } }), null);
    assert.equal(await source.summarize({ ...value, target: { kind: "graded" } }), null);
    assert.equal(await source.summarize({ ...value, printing: { variant: "1st Edition Holofoil" } }), null);
});
