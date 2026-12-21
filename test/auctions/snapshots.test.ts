import { test } from "node:test";
import assert from "node:assert/strict";
import { SNAPSHOT_LIMIT, UNMATCHED_AFTER_DAYS, createSnapshotLog, legacyItemId, scoreSnapshots, settledRows, snapshotKey, type AuctionSnapshot, type SnapshotStore } from "../../server/auctions/snapshots.ts";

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
    soldValue: 300, predicted: 273, range: { low: 243, high: 308 }, aboveUsual: false, features: [1, -0.05, 0, 0.01, 0.1, 2, 0.5, 1, 0] as number[] | null, ...extra,
});
const base = sighting(1);

test("the eBay item number comes from a Browse id; anything else has none", () => {
    assert.equal(legacyItemId("v1|123456789012|0"), "123456789012");
    assert.equal(legacyItemId("v1|123456789012|987"), null);
    assert.equal(legacyItemId("123"), null);
});

test("a search records what it predicted, once per auction, with our features and no eBay bid, seller, title or photo", async () => {
    const { saved, store } = memory();
    const log = createSnapshotLog(store, () => NOW);
    await log.record("pkmnprices-1", [sighting(1), sighting(2)]);
    await log.record("pkmnprices-1", [sighting(1, { predicted: 999 })]);
    const rows = (await log.read("pkmnprices-1"))!;
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], { ...base, seenAt: NOW.toISOString(), sightings: 2, method: "factor-0.91", final: null, status: "pending" });
    // The first prediction shown is the one scored.
    assert.equal(rows[0]!.predicted, 273);
    const stored = JSON.stringify(saved.get(snapshotKey("pkmnprices-1")));
    for (const field of ["seller", "title", "image", "shipping", "url", "bids", "currentBid", "nextBid", "minutesLeft"]) assert.ok(!stored.includes(`"${field}"`), field);
    assert.deepEqual(await log.all(), rows);
});

test("settled auctions with features become training rows; pending ones and ones without features don't", () => {
    const row = { ...base, seenAt: NOW.toISOString(), sightings: 1, method: "factor-0.91" };
    const done = { status: "settled" as const, final: { price: 280, soldOn: "2026-12-21", saleType: "auction" } };
    const rows: AuctionSnapshot[] = [{ ...row, ...done }, { ...row, status: "pending", final: null }, { ...row, ...done, features: null }];
    assert.deepEqual(settledRows(rows), [{ features: base.features, usual: 300 * 0.91, final: 280, seenAt: NOW.toISOString() }]);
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

test("only an auction sale settles an auction: a fixed-price, Best Offer or untyped sale with the same item number never does", async () => {
    const { store } = memory();
    let now = NOW;
    const log = createSnapshotLog(store, () => now);
    await log.record("pkmnprices-1", [sighting(1), sighting(2), sighting(3), sighting(4)]);
    now = new Date("2026-12-22T12:00:00.000Z");
    const settled = await log.settle("pkmnprices-1", [
        { itemId: String(100000000001), price: 120, soldOn: "2026-12-21", saleType: "fixed_price" },
        { itemId: String(100000000002), price: 140, soldOn: "2026-12-21", saleType: "best_offer_accepted" },
        { itemId: String(100000000003), price: 160, soldOn: "2026-12-21", saleType: null },
        { itemId: String(100000000004), price: 280, soldOn: "2026-12-21", saleType: "auction" },
    ]);
    assert.equal(settled, 1);
    const rows = (await log.read("pkmnprices-1"))!;
    assert.deepEqual(rows.map(row => row.status), ["pending", "pending", "pending", "settled"]);
    assert.equal(rows[3]!.final!.price, 280);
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
    const base = { ...sighting(1), seenAt: NOW.toISOString(), sightings: 1, method: "factor-0.91", status: "settled" as const };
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

test("old settled snapshots from a fixed-price sale never score or train an auction model", () => {
    const legacy: AuctionSnapshot = { ...base, method: "factor-0.91", seenAt: NOW.toISOString(), sightings: 1,
        status: "settled", final: { price: 250, soldOn: "2026-12-21", saleType: "fixed_price" } };
    assert.deepEqual(settledRows([legacy]), []);
    assert.equal(scoreSnapshots([legacy]).settled, 0);
});
