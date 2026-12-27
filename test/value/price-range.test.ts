import assert from "node:assert/strict";
import { test } from "node:test";
import type { CheckedSale, SaleType } from "../../shared/market-value.ts";
import { copyWorth, filledErrors } from "../../shared/copy-worth.ts";
import { MARKET_LEVEL } from "../../shared/pokescout-price.ts";
import { priceRanges, type PriceSigns } from "../../shared/price-range.ts";
import { evidenceText, rangeText } from "../../client/src/components/value/pokescout-estimate.ts";

const DAY = "2026-12-20";
let id = 0;
const sale = (price: number, soldOn = "2026-12-18", saleType: SaleType = "fixed_price") => ({ id: ++id, price, saleType, soldOn, counted: true, trust: 1, sellerCountry: "US" }) as CheckedSale;
/** Sales around 100 whose middle one is 100. */
const around = (count: number, step: number) => Array.from({ length: count }, (_, index) => sale(100 * Math.exp(step * (index - (count - 1) / 2))));
const known = (changes: Partial<PriceSigns> = {}): PriceSigns => ({ condition: "NM", price: 100, modern: true, holo: true, used: around(9, .03), day: DAY, market: 100, ...changes });
const width = ({ low, high }: { low: number; high: number }) => Math.log(high / low);
const cents = (value: number) => Math.round(value * 100) / 100;

test("the ranges match the ones worked out when they were learned", () => {
    // No sales, an older non-holo Damaged copy, TCGplayer's price alone.
    const worn = priceRanges({ condition: "DMG", price: 20.6, modern: false, holo: false, used: [], day: DAY, market: 20 / MARKET_LEVEL.DMG });
    assert.deepEqual([worn.market.low, worn.market.high, worn.sale.low, worn.sale.high].map(cents), [15.82, 27.41, 15.82, 33.78]);
    assert.equal(worn.evidence, "limited");
    // Two auctions 12 days old, and TCGplayer far below them.
    const apart = priceRanges({ condition: "MP", price: 410, modern: false, holo: true, used: [sale(480, "2026-12-08", "auction"), sale(480, "2026-12-08", "auction")], day: DAY, market: 300 / MARKET_LEVEL.MP });
    assert.deepEqual([apart.market.low, apart.market.high, apart.sale.low, apart.sale.high].map(cents), [326.54, 524.45, 252.24, 524.45]);
    assert.equal(apart.evidence, "fair");
});

test("one sale can always land further off than the market, and both ranges hold the price", () => {
    for (const condition of ["NM", "LP", "MP", "HP", "DMG"] as const) for (const modern of [true, false]) for (const count of [0, 1, 4, 12, 60]) for (const market of [null, 20, 100, 900]) for (const price of [2, 100, 4000]) {
        const { market: middle, sale: single, errors } = priceRanges(known({ condition, modern, used: around(count, .05), market, price }));
        assert.ok(single.low <= middle.low && middle.low <= price && price <= middle.high && middle.high <= single.high && single.low > 0);
        assert.ok(errors.market > 0 && errors.market < errors.sale && Number.isFinite(single.high));
    }
});

test("weaker evidence widens the market range", () => {
    const base = width(priceRanges(known()).market);
    for (const weaker of [{ used: around(3, .03) }, { used: around(9, .15) }, { market: 220 }, { market: 45 }, { market: null }, { modern: false }, { used: around(9, .03).map(item => ({ ...item, soldOn: "2026-10-01" })) }])
        assert.ok(width(priceRanges(known(weaker)).market) > base, JSON.stringify(Object.keys(weaker)));
    assert.equal(priceRanges(known()).evidence, "strong");
    assert.equal(priceRanges(known({ modern: false, used: around(3, .3), market: null })).evidence, "limited");
});

const errors = { market: .1, sale: .2 };
const plan = { NM: { chance: .2, price: 150, errors }, LP: { chance: .65, price: 100, errors }, MP: { chance: .15, price: 70, errors } };

test("a copy that could be three conditions is worth each one's price by its chance", () => {
    const worth = copyWorth(plan, 90);
    assert.equal(cents(worth.expected), 105.5);
    // Only as Moderately Played would it cost more than it's worth, by $20.
    assert.equal(cents(worth.downside), 3);
    assert.ok(worth.middle > 95 && worth.middle < 106, "the usual sale is close to Lightly Played: " + worth.middle);
    assert.ok(worth.aboveCost > .65 && worth.aboveCost < .85, String(worth.aboveCost));
});

test("the chance of a good buy falls as the cost rises, from near certain to none", () => {
    const chances = [5, 60, 90, 100, 120, 160, 900].map(cost => copyWorth(plan, cost).aboveCost);
    assert.equal(chances[0], 1);
    assert.equal(chances.at(-1), 0);
    chances.reduce((before, after) => { assert.ok(after <= before); return after; });
    // At the same average price, a surer price makes a cost below it a surer buy.
    const sure = (market: number) => copyWorth({ LP: { chance: 1, price: 100, errors: { market, sale: .3 } } }, 85).aboveCost;
    assert.ok(sure(.05) > sure(.2));
});

test("a copy that could be several conditions has a wider likely value than one that is surely the middle one", () => {
    const open = copyWorth(plan, 90), sure = copyWorth({ LP: { ...plan.LP, chance: 1 } }, 90);
    assert.ok(width(open.market) > width(sure.market) && width(open.sale) > width(sure.sale));
    for (const { market, sale: single, middle } of [open, sure]) assert.ok(single.low < market.low && market.low < middle && middle < market.high && market.high < single.high);
    // Each end leaves out one sale in ten, and half of the sales are above the middle.
    for (const [price, share] of [[open.sale.low, .9], [open.middle, .5], [open.sale.high, .1], [0, 1], [9000, 0]] as const) assert.ok(Math.abs(open.sellsAbove(price) - share) < 1e-6, String(price));
    assert.ok(Math.abs(copyWorth(plan, open.market.low).aboveCost - .9) < 1e-6);
});

test("chances that don't add up to one are shared out, and a copy with nothing known is refused", () => {
    assert.equal(cents(copyWorth({ NM: { chance: 1, price: 150, errors }, LP: { chance: 1, price: 100, errors } }, 90).expected), 125);
    for (const [possible, cost] of [[{}, 90], [plan, 0], [{ NM: { chance: 0, price: 1, errors } }, 90], [{ NM: { chance: 1, price: NaN, errors } }, 90]] as const) assert.throws(() => copyWorth(possible, cost), RangeError);
});

test("a price worked out from another condition is less sure than the one it came from", () => {
    assert.deepEqual(filledErrors(errors, "LP", "LP", true), errors);
    for (const modern of [true, false]) for (const filled of ["NM", "MP", "HP", "DMG"] as const) {
        const { market, sale } = filledErrors(errors, "LP", filled, modern);
        assert.ok(market > errors.market && sale > errors.sale && market < sale);
    }
    assert.ok(filledErrors(errors, "NM", "HP", true).market > filledErrors(errors, "NM", "LP", true).market);
});

test("the page rounds a range outward and says what it rests on", () => {
    assert.equal(rangeText({ low: 112.86, high: 137.29 }), "$112–$138");
    assert.equal(rangeText({ low: 3.456, high: 12.001 }), "$3.45–$12.01");
    assert.equal(rangeText({ low: 980.2, high: 1502.4 }), "$980–$1,503");
    const day = () => "Dec 18", ranges = priceRanges(known()), price = { price: 100, basis: "buy-it-now", salesUsed: 18, lastSale: "2026-12-18", estimated: false, auction: null, market: 100, ranges } as const;
    assert.equal(evidenceText(price, "Near Mint", day), "Based on 18 comparable sales, newest Dec 18. Strong evidence.");
    assert.equal(evidenceText({ ...price, salesUsed: 1, ranges: { ...ranges, evidence: "limited" } }, "Near Mint", day, "TCGplayer's price"), "Based on 1 comparable sale, newest Dec 18, and TCGplayer's price. Limited evidence.");
    assert.equal(evidenceText({ ...price, basis: "market", salesUsed: 0, lastSale: null }, "Near Mint", day), "Based on TCGplayer's market price. No sales yet. Strong evidence.");
    assert.equal(evidenceText({ ...price, basis: "nearby", nearby: { price: 90, lastSale: "2026-12-18", from: [{ condition: "MP", sales: 15 }] } }, "Lightly Played", day), "Based on 15 Moderately Played sales, newest Dec 18. No recent Lightly Played sales. Strong evidence.");
});
