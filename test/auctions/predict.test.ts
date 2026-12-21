import { test } from "node:test";
import assert from "node:assert/strict";
import { AUCTION_FACTOR, bidIncrement, conditionCode, nextBid, predictEnd } from "../../shared/auctions/predict.ts";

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
