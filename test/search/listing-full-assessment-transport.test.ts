import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { publicListingAnalysisBody } from "../../server/ai/text.ts";

test("combined full assessment has its own bounded public evidence request", () => {
    const prompt = { listingId: "v1|123456789012|0", sourceFingerprint: "a".repeat(64), listingTitle: "Shining Magikarp",
        itemSpecifics: {}, sellerCondition: "Used", conditionNotes: [], photoOrder: [1], analysisMode: "deep", analysisStage: "condition",
        identityEvidence: { name: "Shining Magikarp", number: "66/64", set: null, release: null, edition: null } };
    const request = { prompt: JSON.stringify(prompt), images: ["data:image/jpeg;base64,/9j/2Q=="], instructions: "fixture",
        schemaName: "listing_full_assessment_v2", schema: {} };
    const body = publicListingAnalysisBody(request);
    assert.equal(body.max_output_tokens, 9000);
    assert.deepEqual(body.reasoning, { effort: "low" });
    const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
    assert.notEqual(hash(body), hash(publicListingAnalysisBody({ ...request, schemaName: "listing_condition_assessment_v1" })),
        "Legacy condition-only output cannot satisfy combined full identity and condition");
    for (const change of [{ analysisMode: "initial" }, { analysisStage: "identity" }, { criteria: { name: "private" } }, { shippingDestination: "12345" }])
        assert.throws(() => publicListingAnalysisBody({ ...request, prompt: JSON.stringify({ ...prompt, ...change }) }), /Invalid public/);
});

test("the second-opinion grade check is an independent, distinct request", () => {
    const prompt = { listingId: "v1|123456789012|0", sourceFingerprint: "a".repeat(64), listingTitle: "Typhlosion",
        itemSpecifics: {}, sellerCondition: "", conditionNotes: [], photoOrder: [1], analysisMode: "verify", analysisStage: "condition",
        identityEvidence: { name: null, number: null, set: null, release: null, edition: null } };
    const request = { prompt: JSON.stringify(prompt), images: ["data:image/jpeg;base64,/9j/2Q=="], instructions: "fixture", schemaName: "listing_full_assessment_v2", schema: {} };
    const verify = publicListingAnalysisBody(request);
    assert.deepEqual(verify.reasoning, { effort: "low" }); assert.equal(verify.max_output_tokens, 9000);
    const deep = publicListingAnalysisBody({ ...request, prompt: JSON.stringify({ ...prompt, analysisMode: "deep" }) });
    assert.notEqual(JSON.stringify(verify), JSON.stringify(deep));
    assert.throws(() => publicListingAnalysisBody({ ...request, prompt: JSON.stringify({ ...prompt, analysisStage: "identity" }) }), /Invalid public/);
});
