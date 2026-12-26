import assert from "node:assert/strict";
import { test } from "node:test";
import type { CheckedSale } from "../../shared/market-value.ts";
import { pickSales, priceLine, priceOn, salesToPrice } from "../../shared/sale-price.ts";
import { estimateValue } from "../../server/value/estimate.ts";

const TODAY = "2026-12-20";
const ago = (days: number) => new Date(Date.parse(TODAY) - days * 86_400_000).toISOString().slice(0, 10);
const days = (count: number) => Array.from({ length: count + 1 }, (_, index) => ago(count - index));
let id = 0;
const sale = (price: number, back: number) => ({ id: ++id, price, saleType: "fixed_price", soldOn: ago(back), counted: true, reason: null, condition: "NM", sellerCountry: "US" }) as CheckedSale;

test("a busy card's line reaches back past the 30 days today's price needs, and ends on that price", () => {
    // Two a day for 120 days, falling from $220 to $100.
    const sales = Array.from({ length: 240 }, (_, index) => sale(100 + Math.floor(index / 2), Math.floor(index / 2)));
    const estimate = estimateValue(sales, { kind: "raw", condition: "NM" }, TODAY);
    assert.equal(estimate.windowDays, 30);
    const line = priceLine(salesToPrice(sales), days(90));
    assert.equal(line.length, 91);
    assert.equal(line.at(-1)!.price, estimate.price);
    assert.equal(line.at(-1)!.count, estimate.salesUsed);
    assert.ok(line[0]!.price > 190, `the first day reads its own time's prices: ${line[0]!.price}`);
    assert.equal(line[0]!.price, priceOn(pickSales(sales.filter(item => item.soldOn <= ago(90)), ago(90)).used, ago(90))!.price);
});

test("a sale held out today stays out of days with too few sales to tell", () => {
    const sales = [sale(5000, 50), sale(100, 40), sale(102, 30), sale(98, 20), sale(101, 10), sale(99, 5)];
    const line = priceLine(sales, days(60));
    assert.equal(line[0]!.date, ago(40));
    assert.ok(line.every(point => point.price < 200));
});

test("other conditions, wrong cards and sellers abroad never join", () => {
    const sales = [sale(100, 1), { ...sale(20, 1), counted: false, reason: "other-condition" }, { ...sale(90, 60), counted: false, reason: "outside-window" }, { ...sale(70, 2), counted: false, reason: "foreign-seller" }] as CheckedSale[];
    assert.deepEqual(salesToPrice(sales).map(item => item.price), [100, 90]);
});
