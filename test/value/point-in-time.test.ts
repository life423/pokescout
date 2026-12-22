import assert from "node:assert/strict";
import { test } from "node:test";
import type { CardPrinting } from "../../shared/market-value.ts";
import { comparePointInTime, type ObservedSale } from "../../scripts/value/point-in-time.ts";

const printing: CardPrinting = {
    cardId: 10, catalogId: "pkmnprices-10", name: "Example", set: "Sample Set", number: "1/20",
    finish: "holo", edition: "unlimited", variant: "Holofoil", image: null,
};
const settings = { asOf: "2026-12-20T12:00:00Z", heldOutCatalogIds: new Set(["pkmnprices-99"]) };
function row(id: number, day: number, price: number, label = "LP", card = printing): ObservedSale {
    const soldOn = "2026-12-" + String(day).padStart(2, "0");
    return { printing: card, observedAt: soldOn + "T13:00:00Z", sale: {
        id, title: `Example 1/20 ${label}`, price, currency: "USD", soldOn, saleType: "fixed_price", grader: null,
        grade: null, qualifier: null, variant: card.variant, attribution: "exact", sellerCountry: "US", url: null, itemId: String(id),
    } };
}

test("a sale day is one outcome, predicted from closed days using the same screened sample", () => {
    const rows = [row(1, 10, 10), row(2, 11, 20), row(3, 12, 24), row(4, 12, 26), row(5, 15, 30)];
    const report = comparePointInTime(rows, settings);
    assert.deepEqual(report.points.map(p => [p.day, p.count, p.actual, p.last, p.median, p.weighted]), [
        ["2026-12-10", 0, 10, null, null, null],
        ["2026-12-11", 1, 20, 10, 10, 10],
        ["2026-12-12", 2, 25, 20, 15, 15],
        ["2026-12-15", 4, 30, 25, 22, 22],
    ]);
    assert.equal(report.overall.outcomes, 4);
    assert.equal(report.overall.predicted, 3);
    assert.equal(report.overall.weighted, 40);
    assert.equal(report.byDepth["1-2"].outcomes, 2);
    assert.equal(report.byDepth["3-4"].outcomes, 1);
    assert.equal(report.byDepth["0"].last, null);
    assert.deepEqual(comparePointInTime([...rows].reverse(), settings), report);
});

test("a backdated sale or late duplicate cannot affect a decision before it arrived", () => {
    const earlier = row(1, 10, 10), late = row(2, 11, 80), repeat = row(3, 12, 50);
    late.observedAt = "2026-12-14T00:00:00Z";
    repeat.observedAt = "2026-12-14T00:00:00.001Z";
    repeat.sale.itemId = earlier.sale.itemId;
    const rows = [earlier, late, repeat, row(4, 14, 100), row(5, 16, 120)];
    const { points } = comparePointInTime(rows, settings);
    const before = points.find(p => p.day === "2026-12-14")!;
    assert.deepEqual([before.count, before.weighted], [1, 10]);
    const after = points.find(p => p.day === "2026-12-16")!;
    assert.deepEqual([after.count, after.weighted], [3, 80]);
    // The item appeared on two dates. Neither is an independent scoring target.
    assert.deepEqual(points.map(p => p.day), ["2026-12-11", "2026-12-14", "2026-12-16"]);
    assert.deepEqual(comparePointInTime(rows.slice().reverse(), settings).points, points);
});

test("a repeat first seen at the scoring cutoff cannot suppress an outcome, and unknown IDs remain independent", () => {
    const first = row(1, 10, 10), late = row(2, 11, 20), a = row(3, 12, 30), b = row(4, 13, 40);
    late.observedAt = settings.asOf;
    late.sale.itemId = first.sale.itemId;
    a.sale.itemId = b.sale.itemId = null;
    const { points } = comparePointInTime([first, late, a, b], settings);
    assert.deepEqual(points.map(p => p.actual), [10, 30, 40]);
});

test("unknown, invalid, future, open-day and held-out observations never touch even the counts", () => {
    const rows = [row(1, 10, 40), row(2, 11, 45)];
    const expected = comparePointInTime(rows, settings);
    const ignored = [null, "2026-12-12", "2026-12-12T09:00:00", "2026-02-30T00:00:00Z",
        settings.asOf, "2026-12-20T12:00:00.001Z"].map((observedAt, i) => ({ ...row(10 + i, 12, 50), observedAt }));
    const held = { ...printing, cardId: 99, catalogId: "pkmnprices-99" };
    assert.deepEqual(comparePointInTime([...rows, ...ignored,
        { ...row(3, 20, 55), observedAt: "2026-12-20T09:00:00Z" },
        row(1, 10, 500, "LP", held), row(4, 11, 500, "LP", { ...held, variant: "Reverse Holofoil", finish: "reverse-holo" }),
    ], settings), expected);
    assert.throws(() => comparePointInTime(rows, { ...settings, asOf: "unknown" }), /cutoff/i);
});

test("same provider ID counts once, conflicts abstain, and distinct printings and conditions never share prices", () => {
    const first = { ...printing, edition: "first-edition" as const, variant: "1st Edition Holofoil" };
    const lp = row(1, 10, 10);
    const { points, byCondition } = comparePointInTime([
        lp, structuredClone(lp), row(2, 11, 20), row(2, 11, 25), row(3, 12, 50, "NM"),
        row(4, 13, 400, "1st Edition LP", first), row(5, 14, 15),
    ], settings);
    assert.equal(points.length, 4);
    assert.equal(byCondition.NM.predicted, 0);
    assert.equal(byCondition.LP.predicted, 1);
    assert.deepEqual(points.map(p => p.weighted), [null, null, null, 10]);
});

test("the last-day and plain median controls exclude the same outlier as the Value estimator", () => {
    const rows = [10, 10, 11, 12, 1000, 15].map((price, i) => row(i + 1, 10 + i, price));
    const result = comparePointInTime(rows, settings).points.at(-1)!;
    assert.deepEqual([result.count, result.last, result.median, result.weighted], [4, 12, 10.5, 10.5]);
});

test("in a well-supported band each control can give a different answer", () => {
    const rows = Array.from({ length: 19 }, (_, i) => {
        const sale = row(i + 1, 10, i < 10 ? 10 : 20);
        if (i < 10) sale.sale.sellerCountry = "GB";
        return sale;
    });
    rows.push(row(20, 11, 25), row(21, 12, 20));
    const report = comparePointInTime(rows, settings);
    const result = report.points.at(-1)!;
    assert.deepEqual([result.count, result.last, result.median, result.weighted], [20, 25, 15, 20]);
    assert.equal(report.byDepth["10+"].outcomes, 2);
});
