import assert from "node:assert/strict";
import test from "node:test";
import { casePhotos, lookAtCase, parseCaseReading, withCase } from "../../server/search/graded/case-check.ts";
import { getBudgetContext } from "../../server/ai/usage-context.ts";
import type { ListingReview } from "../../shared/listing-review.ts";

const review = { listingId: "v1|1234567890|0", sourceFingerprint: "a".repeat(64), eligibleForComparison: true, warnings: [], summary: "Match",
    photos: [1, 2, 3, 4, 5].map(index => ({ index, url: `https://i.ebayimg.com/images/g/${index}/s-l1600.jpg` })),
    slabLabel: { grader: "PSA", grade: "9", photoIndex: 3, finish: "holo", edition: "unlimited" } } as unknown as ListingReview;

test("a case answer has to name a mark on one of the photos it was given", () => {
    assert.deepEqual(parseCaseReading({ state: "clean", side: "unknown", photoIndex: 1 }, 2), { state: "clean" });
    assert.deepEqual(parseCaseReading({ state: "heavy", side: "back", photoIndex: 2 }, 2), { kind: "heavy", side: "back", photoIndex: 2 });
    for (const bad of [null, "heavy", {}, { state: "scuffed" }, { state: "heavy", side: "back", photoIndex: 3 }, { state: "heavy", side: "top", photoIndex: 1 }])
        assert.equal(parseCaseReading(bad, 2), null, JSON.stringify(bad));
});

test("the look reads the label's photo first, three at most, under the search's own spending", async () => {
    const searchId = "b5b1a17e-0000-4000-8000-000000000000";
    assert.deepEqual(casePhotos(review).map(photo => photo.index), [3, 1, 2]);
    await lookAtCase(searchId, review, new AbortController().signal, async (urls, version) => {
        assert.deepEqual(getBudgetContext(), { searchId, listingId: review.listingId });
        assert.deepEqual([urls, version], [casePhotos(review).map(photo => photo.url), review.sourceFingerprint]);
        return { state: "clean" };
    });
});

test("a bad case rules the copy out, light scratches are told and anything else changes nothing", () => {
    for (const reading of [null, { state: "clean" }, { state: "unclear" }] as const) assert.equal(withCase(review, reading), review);
    const light = withCase(review, { kind: "light", side: "front", photoIndex: 1 });
    assert.deepEqual([light.eligibleForComparison, light.slabLabel!.holderWarning], [true, "Photo 3 shows light scratches on the case."]);
    const told = { ...review, slabLabel: { ...review.slabLabel!, holderWarning: "Seller reports scratches on the case." } };
    assert.equal(withCase(told, { kind: "light", side: "front", photoIndex: 1 }), told, "the seller's own word stands");
    assert.equal(withCase(told, { state: "clean" }), told);
    const cracked = withCase(told, { kind: "cracked", side: "front", photoIndex: 2 });
    assert.deepEqual([cracked.eligibleForComparison, cracked.summary, cracked.warnings[0]], [false, "Photo 1 shows damage to the case.", "Photo 1 shows damage to the case."]);
});
