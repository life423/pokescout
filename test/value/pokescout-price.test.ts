import assert from "node:assert/strict";
import { test } from "node:test";
import type { CheckedSale, SaleType, ValueTarget } from "../../shared/market-value.ts";
import { pokescoutPrice, pokescoutPriceInOrder } from "../../shared/pokescout-price.ts";

const DAY = "2026-12-20";
const lp: ValueTarget = { kind: "raw", condition: "LP" }, psa: ValueTarget = { kind: "graded", grader: "PSA", grade: "9", qualifier: null };
let id = 0;
const sale = (price: number, saleType: SaleType | null = "fixed_price", soldOn = "2026-12-19") => ({ id: ++id, price, saleType, soldOn, counted: true, trust: 1, sellerCountry: "US" }) as CheckedSale;
const many = (count: number, price: number, type?: SaleType) => Array.from({ length: count }, () => sale(price, type));

test("with five Buy It Now sales they alone set the price, and auctions get their own", () => {
    const price = pokescoutPrice(lp, [...many(4, 100), sale(100, "best_offer_accepted"), ...many(9, 70, "auction")], DAY, null)!;
    assert.deepEqual(price, { price: 100, basis: "buy-it-now", salesUsed: 5, lastSale: "2026-12-19", estimated: true, auction: { price: 70, sales: 9 }, market: null });
});

test("with fewer, every sale counts and the price says it is estimated, however many auctions there are", () => {
    const price = pokescoutPrice(lp, [...many(4, 100), ...many(20, 70, "auction")], DAY, null)!;
    assert.equal(price.basis, "all-sales");
    assert.equal(price.salesUsed, 24);
    assert.equal(price.price, 70);
    assert.equal(price.estimated, true);
    // Two Buy It Now sales and nothing else are still a Buy It Now price. A sale of unknown kind isn't.
    assert.equal(pokescoutPrice(lp, many(2, 100), DAY, null)!.basis, "buy-it-now");
    assert.equal(pokescoutPrice(lp, [sale(100), sale(100, null)], DAY, null)!.basis, "all-sales");
    assert.equal(pokescoutPrice(lp, many(4, 70, "auction"), DAY, null)!.auction, null);
});

test("the market price counts as one more sale at the condition's own level", () => {
    const blended = (count: number) => pokescoutPrice(lp, many(count, 100), DAY, 200)!.price;
    assert.equal(blended(1), Math.round(Math.sqrt(100 * 200 * .91) * 100) / 100);
    assert.ok(blended(1) > blended(2) && blended(2) > blended(40) && blended(40) > 100 && blended(40) < 102);
    // Nothing sold: the market price alone, marked estimated. Nothing at all: no price.
    assert.deepEqual(pokescoutPrice(lp, [], DAY, 200), { price: 182, basis: "market", salesUsed: 0, lastSale: null, estimated: true, auction: null, market: 200 });
    for (const none of [null, 0, NaN, -5]) assert.equal(pokescoutPrice(lp, [], DAY, none), null);
});

test("Estimated follows the agreed counts: under ten ungraded sales or five of a slab, or nothing in 30 days", () => {
    const estimated = (target: ValueTarget, count: number, soldOn?: string) => pokescoutPrice(target, Array.from({ length: count }, () => sale(100, "fixed_price", soldOn)), DAY, null)!.estimated;
    assert.deepEqual([estimated(lp, 9), estimated(lp, 10), estimated(psa, 4), estimated(psa, 5)], [true, false, true, false]);
    assert.deepEqual([estimated(lp, 12, "2026-11-20"), estimated(lp, 12, "2026-11-19")], [false, true]);
});

test("a slab ignores the raw market price, any condition has no price, and later sales don't change an earlier day", () => {
    assert.equal(pokescoutPrice(psa, many(1, 100), DAY, 900)!.price, 100);
    assert.equal(pokescoutPrice(psa, [], DAY, 900), null);
    assert.equal(pokescoutPrice({ kind: "raw", condition: "any" }, many(10, 100), DAY, 100), null);
    assert.equal(pokescoutPrice(lp, [sale(100, "fixed_price", "2026-12-01"), sale(900, "fixed_price", "2026-12-18")], "2026-12-10", null)!.price, 100);
});

test("a worn copy never costs more than a better one: the condition with more sales stands, and the better one when they tie", () => {
    const prices = (sales: Partial<Record<string, CheckedSale[]>>, market: Partial<Record<string, number>> = {}) => (["NM", "LP", "MP", "HP", "DMG"] as const)
        .map(condition => pokescoutPriceInOrder(condition, code => sales[code] ?? [], DAY, code => market[code] ?? null));
    // Umbreon VMAX 215/203: TCGplayer lists Heavily Played above two better conditions, and none has sold.
    const umbreon = prices({}, { NM: 1930, LP: 1486.5, MP: 1168.5, HP: 1400, DMG: 956.9 });
    assert.deepEqual(umbreon.map(price => price!.price), [1891.4, 1352.72, 1203.56, 1203.56, 985.61]);
    assert.deepEqual(umbreon.map(price => price!.alone), [undefined, undefined, undefined, 1442, undefined]);
    // One odd cheap Near Mint sale doesn't pull down a well-sold Lightly Played, nor one dear Damaged sale the rest up.
    assert.deepEqual(prices({ NM: many(1, 20), LP: many(12, 60), DMG: many(1, 90) }).map(price => price?.price), [60, 60, undefined, undefined, 60]);
    assert.deepEqual(prices({ LP: many(3, 60), HP: many(3, 30) }).map(price => price?.alone), [undefined, undefined, undefined, undefined, undefined]);
});
