import assert from "node:assert/strict";
import test from "node:test";
import { acquisitionCost, MONEY_CONFIG } from "../../shared/money.ts";
import { deliveredVsValue, suggestMaxBid } from "../../shared/snipes/suggest.ts";

test("the suggested max keeps the delivered cost within value less the margin", () => {
    const max = suggestMaxBid({ value: 470, shipping: 6.5, margin: 0.1 })!;
    assert.ok(acquisitionCost(max, 6.5, MONEY_CONFIG.buying) <= 423);
    assert.ok(acquisitionCost(max + 0.01, 6.5, MONEY_CONFIG.buying) > 423, "one cent more would not fit");
    assert.equal(max, 384.26);
    for (const value of [1, 3.33, 19.99, 125, 999.99, 12_345.67]) for (const shipping of [0, 0.99, 4.5, 25]) {
        const bid = suggestMaxBid({ value, shipping, margin: 0.05 });
        if (bid === null) continue;
        assert.ok(acquisitionCost(bid, shipping, MONEY_CONFIG.buying) <= Math.round(value * 95) / 100);
    }
});

test("no suggestion when nothing positive fits or the inputs are unusable", () => {
    assert.equal(suggestMaxBid({ value: 5, shipping: 6 }), null);
    assert.equal(suggestMaxBid({ value: 0, shipping: 0 }), null);
    assert.equal(suggestMaxBid({ value: 100, shipping: -1 }), null);
    assert.equal(suggestMaxBid({ value: 100, shipping: 0, margin: 1 }), null);
});

test("delivered cost against value", () => {
    assert.equal(deliveredVsValue({ maxBid: 100, shipping: 0, value: 108.25 }), 0);
    assert.ok(deliveredVsValue({ maxBid: 440, shipping: 6.5, value: 470 })! > 0);
    assert.equal(deliveredVsValue({ maxBid: 10, shipping: 0, value: 0 }), null);
});
