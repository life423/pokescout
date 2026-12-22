import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateLine, evidenceText, spreadLabels, type EstimateDay } from "../../client/src/components/pokescout-estimate.ts";

const date = (day: number) => `2026-12-${String(day).padStart(2, "0")}`;
const sales = (day: number, price = 100): EstimateDay => ({ date: date(day), price, evidence: "sales" });
const offers = (day: number, price = 100, count = 3): EstimateDay => ({ ...sales(day, price), evidence: "offers", offers: count });

test("the line has every day from the first estimate to today, keeping the last estimate where a day has none", () => {
    const line = estimateLine([offers(6, 120), sales(3, 100), sales(4, 0), sales(5, NaN), sales(20)], date(2), date(8));
    assert.deepEqual(line.map(day => [day.date, day.price, day.evidence]), [
        [date(3), 100, "sales"], [date(4), 100, "kept"], [date(5), 100, "kept"], [date(6), 120, "offers"], [date(7), 120, "kept"], [date(8), 120, "kept"]]);
    assert.deepEqual(line.flatMap(day => day.evidence === "kept" ? [day.from] : []), [date(3), date(3), date(6), date(6)]);
});

test("an estimate from before the chart is kept from its first day, and no estimate means no line", () => {
    assert.deepEqual(estimateLine([sales(1, 90), sales(2, 95)], date(4), date(4)), [{ date: date(4), price: 95, evidence: "kept", from: date(2) }]);
    assert.deepEqual(estimateLine([], date(1), date(9)), []);
});

test("the evidence is named in words", () => {
    const text = (day: Parameters<typeof evidenceText>[0]) => evidenceText(day, value => value.slice(5));
    assert.equal(text(sales(1)), "Recent sales only");
    assert.equal(text(offers(1, 100, 1)), "Backed by 1 checked live offer");
    assert.equal(text(offers(1)), "Backed by 3 checked live offers");
    assert.equal(text({ date: date(4), price: 100, evidence: "kept", from: date(2) }), "No new estimate, kept from 12-02");
});

test("line names never overlap or leave the plot", () => {
    assert.deepEqual(spreadLabels([{ y: 52 }, { y: 50 }, { y: 10 }], 16, 0, 200).map(label => label.y), [10, 50, 66]);
    assert.deepEqual(spreadLabels([{ y: 99 }, { y: 98 }, { y: 97 }], 16, 0, 100).map(label => label.y), [68, 84, 100]);
});
