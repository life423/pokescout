import { test } from "node:test";
import assert from "node:assert/strict";
import type { ConditionAssessment } from "../../shared/listing-review.ts";
import { besideBestPick } from "../../client/src/components/find/runner-up.ts";

const assessment = (condition: string, grade: number, corners = "minor") => ({ condition, grade, summary: "", confidence: "high", coverage: { front: true, back: true, surface: true },
    findings: [{ area: "corners", severity: corners, detail: "Corners.", photoIndices: [1] }] }) as unknown as ConditionAssessment;
const best = { total: 299.86, assessment: assessment("lightly-played", 6) };

test("another copy says how its condition and price compare with the best pick", () => {
    assert.equal(besideBestPick({ total: 500, assessment: assessment("near-mint", 8) }, best), "Better condition than the best pick, for $200.14 more");
    assert.equal(besideBestPick({ total: 310, assessment: assessment("moderately-played", 5) }, best), "More wear than the best pick, and $10.14 more");
    assert.equal(besideBestPick({ total: 199.86, assessment: assessment("damaged", 1) }, best), "More wear than the best pick, for $100.00 less");
    assert.equal(besideBestPick({ total: 299.86, assessment: assessment("near-mint", 8) }, best), "Better condition than the best pick, for the same price");
});

test("two copies under the same condition are never called better or worse, only told apart by what differs", () => {
    assert.equal(besideBestPick({ total: 309.86, assessment: assessment("lightly-played", 7, "trace") }, best), "Less corner wear than the best pick, for $10.00 more");
    assert.equal(besideBestPick({ total: 309.86, assessment: assessment("lightly-played", 7) }, best), "Same condition as the best pick, for $10.00 more");
    // Its corners look worse while its grade is higher: naming them would contradict the ranking.
    assert.equal(besideBestPick({ total: 309.86, assessment: assessment("lightly-played", 7, "major") }, best), "Same condition as the best pick, for $10.00 more");
});

test("slabs and copies without a price say only what is known", () => {
    assert.equal(besideBestPick({ total: 350 }, { total: 300 }), "$50.00 more than the best pick");
    assert.equal(besideBestPick({ total: 300 }, { total: 300 }), "Same price as the best pick");
    assert.equal(besideBestPick({ total: null }, { total: 300 }), null);
});
