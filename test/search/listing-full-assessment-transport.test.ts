import assert from "node:assert/strict";
import test from "node:test";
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
    assert.throws(() => publicListingAnalysisBody({ ...request, schemaName: "listing_condition_assessment_v1" }), /Invalid public/,
        "A condition-only schema cannot satisfy combined full identity and condition");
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

test("long fixed instructions are sent in a cached developer prefix; short ones and the saved-answer body are unchanged", async () => {
    const { wireBody } = await import("../../server/ai/text.ts");
    const input = [{ role: "user", content: [{ type: "input_text", text: "listing" }] }];
    const long = { model: "gpt-6-luna", service_tier: "default", prompt_cache_options: { mode: "explicit" }, instructions: "x".repeat(5000), input };
    const wire = wireBody(long) as any;
    assert.equal(wire.instructions, undefined);
    assert.deepEqual(wire.prompt_cache_options, { mode: "explicit", ttl: "30m" });
    assert.deepEqual(wire.input[0], { role: "developer", content: [{ type: "input_text", text: long.instructions, prompt_cache_breakpoint: { mode: "explicit" } }] });
    assert.deepEqual(wire.input.slice(1), input);
    assert.equal(long.instructions.length, 5000, "the canonical body used for saved answers is not modified");
    const short = { ...long, instructions: "short" };
    assert.equal(wireBody(short), short);
});
