import assert from "node:assert/strict";
import { test } from "node:test";
import type { CheckedSale, SaleType, ValueTarget } from "../../shared/market-value.ts";
import { nearbyDays, nearbyPrice, pokescoutPrice, pokescoutPriceInOrder } from "../../shared/pokescout-price.ts";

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
    assert.deepEqual(prices({ NM: many(1, 20), LP: many(12, 60), DMG: many(1, 90) }).map(price => price?.price), [60, 60, 47.99, 47.99, 47.99]);
    assert.deepEqual(prices({ LP: many(3, 60), HP: many(3, 30) }).map(price => price?.alone), [undefined, undefined, undefined, undefined, undefined]);
});

const nm: ValueTarget = { kind: "raw", condition: "NM" };
const beside = (sales: Partial<Record<string, CheckedSale[]>>, condition: "NM" | "LP" | "MP" = "NM") => nearbyPrice(condition, code => sales[code] ?? [], DAY);

test("the two nearest conditions with enough recent sales say what a condition should sell for", () => {
    const nearby = beside({ LP: many(5, 68), MP: many(3, 52), HP: many(9, 1000) })!;
    assert.ok(Math.abs(nearby.price - 100) < .01);
    assert.deepEqual(nearby.from, [{ condition: "LP", sales: 5 }, { condition: "MP", sales: 3 }]);
    // Too few sales, or none in 60 days, and a condition is passed over.
    assert.deepEqual(beside({ LP: many(2, 68), MP: Array.from({ length: 6 }, () => sale(52, "fixed_price", "2026-10-01")), HP: many(3, 38) })!.from, [{ condition: "HP", sales: 3 }]);
    assert.equal(beside({ LP: many(2, 68) }), null);
    // With nothing recent beside it, older sales speak (Dragonite 9/165 Expedition), but never over a market price.
    const old = (count: number, price: number) => Array.from({ length: count }, () => sale(price, "fixed_price", "2026-09-06"));
    const dragonite = beside({ LP: old(5, 680), MP: old(8, 520) })!;
    assert.deepEqual([Math.round(dragonite.price), dragonite.lastSale], [1000, "2026-09-06"]);
    assert.equal(pokescoutPrice(nm, [], DAY, null, dragonite)!.basis, "nearby");
    assert.equal(pokescoutPrice(nm, [], DAY, 3000, dragonite)!.basis, "market");
    // A condition never speaks for itself, and the more worn of two neighbors comes first.
    assert.deepEqual(beside({ LP: many(9, 500), MP: many(3, 52), NM: many(3, 100), HP: many(3, 38) }, "LP")!.from.map(item => item.condition), ["MP", "NM"]);
});

test("nearby conditions price one with no sales and no market price, and stand in for a market price far off", () => {
    const nearby = { price: 900, lastSale: "2026-12-19", from: [{ condition: "LP" as const, sales: 4 }] };
    assert.deepEqual(pokescoutPrice(nm, [], DAY, null, nearby), { price: 900, basis: "nearby", salesUsed: 0, lastSale: null, estimated: true, auction: null, market: null, nearby });
    const wrong = pokescoutPrice(nm, [], DAY, 3700, nearby)!, fair = pokescoutPrice(nm, [], DAY, 1000, nearby)!;
    assert.deepEqual([wrong.price, wrong.basis, wrong.market], [900, "nearby", null]);
    assert.deepEqual([fair.price, fair.basis, fair.market, fair.nearby], [980, "market", 1000, undefined]);
    // With sales of its own it counts as one more, as the market price does.
    assert.equal(pokescoutPrice(nm, [sale(400)], DAY, null, nearby)!.price, 600);
    assert.equal(pokescoutPrice(psa, [], DAY, null, nearby), null);
});

test("a slab's Buy It Now sales stop setting its price alone once they are old", () => {
    const at = (count: number, price: number, type: SaleType, soldOn: string) => Array.from({ length: count }, () => sale(price, type, soldOn));
    // Rayquaza ex 97/97 PSA 8: the price fell, and only the auctions are recent enough to show it.
    const old = at(6, 2400, "fixed_price", "2026-10-01"), auctions = at(8, 1450, "auction", "2026-12-15");
    assert.deepEqual([pokescoutPrice(psa, [...old, ...auctions, ...at(2, 1500, "fixed_price", "2026-12-18")], DAY, null)!.basis, pokescoutPrice(psa, [...old, ...auctions], DAY, null)!.price], ["all-sales", 1450]);
    assert.equal(pokescoutPrice(psa, [...old, ...auctions, ...at(3, 1500, "fixed_price", "2026-12-18")], DAY, null)!.basis, "buy-it-now");
    // Raw auctions close far lower, so there the older Buy It Now sales still lead.
    assert.equal(pokescoutPrice(lp, [...old, ...auctions], DAY, null)!.price, 2400);
});

test("five sales overrule a market price three times off, either way", () => {
    // Charizard 6/165 Expedition: Lightly Played listed at $105, sold at $900.
    const wrong = pokescoutPrice(lp, many(5, 900), DAY, 105)!;
    assert.deepEqual([wrong.price, wrong.market], [900, null]);
    assert.equal(pokescoutPrice(lp, many(5, 100), DAY, 400)!.price, 100);
    assert.equal(pokescoutPrice(lp, many(4, 900), DAY, 105)!.market, 105);
    assert.equal(pokescoutPrice(lp, many(5, 900), DAY, 400)!.market, 400);
});

test("modern cards lose less to wear when a nearby condition sets the price", () => {
    const sales = (code: string) => code === "NM" ? many(10, 700) : [];
    assert.deepEqual([false, true].map(modern => Math.round(nearbyPrice("DMG", sales, DAY, modern)!.price)), [203, 406]);
    assert.equal(pokescoutPriceInOrder("DMG", sales, DAY, () => null, true)!.price, 406);
});

const each = (count: number, price: number, type: SaleType, soldOn: string) => Array.from({ length: count }, () => sale(price, type, soldOn));

test("cheap auctions can't push Buy It Now sales out of the price", () => {
    // Together the $280 copies look far too dear and the auctions fill the 30 days; by themselves they are the going rate.
    const auctions = Array.from({ length: 45 }, (_, index) => sale(95 + index % 10, "auction", "2026-12-15"));
    const price = pokescoutPrice(nm, [...each(3, 280, "fixed_price", "2026-12-10"), ...each(3, 280, "fixed_price", "2026-11-01"), ...auctions], DAY, null)!;
    assert.deepEqual([price.price, price.basis, price.salesUsed, price.auction!.sales], [280, "buy-it-now", 6, 45]);
});

test("a refused market price isn't replaced by nearby conditions: enough copies sold to know", () => {
    const nearby = { price: 68, lastSale: "2026-07-20", from: [{ condition: "NM" as const, sales: 3 }] };
    const price = pokescoutPrice(lp, many(6, 900), DAY, 105, nearby)!;
    assert.deepEqual([price.price, price.market, price.nearby], [900, null, undefined]);
});

test("cheap auctions alone don't get a market price refused, and a wrong one still is", () => {
    const auctions = many(10, 30, "auction");
    assert.equal(pokescoutPrice(nm, [...many(3, 110), ...auctions], DAY, 120)!.market, 120, "the Buy It Now sales agree with it");
    assert.equal(pokescoutPrice(nm, [...many(3, 110), ...auctions], DAY, 500)!.market, null, "they don't");
    assert.equal(pokescoutPrice(nm, [...many(1, 110), ...auctions], DAY, 120)!.market, null, "one sale is no proof");
    assert.equal(pokescoutPrice(nm, auctions, DAY, 120)!.market, null, "nor are auctions");
    assert.equal(pokescoutPrice(nm, [...many(5, 30), ...auctions], DAY, 120)!.market, null, "with enough Buy It Now sales they decide alone");
});

test("conditions out of order: the one resting on more sales stands, not the one with more on file", () => {
    const by: Record<string, CheckedSale[]> = { NM: many(10, 100), LP: [...many(5, 130), ...many(15, 60, "auction")] };
    const priced = (condition: "NM" | "LP") => pokescoutPriceInOrder(condition, code => by[code] ?? [], DAY, code => code === "NM" ? 100 : code === "LP" ? 140 : null)!.price;
    assert.deepEqual([priced("NM"), priced("LP")], [99.82, 99.82]);
});

test("a nearby condition is priced the way its own price is", () => {
    const sales = [...each(4, 100, "fixed_price", "2026-12-10"), ...each(3, 100, "fixed_price", "2026-10-05"), ...each(10, 50, "auction", "2026-12-10")];
    const own = pokescoutPrice(lp, sales, DAY, null)!;
    assert.equal(own.price, 100);
    const near = nearbyPrice("MP", code => code === "LP" ? sales : [], DAY)!;
    assert.equal(Math.round(near.price * 100) / 100, Math.round(own.price * .52 / .68 * 100) / 100);
    // The chart's earlier days follow the same sales, from the first one on.
    const days = nearbyDays("MP", code => code === "LP" ? sales : [], near, DAY);
    assert.deepEqual([days[0]!.date, days.at(-1)!.date], ["2026-10-05", "2026-12-19"]);
    assert.equal(days.at(-1)!.price, near.price);
});
