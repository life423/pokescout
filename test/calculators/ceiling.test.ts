import { test } from "node:test";
import assert from "node:assert/strict";
import { buyCeiling, ceilingFits, ceilingFromGuide, ebayPriceCap } from "../../shared/calculators/ceiling.ts";
import { FLIP_COSTS, FLIP_TARGETS } from "../../shared/calculators/costs.ts";
import { mostToPay, saleProceeds } from "../../shared/calculators/flip.ts";
import { roomFor } from "../../shared/calculators/costs.ts";
import { FLIP_DEFAULTS, profitableCards, profitableListings, wantsCondition, type FlipCard } from "../../shared/calculators/market.ts";

test("a buy ceiling is the most to pay after fees, tax, postage and resale room", () => {
    const resale = { cents: 20_000, source: "test", sales: 30, windowDays: 30 };
    const ceiling = buyCeiling(resale, "raw", FLIP_COSTS, FLIP_TARGETS);
    const room = roomFor("raw", resale.sales);
    const keep = saleProceeds(Math.floor(resale.cents * (1 - room)), "raw").keepCents;
    assert.equal(ceiling.maxBuyCents, mostToPay(keep, 0, 0, FLIP_COSTS, FLIP_TARGETS));
    assert.ok(ceiling.breakEvenCents! > ceiling.maxBuyCents!);
    assert.equal(ceiling.salesVelocityDays, 1);
    assert.equal(ebayPriceCap(ceiling.maxBuyCents!), Math.ceil(ceiling.maxBuyCents! * 1.15));
});

test("slow or unprofitable cards do not fit the ceiling", () => {
    const slow = buyCeiling({ cents: 20_000, source: "test", sales: 1, windowDays: 180 }, "raw");
    assert.equal(ceilingFits(slow), false);
    const cheap = ceilingFromGuide(4, "raw");
    assert.equal(cheap.maxBuyCents, null);
    assert.equal(ceilingFits(cheap), false);
    assert.equal(ceilingFits(ceilingFromGuide(100, "raw")), true);
});

test("only verified profitable copies stay in Flip results", () => {
    const card = (id: string, itemCents: number, extra: Partial<FlipCard> = {}): FlipCard => ({
        id, name: id, set: "Set", number: "1", imageUrl: null, condition: { kind: "raw", label: "Near Mint" },
        resale: { cents: 20_000, source: "test", sales: 30, windowDays: 30 },
        listings: [{ itemId: id, url: "https://www.ebay.com/itm/1", itemCents, shippingCents: 0, acceptsOffers: false }],
        ...extra,
    });
    const win = card("win", 8_000), lose = card("lose", 18_000);
    assert.deepEqual(profitableCards([win, lose]).map(entry => entry.id), ["win"]);
    assert.deepEqual(profitableCards([{ ...win, condition: { kind: "raw", label: "Lightly Played" } }], { ...FLIP_DEFAULTS, conditions: ["NM"] }), []);
    assert.deepEqual(profitableListings({ ...win, listings: [...win.listings, { itemId: "high", url: "https://www.ebay.com/itm/2", itemCents: 18_000, shippingCents: 0, acceptsOffers: false }] }).map(listing => listing.itemId), ["win"]);
});

test("condition picks keep only the chosen raw grades", () => {
    assert.equal(wantsCondition("all", "MP"), true);
    assert.equal(wantsCondition(["NM", "LP"], "NM"), true);
    assert.equal(wantsCondition(["NM", "LP"], "MP"), false);
    assert.equal(wantsCondition("graded", "slab"), true);
    assert.equal(wantsCondition("graded", "NM"), false);
});
