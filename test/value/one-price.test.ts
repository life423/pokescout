import test from "node:test";
import assert from "node:assert/strict";
import { currentPrices, onePrice } from "../../server/value/one-price.ts";
import { endOn } from "../../client/src/components/value/pokescout-estimate.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";

type Prices = Partial<Record<ConditionCode, number>>;
const list = (prices: Prices, asOf: string) => Object.entries(prices).map(([condition, price]) => ({ condition: condition as ConditionCode, price, asOf }));
const one = (daily: Prices, current: Prices, sold: Partial<Record<ConditionCode, [number, number]>> = {}) => Object.fromEntries(onePrice(list(daily, "old"), list(current, "new"),
    Object.entries(sold).map(([condition, [price, salesUsed]]) => ({ condition: condition as ConditionCode, price, salesUsed }))).map(row => [row.condition, row.price]));

test("the newer TCGplayer price is used while the two are within a quarter of each other, up or down", () => {
    assert.deepEqual(one({ NM: 53.78 }, { NM: 58.03 }), { NM: 58.03 });
    assert.deepEqual(one({ NM: 100, LP: 100 }, { NM: 125, LP: 80 }), { NM: 125, LP: 80 });
    assert.equal(onePrice(list({ NM: 100 }, "old"), list({ NM: 101 }, "new"), [])[0]!.asOf, "new");
});

test("further apart, three sales of that condition choose the nearer price by ratio", () => {
    assert.deepEqual(one({ LP: 4799.87 }, { LP: 690 }, { LP: [699.99, 3] }), { LP: 690 });
    assert.deepEqual(one({ LP: 690 }, { LP: 4799.87 }, { LP: [699.99, 3] }), { LP: 690 });
    // $200 is nearer in dollars to $40, but it is five times as much and $400 is only twice.
    assert.deepEqual(one({ NM: 40 }, { NM: 400 }, { NM: [200, 5] }), { NM: 400 });
});

test("with too few sales the daily price stands, unless only it looks wrong", () => {
    const worse = { LP: 900, MP: 700, HP: 500, DMG: 404.96 };
    assert.deepEqual(one({ NM: 1400.09, ...worse }, { NM: 95.91, ...worse }, { NM: [90, 2] }), { NM: 1400.09, ...worse });
    assert.deepEqual(one({ NM: 95.91, ...worse }, { NM: 1400.09, ...worse }), { NM: 1400.09, ...worse });
    assert.deepEqual(one({ NM: 100 }, { NM: 200 }), { NM: 100 });
});

test("a price only one of them has is used, and without JustTCG nothing changes", () => {
    assert.deepEqual(one({ NM: 100, MP: 50 }, { LP: 70, MP: 52 }), { NM: 100, LP: 70, MP: 52 });
    assert.deepEqual(one({ NM: 100, LP: 70 }, {}), { NM: 100, LP: 70 });
});

test("only JustTCG's current raw prices count", () => {
    const row = { windows: [], status: "current" };
    assert.deepEqual(currentPrices([{ ...row, condition: "Lightly Played", price: 8.129 }, { ...row, condition: "Near Mint", price: 12, status: "stale" },
        { ...row, condition: "Damaged", price: null }, { ...row, grader: "PSA", grade: 9, price: 80 }], "now"), [{ condition: "LP", price: 8.13, asOf: "now" }]);
});

test("the chart's line ends on today's settled price, and a condition with no history stays without one", () => {
    const day = (date: string, price: number) => ({ date, price });
    assert.deepEqual(endOn({ NM: [day("2026-12-24", 53.78), day("2026-12-23", 52)], LP: [], MP: [day("2026-12-23", 20)] }, list({ NM: 58.03, LP: 40 }, "new"), "2026-12-24"),
        { NM: [day("2026-12-23", 52), day("2026-12-24", 58.03)], LP: [], MP: [day("2026-12-23", 20)] });
});
