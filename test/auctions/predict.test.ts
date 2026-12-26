import { test } from "node:test";
import assert from "node:assert/strict";
import { AUCTION_FACTOR, AUCTION_RANGE, bidIncrement, conditionCode, DEFAULT_SHARES, nextBid, predictEnd } from "../../shared/auctions/predict.ts";

test("eBay bid increments step up with the price", () => {
    assert.equal(bidIncrement(0.99), 0.05);
    assert.equal(bidIncrement(4.99), 0.25);
    assert.equal(bidIncrement(24.99), 0.5);
    assert.equal(bidIncrement(99.99), 1);
    assert.equal(bidIncrement(212.5), 2.5);
    assert.equal(bidIncrement(305), 5);
    assert.equal(bidIncrement(999), 10);
    assert.equal(bidIncrement(6000), 100);
});

test("the next bid is eBay's minimum when given, else the opening price or one increment over the high bid", () => {
    assert.equal(nextBid({ currentBid: 212.5, bids: 17, minimumBid: 215 }), 215);
    assert.equal(nextBid({ currentBid: 212.5, bids: 17 }), 215);
    assert.equal(nextBid({ currentBid: 0.99, bids: 0 }), 0.99);
    assert.equal(nextBid({ currentBid: 0.99, bids: 0, minimumBid: null }), 0.99);
    assert.equal(nextBid({ currentBid: 24.6, bids: 3 }), 25.1);
});

test("the prediction is the sold value times the auction factor, in whole dollars", () => {
    assert.equal(AUCTION_FACTOR, 0.91);
    assert.equal(predictEnd(318, DEFAULT_SHARES.raw).predicted, 289);
    assert.equal(predictEnd(540, DEFAULT_SHARES.graded).predicted, 491);
    assert.deepEqual(predictEnd(318, { middle: 0.84, low: 0.65, high: 0.99 }), { predicted: 267, range: { low: 207, high: 315 } });
});

test("no prediction or range without a sold value", () => {
    for (const none of [null, 0, Number.NaN]) assert.deepEqual(predictEnd(none, DEFAULT_SHARES.raw), { predicted: null, range: null });
});

test("photo conditions map to Value's condition codes", () => {
    assert.equal(conditionCode("mint"), "NM");
    assert.equal(conditionCode("near-mint"), "NM");
    assert.equal(conditionCode("lightly-played"), "LP");
    assert.equal(conditionCode("moderately-played"), "MP");
    assert.equal(conditionCode("heavily-played"), "HP");
    assert.equal(conditionCode("damaged"), "DMG");
    assert.equal(conditionCode(null), null);
});

test("the likely range is the usual auction price scaled by the backtest's 25th and 75th percentile misses", () => {
    assert.deepEqual(AUCTION_RANGE, { graded: [0.89, 1.13], raw: [0.7, 1.16] });
    // Slab: usual = 318 × 0.91 = 289.38 → 257.55 to 327.0.
    assert.deepEqual(predictEnd(318, DEFAULT_SHARES.graded).range, { low: 258, high: 327 });
    // Raw: 289.38 × 0.70 = 202.6, × 1.16 = 335.7.
    assert.deepEqual(predictEnd(318, DEFAULT_SHARES.raw).range, { low: 203, high: 336 });
});
