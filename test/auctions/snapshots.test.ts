import { test } from "node:test";
import assert from "node:assert/strict";
import { OBSERVATION_LIMIT, SNAPSHOT_LIMIT, UNMATCHED_AFTER_DAYS, createSnapshotLog, legacyItemId, scoreSnapshots, settledObservations, snapshotKey, type AuctionSnapshot, type SnapshotStore } from "../../server/auctions/snapshots.ts";

// Synthetic auctions only.

function memory() {
    const saved = new Map<string, unknown>();
    const store: SnapshotStore = { async read(key) { return (saved.get(key) as never) ?? null; }, async write(key, value) { saved.set(key, structuredClone(value)); },
        async readIndex() { return (saved.get("index") as never) ?? null; }, async writeIndex(value) { saved.set("index", structuredClone(value)); } };
    return { saved, store };
}
const NOW = new Date("2026-12-21T12:00:00.000Z");
const sighting = (n: number, extra: Partial<AuctionSnapshot> = {}) => ({
    itemId: String(100000000000 + n), scope: "PSA 9", grade: "PSA 9", endTime: "2026-12-21T20:00:00.000Z",
    soldValue: 300, predicted: 273, range: { low: 243, high: 308 }, aboveUsual: false,
    bidding: { currentBid: 150, bids: 6, nextBid: 152.5, minutesLeft: 480 }, ...extra,
});
const { bidding: _bidding, ...base } = sighting(1);

test("the eBay item number comes from a Browse id; anything else has none", () => {
    assert.equal(legacyItemId("v1|123456789012|0"), "123456789012");
    assert.equal(legacyItemId("v1|123456789012|987"), null);
    assert.equal(legacyItemId("123"), null);
});

test("a search records what it predicted, once per auction, with the bidding at each sighting and no seller, title or photo", async () => {
    const { saved, store } = memory();
    const log = createSnapshotLog(store, () => NOW);
    await log.record("pkmnprices-1", [sighting(1), sighting(2)]);
    await log.record("pkmnprices-1", [sighting(1, { predicted: 999, bidding: { currentBid: 200, bids: 11, nextBid: 205, minutesLeft: 5 } })]);
    const rows = (await log.read("pkmnprices-1"))!;
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], { ...base, seenAt: NOW.toISOString(), sightings: 2, method: "factor-0.91", final: null, status: "pending",
        observations: [{ at: NOW.toISOString(), currentBid: 150, bids: 6, nextBid: 152.5, minutesLeft: 480 }, { at: NOW.toISOString(), currentBid: 200, bids: 11, nextBid: 205, minutesLeft: 5 }] });
    // The first prediction shown is the one scored.
    assert.equal(rows[0]!.predicted, 273);
    const stored = JSON.stringify(saved.get(snapshotKey("pkmnprices-1")));
    for (const field of ["seller", "title", "image", "shipping", "url"]) assert.ok(!stored.includes(`"${field}"`), field);
    assert.deepEqual(await log.all(), rows);
    assert.ok(rows[0]!.observations.length <= OBSERVATION_LIMIT);
});

test("settled sightings become end-game training rows; pending ones don't", () => {
    const row = { ...base, seenAt: NOW.toISOString(), sightings: 1, method: "factor-0.91",
        observations: [{ at: NOW.toISOString(), currentBid: 150, bids: 6, nextBid: 152.5, minutesLeft: 480 }] };
    const rows: AuctionSnapshot[] = [{ ...row, status: "settled", final: { price: 280, soldOn: "2026-12-21", saleType: "auction" } }, { ...row, status: "pending", final: null }];
    assert.deepEqual(settledObservations(rows), [{ usual: 300 * 0.91, currentBid: 150, bids: 6, minutesLeft: 480, nextBid: 152.5, final: 280, seenAt: NOW.toISOString() }]);
});

test("the log keeps only the newest snapshots", async () => {
    const { store } = memory();
    const log = createSnapshotLog(store, () => NOW);
    await log.record("pkmnprices-1", Array.from({ length: SNAPSHOT_LIMIT + 5 }, (_, n) => sighting(n)));
    const rows = (await log.read("pkmnprices-1"))!;
    assert.equal(rows.length, SNAPSHOT_LIMIT);
    assert.equal(rows[0]!.itemId, String(100000000005));
});

test("ended auctions settle from the sold sales that carry their item number", async () => {
    const { store } = memory();
    let now = NOW;
    const log = createSnapshotLog(store, () => now);
    await log.record("pkmnprices-1", [sighting(1), sighting(2), sighting(3, { endTime: "2026-12-30T00:00:00.000Z" })]);
    now = new Date("2026-12-22T12:00:00.000Z");
    const settled = await log.settle("pkmnprices-1", [
        { itemId: String(100000000001), price: 281, soldOn: "2026-12-21", saleType: "auction" },
        // Still running: a sale with its number can't be this auction's end yet.
        { itemId: String(100000000003), price: 50, soldOn: "2026-12-21", saleType: "fixed_price" },
        { itemId: null, price: 10, soldOn: "2026-12-21", saleType: "auction" },
    ]);
    assert.equal(settled, 1);
    const rows = (await log.read("pkmnprices-1"))!;
    assert.deepEqual(rows[0]!.final, { price: 281, soldOn: "2026-12-21", saleType: "auction" });
    assert.equal(rows[0]!.status, "settled");
    assert.equal(rows[1]!.status, "pending");
    assert.equal(rows[2]!.status, "pending");
    // Settling again changes nothing.
    assert.equal(await log.settle("pkmnprices-1", [{ itemId: String(100000000001), price: 1, soldOn: "2026-12-22", saleType: "auction" }]), 0);
    assert.equal((await log.read("pkmnprices-1"))![0]!.final!.price, 281);
});

test("an auction with no sale long after it ended is marked unmatched (unsold or never collected)", async () => {
    const { store } = memory();
    let now = NOW;
    const log = createSnapshotLog(store, () => now);
    await log.record("pkmnprices-1", [sighting(1)]);
    now = new Date(Date.parse("2026-12-21T20:00:00.000Z") + (UNMATCHED_AFTER_DAYS + 1) * 86_400_000);
    await log.settle("pkmnprices-1", []);
    assert.equal((await log.read("pkmnprices-1"))![0]!.status, "unmatched");
});

test("settled snapshots are scored like the backtest: median miss, within 25%, lean and range coverage", () => {
    const base = { ...sighting(1), seenAt: NOW.toISOString(), sightings: 1, method: "factor-0.91", observations: [], status: "settled" as const };
    const rows: AuctionSnapshot[] = [
        { ...base, predicted: 100, range: { low: 90, high: 110 }, final: { price: 100, soldOn: "2026-12-21", saleType: "auction" } },
        { ...base, predicted: 100, range: { low: 90, high: 110 }, final: { price: 125, soldOn: "2026-12-21", saleType: "auction" } },
        { ...base, predicted: 100, range: { low: 90, high: 110 }, final: { price: 80, soldOn: "2026-12-21", saleType: "auction" } },
        { ...base, predicted: 100, range: null, final: null, status: "pending" },
    ];
    // Misses: 0, 0.2, 0.25 → median 0.2; leans 0, -0.2, +0.25 → median 0; inside: 1 of 3.
    assert.deepEqual(scoreSnapshots(rows), { settled: 3, medianMiss: 0.2, within25: 1, bias: 0, inRange: 1 / 3 });
    assert.deepEqual(scoreSnapshots([]), { settled: 0, medianMiss: null, within25: null, bias: null, inRange: null });
});
