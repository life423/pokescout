import assert from "node:assert/strict";
import test from "node:test";
import { priceChanges } from "../../client/src/components/value/price-change.ts";

const TODAY = "2026-12-20", day = (back: number) => new Date(Date.parse(TODAY) - back * 86_400_000).toISOString().slice(0, 10);
const flat = (from: number, to: number, price: number) => Array.from({ length: from - to + 1 }, (_, i) => ({ date: day(from - i), price }));

test("each stretch compares today's price with the one recorded when it began", () => {
    const changes = priceChanges([...flat(90, 31, 10), ...flat(30, 8, 20), ...flat(7, 0, 40)], 44, TODAY);
    assert.deepEqual(changes.map(({ days, since, from, to, percent }) => [days, since, from, to, Math.round(percent)]),
        [[7, day(7), 40, 44, 10], [30, day(30), 20, 44, 120], [90, day(90), 10, 44, 340]]);
});

test("a stretch the history doesn't reach is left out, and a short gap takes the day before it", () => {
    assert.deepEqual(priceChanges(flat(29, 0, 10), 10, TODAY).map(change => change.days), [7]);
    const gap = flat(40, 0, 10).filter(row => row.date !== day(30) && row.date !== day(29));
    assert.equal(priceChanges(gap, 12, TODAY).find(change => change.days === 30)?.since, day(31));
    assert.deepEqual(priceChanges([...flat(60, 40, 10), ...flat(20, 0, 10)], 10, TODAY).map(change => change.days), [7], "a long gap has no price to start from");
    assert.deepEqual(priceChanges([], 10, TODAY), []);
});

test("a hole where a long stretch starts takes the first price after it, never on a short one", () => {
    const since = (from: number) => priceChanges(flat(from, 0, 10), 10, TODAY).map(change => [change.days, change.since]);
    assert.deepEqual(since(87), [[7, day(7)], [30, day(30)], [90, day(87)]]);
    assert.deepEqual(since(86), [[7, day(7)], [30, day(30)]]);
    assert.deepEqual(since(29), [[7, day(7)]]);
});

test("one stray price is not where a stretch starts", () => {
    const stray = flat(40, 0, 10).map(row => row.date === day(30) ? { ...row, price: 95 } : row);
    assert.deepEqual(priceChanges(stray, 10, TODAY).map(change => change.days), [7]);
});
