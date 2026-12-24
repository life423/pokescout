import assert from "node:assert/strict";
import test from "node:test";
import { photoCheckNote } from "../../client/src/search-workflow.ts";
import { CONDITION_OUTSIDE_SEARCH } from "../../shared/listing-review.ts";
import type { ListingReview } from "../../shared/listing-review.ts";

const review = (fields: Partial<ListingReview>) => ({ result: { analysisOutcome: "assessed", verdict: "likely-match", ...fields } as ListingReview });

test("only supported progress gets a green check, even when a review produced a grade", () => {
    for (const entry of [
        review({ reviewStage: "identity", identityStatus: "unresolved" }),
        review({ conditionStatus: "insufficient-evidence" }),
        review({ reviewStage: "condition", eligibleForComparison: false, conditionStatus: "complete" }),
    ]) assert.equal(photoCheckNote(entry).verdict, "unchecked");
    assert.equal(photoCheckNote(review({ reviewStage: "identity", identityStatus: "confirmed" })).verdict, "pass");
    assert.equal(photoCheckNote(review({ reviewStage: "condition", conditionStatus: "complete", eligibleForComparison: true })).verdict, "pass");
});

test("the right card in another condition is ruled out for that, never left unsure", () => {
    const worn = { reviewStage: "condition", identityStatus: "confirmed", conditionStatus: "complete", eligibleForComparison: false, warnings: [CONDITION_OUTSIDE_SEARCH] } as const;
    assert.deepEqual(photoCheckNote(review({ ...worn, warnings: [...worn.warnings] })), { verdict: "fail", note: "Different condition" });
    // Still open: which card it is, or what condition the photos show.
    assert.equal(photoCheckNote(review({ ...worn, warnings: [...worn.warnings], identityStatus: "unresolved" })).verdict, "unchecked");
    assert.equal(photoCheckNote(review({ ...worn, warnings: [] })).verdict, "unchecked");
});

test("the progress strip gives each checked listing a calm, plain reason", () => {
    assert.deepEqual(photoCheckNote({}), { verdict: "unchecked", note: "Skipped" });
    assert.deepEqual(photoCheckNote({ error: "The title says this card isn't in English.", screened: true, otherCard: true }), { verdict: "fail", note: "Different card" });
    assert.deepEqual(photoCheckNote(review({ analysisOutcome: "no-usable-photos" })), { verdict: "unchecked", note: "Skipped" });
    assert.deepEqual(photoCheckNote(review({})), { verdict: "pass", note: "Your card" });
    assert.equal(photoCheckNote(review({ conditionAssessment: { condition: "near-mint" } as ListingReview["conditionAssessment"] })).note, "AI condition: Near mint");
    assert.equal(photoCheckNote(review({ conditionAssessment: { condition: "near-mint" } as ListingReview["conditionAssessment"] })).condition, "near-mint");
    assert.deepEqual(photoCheckNote(review({ conditionAssessment: { condition: "lightly-played", findings: [
        { area: "corners", severity: "none-visible" }, { area: "corners", severity: "minor" }, { area: "front", severity: "major" }, { area: "edges", severity: "none-visible" }] } as unknown as ListingReview["conditionAssessment"] })).findings,
        { corners: "Minor wear", edges: "Clean" });
    assert.equal(photoCheckNote(review({ preflightExcluded: true })).note, "Doesn't fit your search");
    assert.equal(photoCheckNote(review({ identityTriage: "rejected", printingStatus: "conflicting", printingAssessment: { release: "celebrations", edition: null, confidence: "high", observations: [] } })).note, "Anniversary reprint");
    assert.equal(photoCheckNote(review({ identityTriage: "rejected", printingStatus: "conflicting" })).note, "Different printing");
    assert.equal(photoCheckNote(review({ identityTriage: "rejected" })).note, "Different card");
});
