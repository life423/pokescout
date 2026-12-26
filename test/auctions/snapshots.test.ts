import { test } from "node:test";
import assert from "node:assert/strict";
import { legacyItemId, settledRows, type AuctionSnapshot } from "../../server/auctions/snapshots.ts";

// Synthetic auctions only.

const NOW = new Date("2026-12-21T12:00:00.000Z");
const base = {
    itemId: "100000000001", scope: "PSA 9", grade: "PSA 9", endTime: "2026-12-21T20:00:00.000Z",
    soldValue: 300, predicted: 273, range: { low: 243, high: 308 }, aboveUsual: false, features: [1, -0.05, 0, 0.01, 0.1, 2, 0.5, 1, 0] as number[] | null,
};

test("the eBay item number comes from a Browse id; anything else has none", () => {
    assert.equal(legacyItemId("v1|123456789012|0"), "123456789012");
    assert.equal(legacyItemId("v1|123456789012|987"), null);
    assert.equal(legacyItemId("123"), null);
});

test("settled auctions with features become training rows; pending ones and ones without features don't", () => {
    const row = { ...base, seenAt: NOW.toISOString(), sightings: 1, method: "factor-0.91" };
    const done = { status: "settled" as const, final: { price: 280, soldOn: "2026-12-21", saleType: "auction" } };
    const rows: AuctionSnapshot[] = [{ ...row, ...done }, { ...row, status: "pending", final: null }, { ...row, ...done, features: null }];
    // The ninth number is the old weekend feature: it told the day of the search, not the day the auction ended.
    assert.deepEqual(settledRows(rows), [{ features: base.features!.slice(0, 8), usual: 300 * 0.91, plain: 300 * 0.91, final: 280, seenAt: NOW.toISOString(), soldOn: "2026-12-21" }]);
});

test("the learned model is checked against the share the page uses now, slabs and ungraded cards apart", () => {
    const row = { ...base, seenAt: NOW.toISOString(), sightings: 1, method: "share-v1", status: "settled" as const, final: { price: 280, soldOn: "2026-12-21", saleType: "auction" } };
    const share = (middle: number) => ({ middle, low: 0.7, high: 1 }), raw = { ...row, features: [1, 0, 0, 0, 0, 0, 0, 0] };
    assert.deepEqual(settledRows([row, raw], { graded: share(0.9), raw: share(0.8) }).map(found => [found.usual, found.plain]), [[300 * 0.91, 270], [300 * 0.91, 240]]);
});

test("old settled snapshots from a fixed-price sale never train an auction model", () => {
    const legacy: AuctionSnapshot = { ...base, method: "factor-0.91", seenAt: NOW.toISOString(), sightings: 1,
        status: "settled", final: { price: 250, soldOn: "2026-12-21", saleType: "fixed_price" } };
    assert.deepEqual(settledRows([legacy]), []);
});
