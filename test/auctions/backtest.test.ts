import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanSeries } from "../../server/auctions/past-auctions.ts";
import { buildRows, regressionReport, score } from "../../scripts/auction-backtest.ts";
import type { SoldSale } from "../../shared/market-value.ts";

// Synthetic sales only: the backtest's real input stays in the local data directory.

const sale = (id: number, day: number, price: number, saleType: SoldSale["saleType"], extra: Partial<SoldSale> = {}): SoldSale => ({
    id, title: `Test Card 4/82 PSA 9 ${id}`, price, currency: "USD", soldOn: new Date(Date.UTC(2026, 8, 1) + day * 86_400_000).toISOString().slice(0, 10),
    saleType, grader: "PSA", grade: "9", qualifier: null, variant: null, attribution: "exact", sellerCountry: "US", url: null, itemId: String(1000 + id), ...extra,
});
// A steady $100 card whose auctions end at $91: the plain method should miss by nothing.
const steady = Array.from({ length: 80 }, (_, i) => sale(i, i, i % 2 ? 91 : 100, i % 2 ? "auction" : "fixed_price"));

test("lots, proxies, foreign copies and repeats never price a series", () => {
    const kept = cleanSeries("PSA-9", [...steady.slice(0, 3), sale(90, 1, 5, "auction", { title: "lot of 3 Test Card" }),
        sale(91, 1, 5, "auction", { title: "Test Card proxy" }), sale(92, 1, 5, "auction", { currency: "GBP" }), { ...steady[0]!, id: 93 }]);
    assert.deepEqual(kept.map(row => row.id), [0, 1, 2]);
});

test("each auction is replayed as a lookup the day it ended, from earlier sales only", () => {
    const rows = buildRows({ "1:PSA-9": steady });
    assert.ok(rows.length > 30);
    assert.ok(rows.every(row => row.graded && row.series === "1:PSA-9"));
    // The first auction has a single earlier sale: its value is that sale.
    assert.equal(rows[0]!.value, 100);
    const plain = score(rows.filter(row => row.salesUsed >= 10), row => 0.91 * row.value, row => [0.9 * row.value, row.value]);
    assert.ok(plain.medianMiss! < 0.06, `median miss ${plain.medianMiss}`);
    assert.equal(plain.inRange, 1);
});

test("the regression report fits on the earlier auctions and scores the later ones", () => {
    const rows = buildRows({ "1:PSA-9": steady });
    const report = regressionReport(rows, rows[Math.floor(rows.length * 0.6)]!.endsOn);
    assert.equal(report.train + report.test, rows.filter(row => row.features).length);
    assert.equal(report.plain.raw!.answered, 0);
    assert.ok(report.quantile.slab!.medianMiss! < 0.1);
});
