import { test } from "node:test";
import assert from "node:assert/strict";
import { cardFlips } from "../../shared/calculators/market.ts";
import { printingCeilings } from "../../server/flips/ceiling.ts";
import { findFlips, type FlipDependencies } from "../../server/flips/run.ts";
import type { FlipItem, FlipPrinting } from "../../server/flips/match.ts";
import type { SoldSale } from "../../shared/market-value.ts";

const NOW = new Date("2026-12-22T18:00:00.000Z");
const SEARCH = "0b0c7e8f-1d2e-4f3a-9b8c-7d6e5f4a3b2c";
let next = 0;
const item = (title: string, price = 30, extra: Partial<FlipItem> = {}): FlipItem => ({ itemId: `v1|${200000000000 + ++next}|0`, title,
    price: { value: String(price), currency: "USD" }, buyingOptions: ["FIXED_PRICE"], ...extra });
const printing = (guide: FlipPrinting["guide"] = { NM: 120, LP: 110, MP: 50 }): FlipPrinting => ({
    printing: { catalogId: "pkmnprices-7", cardId: 7, name: "Pikachu", number: "1/200", set: "Test Set", finish: "holo", edition: null, variant: "Holofoil", image: null }, guide });

const sale = (id: number, title: string, price: number, soldOn = "2026-12-20"): SoldSale => ({
    id, title, price, currency: "USD", soldOn, saleType: "fixed_price", grader: null, grade: null, qualifier: null, variant: "Holofoil", attribution: "exact", sellerCountry: "US", url: null, itemId: `v1|${id}|0`,
});

test("saved sales set the ceiling without a live price lookup", async () => {
    const sales = Array.from({ length: 12 }, (_, index) => sale(index + 1, "Pikachu 1/200 Test Set Holofoil NM", 120));
    const rows = await printingCeilings(printing(), { kind: "raw" }, undefined, async () => sales, "2026-12-22");
    assert.ok(rows.some(row => row.condition === "NM" && row.source === "saved" && row.maxBuyCents !== null));
    const quiet = await printingCeilings(printing(), { kind: "raw" }, undefined, async () => [sale(1, "Pikachu 1/200 Test Set Holofoil NM", 120)], "2026-12-22");
    assert.deepEqual(quiet, []);
});

test("catalog guide prices fill in when no sales are saved", async () => {
    const rows = await printingCeilings(printing(), { kind: "raw" }, undefined, async () => null, "2026-12-22");
    assert.ok(rows.every(row => row.source === "guide"));
    assert.ok(rows.find(row => row.condition === "NM")?.maxBuyCents);
});

function deps(overrides: Partial<FlipDependencies> = {}): FlipDependencies {
    return {
        catalog: async () => ({ label: "Test Set", target: { kind: "raw" }, cards: [{ cardId: 7, printings: [printing()] }] }),
        browse: async () => ({ itemSummaries: [item("Pikachu 1/200 Test Set NM", 52), item("Pikachu 1/200 Test Set LP", 48), item("Pikachu 1/200 Test Set NM", 110)] }),
        quoteShipping: () => 0,
        prices: async () => ({ prices: { NM: { cents: 12_000, source: "pokescout", sales: 40, windowDays: 30 }, LP: { cents: 12_000, source: "pokescout", sales: 40, windowDays: 30 } }, image: null }),
        seller: async () => "NM",
        photos: async () => ({ condition: "NM", itemCents: 5200, shippingCents: 0 }),
        now: () => NOW, creditCap: 1_000, peek: async () => null, ...overrides,
    };
}

test("Flip keeps only copies under the buy ceiling that still profit after a photo check", async () => {
    const market = await findFlips("test set", SEARCH, undefined, deps());
    assert.ok(market.cards.length >= 1);
    assert.ok(market.cards.every(card => card.listings.every(listing => listing.itemCents < 10_000)));
    assert.equal(cardFlips(market.cards[0]!).best?.verdict, "buy");
    assert.ok(!market.cards.some(card => card.listings.some(listing => listing.itemCents === 11_000)));
});

test("condition filters drop copies the user did not ask to flip", async () => {
    const market = await findFlips("test set", SEARCH, undefined, deps({
        settings: { costs: (await import("../../shared/calculators/market.ts")).FLIP_DEFAULTS.costs, targets: (await import("../../shared/calculators/market.ts")).FLIP_DEFAULTS.targets, conditions: ["LP"] },
        photos: async () => ({ condition: "LP", itemCents: 4800, shippingCents: 0 }),
    }));
    assert.deepEqual(market.cards.map(card => card.condition), [{ kind: "raw", label: "Lightly Played" }]);
});

test("a photo downgrade is re-priced and dropped when the worse condition no longer pays", async () => {
    const market = await findFlips("test set", SEARCH, undefined, deps({
        browse: async () => ({ itemSummaries: [item("Pikachu 1/200 Test Set NM", 52)] }),
        photos: async () => ({ condition: "MP", itemCents: 5200, shippingCents: 0 }),
        prices: async () => ({ prices: { NM: { cents: 12_000, source: "pokescout", sales: 40, windowDays: 30 }, MP: { cents: 3_500, source: "pokescout", sales: 40, windowDays: 30 } }, image: null }),
    }));
    assert.deepEqual(market.cards, []);
});
