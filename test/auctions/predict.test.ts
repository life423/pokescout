import { test } from "node:test";
import assert from "node:assert/strict";
import { AUCTION_FACTOR, AUCTION_RANGE, bidIncrement, conditionCode, likelyRange, nextBid, predictEnd } from "../../shared/auctions/predict.ts";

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
    assert.deepEqual(predictEnd(318, 215), { predicted: 289, aboveUsual: false });
    assert.deepEqual(predictEnd(540, 0.99), { predicted: 491, aboveUsual: false });
});

test("a next bid above the usual price becomes the floor and is flagged", () => {
    assert.deepEqual(predictEnd(318, 310), { predicted: 310, aboveUsual: true });
    assert.deepEqual(predictEnd(318, 310.5), { predicted: 311, aboveUsual: true });
});

test("no prediction without a sold value", () => {
    assert.deepEqual(predictEnd(null, 10), { predicted: null, aboveUsual: false });
    assert.deepEqual(predictEnd(0, 10), { predicted: null, aboveUsual: false });
    assert.deepEqual(predictEnd(Number.NaN, 10), { predicted: null, aboveUsual: false });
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
    assert.deepEqual(likelyRange(318, 215, true), { low: 258, high: 327 });
    // Raw: 289.38 × 0.70 = 202.6, × 1.16 = 335.7.
    assert.deepEqual(likelyRange(318, 0.99, false), { low: 203, high: 336 });
});

test("the next bid lifts the range: nothing below what eBay will take", () => {
    assert.deepEqual(likelyRange(318, 290, true), { low: 290, high: 327 });
    assert.deepEqual(likelyRange(318, 400.5, true), { low: 401, high: 401 });
});

test("no range without a sold value", () => {
    assert.equal(likelyRange(null, 10, true), null);
    assert.equal(likelyRange(0, 10, false), null);
});
