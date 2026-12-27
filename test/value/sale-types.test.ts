import assert from "node:assert/strict";
import { test } from "node:test";
import type { CheckedSale, SaleType } from "../../shared/market-value.ts";
import { marketValue, netProceeds } from "../../shared/price-basis.ts";
import { saleEstimates } from "../../shared/price-estimates.ts";
import { kindPrice, offerShare, type KindRules } from "../../shared/sale-type-prices.ts";
import { fitAuctionAverage, fitKinds, fitOffers, gain, PLAIN_RULES, scoreKind, type PastSale } from "../../server/value/sale-type-fit.ts";

const DAY = "2026-12-20";
const ago = (days: number) => new Date(Date.parse(DAY) - days * 86_400_000).toISOString().slice(0, 10);
let id = 0;
const sale = (saleType: SaleType | null, price: number, back = 5) => ({ id: ++id, price, saleType, soldOn: ago(back), counted: true, reason: null, condition: "NM", sellerCountry: "US" }) as CheckedSale;
const rule = (usual: number, half: number | null) => ({ usual: { older: usual, modern: usual }, half });
const RULES: KindRules = { fixed_price: rule(0, null), best_offer_accepted: rule(Math.log(0.9), 5), auction: rule(Math.log(0.8), 5) };

test("a card with no sales of a kind gets the usual distance, and its own sales pull harder the more there are", () => {
    const at = (count: number) => kindPrice("auction", 100, "older", Array.from({ length: count }, () => sale("auction", 60)), DAY, RULES).price;
    assert.ok(Math.abs(at(0) - 80) < 1e-9);
    assert.ok(at(1) < at(0) && at(5) < at(1) && at(50) < at(5) && at(50) > 60);
    assert.ok(Math.abs(at(5) - Math.sqrt(80 * 60)) < 1e-9, "at the learned number the two count the same");
});

test("another kind's sales, and sales after the day, say nothing", () => {
    const { price, sales } = kindPrice("auction", 100, "older", [sale("fixed_price", 10), sale("best_offer_accepted", 10), sale(null, 10), sale("auction", 10, -1)], DAY, RULES);
    assert.equal(sales, 0);
    assert.ok(Math.abs(price - 80) < 1e-9);
});

test("the chance of an offer starts at the usual one and never reads an auction", () => {
    const rate = { usual: { older: 0.25, modern: 0.2 }, half: 4 };
    assert.equal(offerShare([], DAY, "older", rate), 0.25);
    assert.equal(offerShare([sale("auction", 5), sale("auction", 5)], DAY, "modern", rate), 0.2);
    assert.equal(offerShare([sale("best_offer_accepted", 5), sale("fixed_price", 5), sale("fixed_price", 5), sale("fixed_price", 5, -2)], DAY, "older", rate), 2 / 7);
});

const past = (card: string, kind: SaleType, actual: number, before: CheckedSale[] = []): PastSale => ({ card, era: "older", kind, day: DAY, actual, market: 100, before });

test("learning finds each kind's distance, one busy card counting no more than a quiet one", () => {
    const rows = [...Array.from({ length: 50 }, () => past("busy", "auction", 50)), past("a", "auction", 80), past("b", "auction", 80), past("a", "best_offer_accepted", 92)];
    const rules = fitKinds(rows);
    assert.ok(Math.abs(Math.exp(rules.auction.usual.older) - 0.8) < 1e-9);
    assert.ok(Math.abs(Math.exp(rules.best_offer_accepted.usual.older) - 0.92) < 1e-9);
    assert.equal(rules.fixed_price.usual.older, 0);
    assert.deepEqual(fitOffers(rows).usual, { older: 1, modern: 0 });
});

test("a score counts coverage, lean and the share priced far too high", () => {
    const rows = [past("a", "auction", 50), past("b", "auction", 100), past("c", "auction", 100)];
    const score = scoreKind(rows, "auction", PLAIN_RULES)!;
    assert.deepEqual([score.sales, score.cards, score.typical, score.lean], [3, 3, 0, 0]);
    assert.ok(Math.abs(score.over25 - 1 / 3) < 1e-9);
    assert.equal(scoreKind(rows, "fixed_price", PLAIN_RULES), null);
    const better = gain(rows, "auction", PLAIN_RULES, PLAIN_RULES);
    assert.deepEqual(better, { gain: 0, low: 0, high: 0 });
});

const LEARNED = { through: "2026-12-10", rules: RULES, offers: { usual: { older: 0.25, modern: 0.2 }, half: 4 }, auctionAverage: 0.95 };

test("the shown price is never moved, and every estimate says what kind of amount it is", () => {
    const all = saleEstimates({ kind: "raw", market: 100, era: "older", sales: [], day: DAY, learned: LEARNED })!;
    assert.deepEqual(all.standard, { basis: "market-value", cents: 10_000 });
    assert.equal(all.standardDelivered.cents, 10_000 + all.standardDelivered.usualShippingCents);
    assert.equal(all.negotiated.cents, 9_000);
    assert.equal(saleEstimates({ kind: "raw", market: 0, era: "older", sales: [], day: DAY, learned: LEARNED }), null);
});

test("an auction keeps the auction page's share, and a quick sale counts no shipping the buyer may pay", () => {
    const all = saleEstimates({ kind: "raw", market: 100, era: "older", sales: [sale("auction", 20)], day: DAY, learned: LEARNED })!;
    assert.equal(all.auction.cents, 9_100);
    assert.deepEqual(all.quickSale, netProceeds(marketValue(9_500), "raw"), "a quick sale is the average auction, not the usual one");
});

test("a slab gets no estimate, because everything here was learned from ungraded cards", () => {
    assert.equal(saleEstimates({ kind: "graded", market: 1000, era: "older", sales: [], day: DAY, learned: LEARNED }), null);
});

test("a past day can't use rules or sales that came later, or on the same day", () => {
    assert.throws(() => saleEstimates({ kind: "raw", market: 100, era: "older", sales: [], day: "2026-12-01" }), RangeError);
    assert.throws(() => saleEstimates({ kind: "raw", market: 100, era: "older", sales: [], day: LEARNED.through, learned: LEARNED }), RangeError);
    const before = [sale("best_offer_accepted", 70)], after = [...before, sale("best_offer_accepted", 5, 0), sale("best_offer_accepted", 5, -3)];
    const at = (sales: CheckedSale[]) => saleEstimates({ kind: "raw", market: 100, era: "older", sales, day: DAY, learned: LEARNED });
    assert.deepEqual(at(after), at(before));
});

test("the average auction counts every card once and keeps its rare high closes", () => {
    const rows = [...Array.from({ length: 9 }, () => past("busy", "auction", 80)), past("a", "auction", 80), past("b", "auction", 200), past("a", "fixed_price", 500)];
    assert.ok(Math.abs(fitAuctionAverage(rows) - 1.2) < 1e-9);
    assert.throws(() => fitAuctionAverage([past("a", "fixed_price", 100)]));
});
