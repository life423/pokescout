import { test } from "node:test";
import assert from "node:assert/strict";
import type { CheckedSale } from "../../shared/market-value.ts";
import { pokescoutPrice } from "../../shared/pokescout-price.ts";
import { basisText, nearbyText, pokescoutLine, spreadLabels } from "../../client/src/components/value/pokescout-estimate.ts";

const date = (day: number) => `2026-12-${String(day).padStart(2, "0")}`;
const days = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => date(from + index));
const lp = { kind: "raw", condition: "LP" } as const;
const sale = (day: number, price: number) => ({ id: day, price, saleType: "fixed_price", soldOn: date(day), counted: true, trust: 1 }) as CheckedSale;

test("the line has every day from the first that can be priced, and ends on the price shown above it", () => {
    const sales = [sale(3, 100), sale(6, 120)], today = pokescoutPrice(lp, sales, date(8), null)!;
    const line = pokescoutLine(lp, sales, today, [], days(1, 8));
    assert.deepEqual(line.map(day => [day.date, day.price]), [[date(3), 100], [date(4), 100], [date(5), 100], [date(6), 110], [date(7), 110], [date(8), 110]]);
    // The server's price is the last word, even if its sales were read a moment apart.
    assert.equal(pokescoutLine(lp, sales, { ...today, price: 111 }, [], days(1, 8)).at(-1)!.price, 111);
});

test("an earlier day's market price moves the way TCGplayer's did", () => {
    const today = pokescoutPrice(lp, [], date(4), 100)!;
    const tcgplayer = [{ date: date(2), price: 20 }, { date: date(3), price: 30 }, { date: date(4), price: 40 }];
    assert.deepEqual(pokescoutLine(lp, [], today, tcgplayer, days(1, 4)).map(day => [day.date, day.price]), [[date(2), 45.5], [date(3), 68.25], [date(4), 91]]);
    // With no history on record and nothing sold, only today can be priced.
    assert.deepEqual(pokescoutLine(lp, [], today, [], days(1, 4)).map(day => day.date), [date(4)]);
});

test("a price moved to keep the conditions in order moves its earlier days as much, so the line ends without a jump", () => {
    const today = { ...pokescoutPrice(lp, [], date(3), 100)!, price: 45.5, alone: 91 };
    assert.deepEqual(pokescoutLine(lp, [], today, [50, 100, 100].map((price, index) => ({ date: date(index + 1), price })), days(1, 3)).map(day => day.price), [22.75, 45.5, 45.5]);
});

test("a price worked out from nearby conditions follows what those conditions sold for, not the missing condition's own market history", () => {
    const today = pokescoutPrice(lp, [], date(3), null, { price: 90, lastSale: date(3), from: [{ condition: "MP", sales: 4 }],
        days: [{ date: date(1), price: 60 }, { date: date(2), price: 75 }] })!;
    const tcgplayer = [{ date: date(1), price: 50 }, { date: date(2), price: 80 }, { date: date(3), price: 100 }];
    assert.deepEqual(pokescoutLine(lp, [], today, tcgplayer, days(1, 3)).map(day => [day.price, day.basis]), [[60, "nearby"], [75, "nearby"], [90, "nearby"]]);
    // A day those conditions had no price yet has none here.
    assert.deepEqual(pokescoutLine(lp, [], { ...today, nearby: { ...today.nearby!, days: [{ date: date(2), price: 75 }] } }, tcgplayer, days(1, 3)).map(day => day.price), [75, 90]);
});

test("a wrong market price that appears or is corrected overnight doesn't bend our line", () => {
    const today = pokescoutPrice(lp, [], date(4), 100)!, line = (prices: number[]) => pokescoutLine(lp, [], today, prices.map((price, index) => ({ date: date(index + 1), price })), days(1, 4)).map(day => day.price);
    assert.deepEqual(line([800, 800, 3700, 3700]), [91, 91, 91, 91]);
    assert.deepEqual(line([400, 800, 3700, 800]), [45.5, 91, 91, 91]);
    // A jump today leaves the line ending on the price above it, with no step up to it.
    assert.equal(today.price, 91);
    assert.deepEqual(line([800, 800, 800, 3700]), [91, 91, 91, 91]);
});

test("what a price rests on is said in words", () => {
    const text = (basis: "buy-it-now" | "all-sales" | "market", salesUsed: number, lastSale: string | null = date(2)) => basisText({ basis, salesUsed, lastSale }, value => value.slice(5));
    assert.equal(text("buy-it-now", 1), "1 Buy It Now sale · newest 12-02");
    assert.equal(text("all-sales", 1240), "1,240 eBay sales · newest 12-02");
    assert.equal(basisText({ basis: "all-sales", salesUsed: 3, lastSale: date(2) }, value => value.slice(5), "TCGplayer's price"), "3 eBay sales and TCGplayer's price · newest 12-02");
    assert.equal(text("market", 0, null), "TCGplayer market price, no sales yet");
    assert.equal(basisText({ basis: "nearby", salesUsed: 0, lastSale: null }, value => value), "Nearby conditions, no sales yet");
    assert.equal(nearbyText({ price: 1, lastSale: date(3), from: [{ condition: "LP", sales: 15 }, { condition: "MP", sales: 9 }] }), "15 Lightly Played and 9 Moderately Played sales");
});

test("line names never overlap or leave the plot", () => {
    assert.deepEqual(spreadLabels([{ y: 52 }, { y: 50 }, { y: 10 }], 16, 0, 200).map(label => label.y), [10, 50, 66]);
    assert.deepEqual(spreadLabels([{ y: 99 }, { y: 98 }, { y: 97 }], 16, 0, 100).map(label => label.y), [68, 84, 100]);
});

test("before our sales start the line makes half of TCGplayer's moves from our own level, with no jump and today's price unchanged", () => {
    const at = (day: number) => new Date(Date.UTC(2026, 10, day)).toISOString().slice(0, 10), all = Array.from({ length: 60 }, (_, index) => at(index + 1));
    const market = all.map((date, index) => ({ date, price: 50 + index })), from = all[40]!;
    // Copies sell for 80% of TCGplayer's price.
    const sales = all.slice(40).map((soldOn, index) => ({ id: index, price: (50 + 40 + index) * .8, saleType: "fixed_price", soldOn, counted: true, reason: null, condition: "LP", sellerCountry: "US" })) as CheckedSale[];
    const today = pokescoutPrice(lp, sales, all.at(-1)!, null)!, line = pokescoutLine(lp, sales, today, market, all, from);
    assert.deepEqual(line.map(day => day.date), all);
    assert.equal(line.at(-1)!.price, today.price);
    assert.deepEqual(line.slice(40), pokescoutLine(lp, sales, today, market, all.slice(40)), "the days with sales are priced as before");
    assert.ok(line.slice(0, 40).every(day => day.basis === "followed" && day.salesUsed === 0));
    assert.ok(Math.abs(line[39]!.price / line[40]!.price - 1) < .03, "no jump where the sales start");
    assert.ok(Math.abs(line[0]!.price / line[45]!.price - Math.sqrt(50 / 95)) < .05, "half of TCGplayer's move, from our own level");
    // No TCGplayer price, no line.
    assert.equal(pokescoutLine(lp, sales, today, market.slice(20), all, from)[0]!.date, all[20]);
    assert.equal(pokescoutLine(lp, sales, today, [], all, from)[0]!.date, from);
});
