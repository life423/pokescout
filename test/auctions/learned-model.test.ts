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

test("an unreadable or empty snapshot read never replaces a good fit: it is kept, retried, and dropped after a week", async () => {
    let now = NOW, saved: any = null, read: () => Promise<AuctionSnapshot[]> = async () => settled(300), writes = 0;
    const create = () => createLearnedModel({ snapshots: () => read(), read: async () => saved, write: async value => { writes++; saved = value; }, now: () => now });
    const good = await create().current();
    assert.equal(good.active, true);
    const later = (days: number) => { now = new Date(NOW.getTime() + days * 86_400_000); };
    later(2);
    for (const failed of [async () => [], async () => { throw new Error("database paused"); }]) {
        read = failed;
        assert.deepEqual(await create().current(), good);
    }
    assert.equal(writes, 1, "nothing is saved over the good fit");
    later(8);
    assert.equal((await create().current()).active, false, "an old fit is not used forever");
    assert.equal(writes, 1);
    // The database is back: the next search refits instead of waiting out a day.
    read = async () => settled(300);
    assert.equal((await create().current()).active, true);
    assert.equal(writes, 2);
});

test("real rows that no longer support the model do switch it off", async () => {
    let saved: any = { version: 1, fittedAt: new Date(NOW.getTime() - 2 * 86_400_000).toISOString(), fit: { active: true } };
    const model = createLearnedModel({ snapshots: async () => settled(10), read: async () => saved, write: async value => { saved = value; }, now: () => NOW });
    assert.equal((await model.current()).active, false);
    assert.equal(saved.fit.active, false);
});

test("a kept fit stops at seven days even while it is held in memory", async () => {
    const DAY = 86_400_000;
    let now = NOW, saved: any = null, snapshots = settled(300);
    const model = createLearnedModel({ snapshots: async () => snapshots, read: async () => saved, write: async value => { saved = value; }, now: () => now });
    assert.equal((await model.current()).active, true);
    snapshots = [];
    for (const [before, active] of [[60_000, true], [1, true], [0, false]] as const) {
        now = new Date(NOW.getTime() + 7 * DAY - before);
        assert.equal((await model.current()).active, active, `${before} ms before seven days`);
    }
});

test("a fit dated in the future or with an unreadable date is never used", async () => {
    let saved: any = null;
    await createLearnedModel({ snapshots: async () => settled(300), read: async () => null, write: async value => { saved = value; }, now: () => NOW }).current();
    for (const fittedAt of [new Date(NOW.getTime() + 1).toISOString(), "2027-06-01T00:00:00.000Z", "yesterday", "", undefined]) {
        const read = async () => ({ ...saved, fittedAt });
        assert.equal((await createLearnedModel({ snapshots: async () => [], read, write: async () => {}, now: () => NOW }).current()).active, false, String(fittedAt));
        let written: any = null;
        assert.equal((await createLearnedModel({ snapshots: async () => settled(300), read, write: async value => { written = value; }, now: () => NOW }).current()).active, true, "it is refit instead");
        assert.equal(written.fittedAt, NOW.toISOString());
    }
});

test("a fit that passes seven days while it is being loaded is not returned, to anyone waiting for it", async () => {
    const DAY = 86_400_000;
    let saved: any = null;
    await createLearnedModel({ snapshots: async () => settled(300), read: async () => null, write: async value => { saved = value; }, now: () => NOW }).current();
    let now = new Date(NOW.getTime() + 7 * DAY - 1), loads = 0;
    const model = createLearnedModel({ snapshots: async () => { loads++; now = new Date(NOW.getTime() + 7 * DAY + 1); return []; }, read: async () => saved, write: async () => {}, now: () => now });
    const fits = await Promise.all([model.current(), model.current(), model.current()]);
    assert.deepEqual(fits.map(fit => fit.active), [false, false, false]);
    assert.equal(loads, 2, "one load that expired, one shared retry");
    assert.equal((await model.current()).active, false);
    // Loaded in time, it is used.
    now = new Date(NOW.getTime() + 7 * DAY - 2);
    assert.equal((await createLearnedModel({ snapshots: async () => [], read: async () => saved, write: async () => {}, now: () => now }).current()).active, true);
});
