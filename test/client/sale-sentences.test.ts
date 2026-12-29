import assert from "node:assert/strict";
import test from "node:test";
import { axisMoney, dotSentence, paceSentence, saleSample, typeSentence } from "../../client/src/components/value/sale-sentences.ts";
import { centralDay } from "../../client/src/central-day.ts";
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
    assert.equal(typeSentence([...sales("auction", 40, 4), ...sales("fixed_price", 50, 9), ...sales(null, 50, 9)], TODAY), "");
});

test("the dots are named by how the sales were made, and a kind with none in the range says so", () => {
    assert.equal(dotSentence({ auction: 4, fixed: null }, "90 days"), "Each dot is one auction sale.");
    assert.equal(dotSentence({ auction: 1, fixed: 3 }, "90 days"), "Each dot is one auction or Buy It Now sale.");
    assert.equal(dotSentence({ auction: 0, fixed: null }, "30 days"), "No auction sales in the last 30 days.");
    assert.equal(dotSentence({ auction: 2, fixed: 0 }, "year"), "Each dot is one auction sale. No Buy It Now sales in the last year.");
    assert.equal(dotSentence({ auction: 0, fixed: 0 }, "90 days"), "No auction or Buy It Now sales in the last 90 days.");
});

test("the chart's scale never rounds a step away", () => {
    assert.deepEqual([1500, 1750, 2000, 2250, 12_500].map(axisMoney), ["$1.5k", "$1.75k", "$2k", "$2.25k", "$12.5k"]);
    assert.deepEqual([0, 0.25, 7.5, 12.5, 250].map(axisMoney), ["$0", "$0.25", "$7.50", "$12.50", "$250"]);
});

test("how often a card sells reads as plain words at every pace", () => {
    assert.equal(pace(on(["2026-12-22", 26])), "Sells about twice a week. Last sold yesterday.");
    assert.equal(pace(on(["2026-12-23", 900])), "Sells about 10 times a day. Last sold today.");
    assert.equal(pace(on(["2026-12-10", 6])), "Sells about twice a month. Last sold 2026-12-10.");
    assert.equal(pace(on(["2026-12-10", 1])), "Sold once in 90 days. Last sold 2026-12-10.");
    assert.equal(pace(on(["2026-08-01", 9], ["2026-12-24", 9])), "", "sales outside the stretch say nothing");
});

test("a new card's pace is counted from its first sale", () => {
    const kyogre: [string, number][] = [["2026-12-08", 1], ["2026-12-12", 1], ["2026-12-14", 1], ["2026-12-18", 4], ["2026-12-19", 1], ["2026-12-20", 2], ["2026-12-22", 4]];
    assert.equal(pace(on(...kyogre), "2026-06-26"), "Sells about 7 times a week. Last sold yesterday.");
    assert.equal(pace(on(["2026-12-20", 4], ["2026-12-21", 3], ["2026-12-22", 3])), "Sells about 3 times a month. Last sold yesterday.", "a few busy days don't make a pace");
    assert.equal(pace(on(["2026-10-01", 1], ["2026-10-20", 1], ["2026-11-10", 1], ["2026-12-01", 1], ["2026-12-20", 1])), "Sells about twice a month. Last sold 2026-12-20.", "sales across the stretch use all of it");
});

test("an eBay price whose newest sale is over a month old gives that sale's date", () => {
    const sample = (complete: boolean, ...days: string[]) => saleSample({ checkedAt: `${TODAY}T15:00:00Z`, salesCoverage: { complete },
        estimate: { salesUsed: days.length, windowDays: 180 }, sales: days.map(soldOn => ({ soldOn, counted: true })) } as Parameters<typeof saleSample>[0]);
    assert.equal(sample(true, "2026-09-04", "2026-08-01", "2026-07-10"), "3 sales · newest Sep 4");
    assert.equal(sample(true, "2025-12-30"), "1 sale · newest Dec 30, 2025");
    assert.equal(sample(true, "2026-11-22", "2026-08-01"), "2 sales · newest Nov 22");
    assert.equal(sample(true, "2026-11-23", "2026-08-01"), "2 sales · last 180 days", "a month old still counts as recent");
    assert.match(sample(false, "2026-09-04", "2026-08-01"), /^2 sales · Aug 1\s*–\s*Sep 4$/);
});

test("partial eBay coverage shows the used count and only observed dates", () => {
    const sample = (...days: string[]) => saleSample({
        checkedAt: "2026-12-28T18:00:00Z", salesCoverage: { complete: false, sampled: 120 },
        estimate: { salesUsed: 45, windowDays: 180 },
        sales: [...days.map(soldOn => ({ soldOn, counted: true })), { soldOn: "2026-06-01", counted: false }],
    } as Parameters<typeof saleSample>[0]);
    assert.equal(sample(), "45 sales");
    assert.match(sample("2026-12-28", "2026-11-29"), /^45 sales · Nov 29\s*–\s*Dec 28$/);
});

test("the day is Chicago's, so an evening lookup doesn't call yesterday's sale two days old", () => {
    assert.equal(centralDay("2026-12-24T00:03:00Z"), "2026-12-23");
    assert.equal(centralDay("2026-12-24T05:59:59Z"), "2026-12-23");
    assert.equal(centralDay("2026-12-24T06:00:00Z"), "2026-12-24");
    // In summer Chicago is five hours behind.
    assert.equal(centralDay("2026-07-02T04:59:59Z"), "2026-07-01");
});
