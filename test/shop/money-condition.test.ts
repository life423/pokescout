import { test } from "node:test";
import assert from "node:assert/strict";
import { assertCents, basisPoints, percent, roundDownClean, scaleDown, sum, usd } from "../../shared/shop/money.ts";
import { bandLabel, bandName, conditionDoubt, conditionSourceLine, defaultBand, normalizeGrade, orderedRange, sameBand } from "../../shared/shop/condition.ts";
import { photo, raw, slab } from "./fixtures.ts";

test("offers round down to numbers people say: $1 under $50, $5 under $500, $10 above", () => {
    const cases: [number, number][] = [[4999, 4900], [5000, 5000], [5499, 5000], [14580, 14500], [49999, 49500], [50000, 50000], [50999, 50000], [123456, 123000]];
    for (const [input, expected] of cases) assert.equal(roundDownClean(input), expected, `${input}`);
});

test("an offer under a dollar keeps 5-cent steps instead of rounding to $0", () => {
    assert.equal(roundDownClean(93), 90);
    assert.equal(roundDownClean(68), 65);
    assert.equal(roundDownClean(4), 0);
    assert.equal(roundDownClean(0), 0);
});

test("money is formatted the way a shop says it and stays in whole cents", () => {
    assert.equal(usd(18000), "$180");
    assert.equal(usd(100000), "$1,000");
    assert.equal(usd(1234567), "$12,345.67");
    assert.equal(usd(5), "$0.05");
    assert.equal(percent(0.0825), "8.25%");
    assert.equal(scaleDown(20000, basisPoints("ratio", 0.85)), 17000);
    assert.equal(scaleDown(17999, 8100), 14579);
    assert.equal(sum([1, 2, 3]), 6);
    for (const bad of [-1, 1.5, NaN, Infinity, "5"]) assert.throws(() => assertCents("x", bad), RangeError);
    assert.throws(() => basisPoints("ratio", 0), RangeError);
    assert.throws(() => basisPoints("ratio", 1.2), RangeError);
});

test("bands compare grade spellings, keep half grades apart and never mix raw with slabs", () => {
    assert.equal(normalizeGrade(" 10.0 "), "10");
    assert.equal(normalizeGrade("9.5"), "9.5");
    assert.ok(sameBand(slab("PSA", "10"), slab("PSA", "10.0")));
    assert.ok(!sameBand(slab("PSA", "9"), slab("PSA", "9.5")));
    assert.ok(!sameBand(slab("PSA", "9"), slab("CGC", "9")));
    assert.ok(!sameBand(raw("NM"), slab("PSA", "10")));
    assert.equal(bandLabel(slab("CGC", "9.50")), "CGC 9.5");
    assert.equal(bandLabel(raw("any")), "Any condition");
    assert.equal(bandName(raw("LP")), "Lightly Played");
});

test("a scan range prices at its worse end, in whichever order it arrives", () => {
    assert.deepEqual(orderedRange(["LP", "NM"]), ["NM", "LP"]);
    assert.deepEqual(defaultBand(["LP", "NM"]), raw("LP"));
    assert.deepEqual(defaultBand(["NM", "MP"]), raw("MP"));
    assert.throws(() => orderedRange(["NM", "XX" as "NM"]), RangeError);
});

test("condition doubt: one photo, a range, a slab label and the buyer's own pick", () => {
    assert.equal(conditionDoubt(photo(raw("NM"))).doubt, "one-photo");
    const range = conditionDoubt(photo(raw("LP"), ["NM", "LP"]));
    assert.equal(range.doubt, "range");
    assert.equal(range.note, "Priced as Lightly Played until you check the corners. Tap NM if they are clean.");
    assert.equal(conditionDoubt(photo(raw("NM"), ["NM", "NM"])).doubt, "one-photo");
    // Priced at the better end (the buyer tapped NM), the note must not tell them to tap NM.
    assert.equal(conditionDoubt(photo(raw("NM"), ["NM", "LP"])).note, "Priced as Near Mint. The photo could also be Lightly Played, so check the corners before you pay.");
    assert.equal(conditionDoubt(photo(raw("LP"), ["NM", "MP"])).note, "Priced as Lightly Played. The photo could be anything from Near Mint to Moderately Played, so check the corners before you pay.");
    assert.equal(conditionDoubt(photo(raw("HP"), ["NM", "LP"])).doubt, "one-photo", "a band outside the range is just one photo's read");
    assert.equal(conditionDoubt({ band: slab("PSA", "8"), range: null, source: "label" }).doubt, "none");
    assert.equal(conditionDoubt({ band: raw("NM"), range: ["NM", "LP"], source: "user" }).doubt, "none");
    assert.equal(conditionDoubt(photo(raw("any"))).doubt, "range");
    assert.throws(() => conditionDoubt(photo({ kind: "graded", grader: "XYZ" as "PSA", grade: "10" })), RangeError);
});

test("the condition source line says where the condition came from", () => {
    assert.equal(conditionSourceLine(photo(raw("NM"))), "Near Mint, read from your photo");
    assert.equal(conditionSourceLine(photo(raw("LP"), ["NM", "LP"])), "Near Mint or Lightly Played, read from your photo");
    assert.equal(conditionSourceLine({ band: raw("NM"), range: null, source: "user" }), "Near Mint, chosen by you");
    assert.equal(conditionSourceLine({ band: slab("PSA", "8"), range: null, source: "label" }), "PSA 8, read from the slab label");
});
