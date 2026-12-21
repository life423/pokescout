import { test } from "node:test";
import assert from "node:assert/strict";
import { createLearnedModel } from "../../server/auctions/learned-model.ts";
import { FEATURES } from "../../shared/auctions/model.ts";
import type { AuctionSnapshot } from "../../server/auctions/snapshots.ts";

// Synthetic snapshots only.

const NOW = new Date("2026-12-21T12:00:00.000Z");
function settled(count: number): AuctionSnapshot[] {
    return Array.from({ length: count }, (_, i) => {
        const soldValue = 100 + (i % 37) * 9, usual = soldValue * 0.91, gap = (((i * 31) % 80) - 40) / 100;
        const features = FEATURES.map((name, j) => (j === 0 ? 1 : name === "auctionGap" ? gap : 0));
        const final = usual * Math.exp(0.8 * gap + (((i * 17) % 11) - 5) / 200);
        const at = new Date(Date.UTC(2026, 11, 1) + i * 3_600_000).toISOString();
        return { itemId: String(100000000000 + i), scope: "PSA 9", grade: "PSA 9", endTime: at, soldValue, predicted: Math.round(usual), range: null, aboveUsual: false,
            seenAt: at, sightings: 1, method: "factor-0.91", features, final: { price: final, soldOn: at.slice(0, 10), saleType: "auction" }, status: "settled" as const };
    });
}

test("the model is fit from settled snapshots, saved, and reused for a day", async () => {
    let now = NOW, reads = 0, saved: any = null;
    const model = createLearnedModel({ snapshots: async () => { reads++; return settled(300); }, read: async () => saved, write: async value => { saved = value; }, now: () => now });
    const first = await model.current();
    assert.equal(first.active, true, first.reason);
    assert.equal(reads, 1);
    assert.equal(saved.fittedAt, NOW.toISOString());
    // Within the day: the saved fit, no new read (another instance would do the same).
    now = new Date(NOW.getTime() + 3 * 3_600_000);
    const other = createLearnedModel({ snapshots: async () => { reads++; return []; }, read: async () => saved, write: async () => {}, now: () => now });
    assert.deepEqual(await other.current(), first);
    assert.equal(reads, 1);
    // A day later it refits.
    now = new Date(NOW.getTime() + 25 * 3_600_000);
    await model.current();
    assert.equal(reads, 2);
});

test("with too few settled auctions the fit says so and stays off", async () => {
    const model = createLearnedModel({ snapshots: async () => settled(10), read: async () => null, write: async () => {}, now: () => NOW });
    const fit = await model.current();
    assert.equal(fit.active, false);
    assert.equal(fit.model, null);
});
