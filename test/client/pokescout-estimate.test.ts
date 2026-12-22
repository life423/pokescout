import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateDays, estimateRuns, evidenceText, runPoints, spreadLabels, type EstimateDay } from "../../client/src/components/value-estimate/estimate.ts";

const sales = (day: number, price = 100): EstimateDay => ({ date: `2026-12-${String(day).padStart(2, "0")}`, price, evidence: "sales" });
const offers = (day: number, price = 100, count = 3): EstimateDay => ({ ...sales(day, price), evidence: "offers", offers: count });
const x = (date: string) => Number(date.slice(-2)) * 10, y = (price: number) => price;

test("estimates outside the chart or without a real price are left as gaps", () => {
    const days = estimateDays([sales(9), sales(3), sales(1), sales(20), sales(4, 0), sales(5, NaN)], "2026-12-02", "2026-12-10");
    assert.deepEqual(days.map(day => day.date), ["2026-12-03", "2026-12-09"]);
});

test("a missing day breaks the line and a change of evidence starts a new piece", () => {
    const runs = estimateRuns([sales(1), sales(2), offers(3), sales(6)]);
    assert.deepEqual(runs.map(run => [run.evidence, run.days.length]), [["sales", 2], ["offers", 1], ["sales", 1]]);
    assert.equal(runs[0]!.after?.date, "2026-12-03");
    assert.equal(runs[1]!.before?.date, "2026-12-02");
    assert.equal(runs[1]!.after, undefined, "nothing is drawn towards the far side of a gap");
    assert.equal(runs[2]!.before, undefined);
});

test("pieces meet halfway, so neither type of evidence claims the other's day", () => {
    const [first, second] = estimateRuns([sales(1, 100), sales(2, 100), offers(3, 120), offers(4, 120)]);
    assert.deepEqual(runPoints(first!, x, y, 1, [0, 100]).at(-1), [25, 110]);
    assert.deepEqual(runPoints(second!, x, y, 1, [0, 100])[0], [25, 110]);
});

test("a single day stays visible and inside the plot", () => {
    const points = (day: number) => runPoints(estimateRuns([sales(day)])[0]!, x, y, 12, [10, 100]);
    assert.deepEqual(points(5), [[44, 100], [56, 100]]);
    assert.deepEqual(points(1), [[10, 100], [22, 100]]);
    assert.deepEqual(points(10), [[88, 100], [100, 100]]);
});

test("the evidence is named in words", () => {
    assert.equal(evidenceText(sales(1)), "Recent sales only");
    assert.equal(evidenceText(offers(1, 100, 1)), "Backed by 1 checked live offer");
    assert.equal(evidenceText(offers(1)), "Backed by 3 checked live offers");
});

test("line names never overlap or leave the plot", () => {
    assert.deepEqual(spreadLabels([{ y: 52 }, { y: 50 }, { y: 10 }], 16, 0, 200).map(label => label.y), [10, 50, 66]);
    assert.deepEqual(spreadLabels([{ y: 99 }, { y: 98 }, { y: 97 }], 16, 0, 100).map(label => label.y), [68, 84, 100]);
});
