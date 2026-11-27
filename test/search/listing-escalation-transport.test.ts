import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { publicListingAnalysisBody, parseStructuredAiResponse, StructuredAiResponseError } from "../../server/ai/text.ts";

const image = `data:image/jpeg;base64,${Buffer.from([255, 216, 255, 0]).toString("base64")}`;
const prompt = { listingId: "v1|120000000002|0", sourceFingerprint: "a".repeat(64), listingTitle: "Seller title",
    itemSpecifics: {}, sellerCondition: "Used", conditionNotes: [], photoOrder: [1], analysisMode: "deep", analysisStage: "identity-escalation" };
const request = { prompt: JSON.stringify(prompt), instructions: "Resolve unread identity from every supplied actual seller photo.",
    schemaName: "listing_identity_escalation_v1", schema: {}, images: [image] };

test("identity escalation preserves full seller bytes, uses stronger reasoning, and has separate cache evidence", () => {
    const images = Array.from({ length: 15 }, () => image);
    const body = publicListingAnalysisBody({ ...request, images, prompt: JSON.stringify({ ...prompt, photoOrder: images.map((_, i) => i + 1) }) });
    assert.deepEqual(body.reasoning, { effort: "medium" });
    assert.equal(body.max_output_tokens, 12288);
    const inputs = (body.input as any[])[0].content.slice(1);
    assert.equal(inputs.length, 15);
    assert.ok(inputs.every((input: any) => input.image_url === image && input.detail === "high"));
    const initial = publicListingAnalysisBody({ ...request, schemaName: "listing_identity_reading_v2",
        prompt: JSON.stringify({ ...prompt, analysisMode: "initial", analysisStage: "identity" }) });
    const escalation = publicListingAnalysisBody(request);
    const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
    assert.notEqual(hash(initial), hash(escalation));
    assert.deepEqual(initial.reasoning, { effort: "none" }, "ordinary accepted cache identity remains stable");
});

test("accepted exhausted reasoning and malformed answers are evidence failures, not provider outages", () => {
    const incomplete = { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [{ type: "reasoning" }] };
    assert.throws(() => parseStructuredAiResponse(incomplete, "Listing analysis"), StructuredAiResponseError);
    assert.throws(() => parseStructuredAiResponse({ status: "completed", output: [{ content: [{ type: "output_text", text: "{" }] }] }, "Listing analysis"), StructuredAiResponseError);
    assert.deepEqual(parseStructuredAiResponse({ status: "completed", output: [{ content: [{ type: "output_text", text: '{"observations":[]}' }] }] }, "Listing analysis"), { observations: [] });
});

test("escalation cannot carry private search information or bypass gallery bounds", () => {
    for (const privateKey of ["criteria", "shippingDestination", "searchId", "history", "budget", "identityEvidence"]) {
        assert.throws(() => publicListingAnalysisBody({ ...request, prompt: JSON.stringify({ ...prompt, [privateKey]: "private" }) }));
    }
    assert.throws(() => publicListingAnalysisBody({ ...request, prompt: JSON.stringify({ ...prompt, analysisMode: "initial" }) }));
    assert.throws(() => publicListingAnalysisBody({ ...request, schemaName: "listing_identity_reading_v2" }));
    const images = Array.from({ length: 101 }, () => image);
    assert.throws(() => publicListingAnalysisBody({ ...request, images, prompt: JSON.stringify({ ...prompt, photoOrder: images.map((_, i) => i + 1) }) }));
});
