import assert from "node:assert/strict";
import test from "node:test";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { restoreRawReviews } from "../../server/search/search-work-plan.ts";

const criteria = parseCardSearch({ name: "Lugia", grader: "raw" });
const id = "v1|123456789012|0", searchId = "0d6c1a3e-8f7b-4a2c-9e1d-5b4a3c2d1e0f";
const plan = { version: 1, searchId, criteria, identityCandidateIds: [id], identityAdmittedIds: [id], conditionAdmittedIds: [id] } as any;
const data = { verified: [], candidates: [{ id, sourceFingerprint: "source" }] } as any;
const review = { listingId: id, sourceFingerprint: "source", analysisOutcome: "assessed", mode: "deep", reviewStatus: "complete", identityAnalysis: "full-photo-assessment" } as any;

test("recovery reuses a completed matching assessment", async () => {
    const seed = await restoreRawReviews(plan, data, async () => ({ criteria, review }));
    assert.equal(seed[id]?.result, review);
});

test("recovery fails closed for missing, changed, or interrupted evidence", async () => {
    for (const saved of [null, { criteria, review: { ...review, sourceFingerprint: "changed" } },
        { criteria, review: { ...review, mode: "initial" } },
        { criteria: { ...criteria, name: "Mewtwo" }, review }]) {
        await assert.rejects(restoreRawReviews(plan, data, async () => saved as any), /cannot safely resume/);
    }
    await assert.rejects(restoreRawReviews(plan, { ...data, candidates: [{ id }] }, async () => ({ criteria, review }), async () => null), /cannot safely resume/);
});
