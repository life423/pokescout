import assert from "node:assert/strict";
import test from "node:test";
import { paceSentence, typeSentence } from "../../client/src/components/sale-sentences.ts";
import type { CheckedSale, SaleType } from "../../shared/market-value.ts";

const TODAY = "2026-12-23";
const sales = (type: SaleType | null, price: number, count: number) => Array.from({ length: count }, () =>
    ({ saleType: type, price, soldOn: "2026-12-20", sellerCountry: "US", conditionFrom: "title" }) as CheckedSale);
const on = (...days: [string, number][]) => days.map(([date, sales]) => ({ date, sales }));
const pace = (days: { date: string; sales: number }[], since = "2026-09-24") => paceSentence(days, since, TODAY, date => date);

test("auctions and Buy It Now are compared only with five of each; an accepted offer is Buy It Now and an unknown kind is neither", () => {
    assert.equal(typeSentence([...sales("auction", 40, 5), ...sales("fixed_price", 50, 3), ...sales("best_offer_accepted", 50, 2)], TODAY), "Auctions sell for about $10 less than Buy It Now.");
    assert.equal(typeSentence([...sales("auction", 60, 5), ...sales("fixed_price", 55.5, 5)], TODAY), "Auctions sell for about $4.50 more than Buy It Now.");
    assert.equal(typeSentence([...sales("auction", 50, 5), ...sales("fixed_price", 51, 5)], TODAY), "Auctions and Buy It Now sell for about the same.");
    assert.equal(typeSentence([...sales("auction", 40, 1), ...sales("fixed_price", 50, 9), ...sales(null, 50, 9)], TODAY), "Only 1 auction sale so far. A line needs 5.");
    assert.equal(typeSentence([...sales("auction", 40, 2), ...sales("fixed_price", 50, 4)], TODAY), "Only 2 auction sales and 4 Buy It Now sales so far. A line needs 5.");
    assert.equal(typeSentence(sales("fixed_price", 50, 4), TODAY), "No auction sales and only 4 Buy It Now sales so far. A line needs 5.");
});

test("how often a card sells reads as plain words at every pace", () => {
    assert.equal(pace(on(["2026-12-22", 26])), "Sells about twice a week. Last sold yesterday.");
    assert.equal(pace(on(["2026-12-23", 900])), "Sells about 10 times a day. Last sold today.");
    assert.equal(pace(on(["2026-12-10", 6])), "Sells about twice a month. Last sold 2026-12-10.");
    assert.equal(pace(on(["2026-12-10", 1])), "Sold once in 90 days. Last sold 2026-12-10.");
    assert.equal(pace(on(["2026-08-01", 9], ["2026-12-24", 9])), "", "sales outside the stretch say nothing");
});
