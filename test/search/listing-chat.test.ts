import { PHOTO_GRADES_SHOWN } from "../../shared/photo-grades.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { createListingChat } from "../../server/search/listing-chat.ts";
import { listingSourceFingerprint } from "../../server/search/listing-source.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { getAiUsageContext } from "../../server/ai/usage-context.ts";

const details: ListingDetails = { id: "v1|120000000001|0", title: "Mewtwo 10/102 Base Set", url: "https://www.ebay.com/itm/120000000001",
    images: ["https://i.ebayimg.com/images/g/front/s-l1600.jpg", "https://i.ebayimg.com/images/g/back/s-l1600.jpg"],
    price: 25, shipping: 4, shippingDestination: null, buyingOption: "FIXED_PRICE", bids: 0, endTime: null,
    seller: { username: "fixture", feedbackPercentage: 99.9, feedbackScore: 100 }, condition: "Ungraded", cardCondition: "Near mint or better",
    conditionNotes: [], availability: "ACTIVE", aspects: { "Card Name": "Mewtwo", "Card Number": "10/102", Set: "Base Set" } };
const criteria = parseCardSearch({ name: "Mewtwo", number: "10/102", set: "Base Set", finish: "holo" });
const report: ListingReview = { listingId: details.id, checkedAt: "2026-11-27T19:00:00Z", verdict: "likely-match", summary: "Minor back edge whitening.",
    observations: [], warnings: [], photos: details.images.map((url, index) => ({ index: index + 1, url })), limitations: "Photo estimate.",
    sourceFingerprint: listingSourceFingerprint(details), conditionAssessment: { condition: "near-mint", grade: 8, confidence: "medium",
        summary: "Minor back edge whitening.", coverage: { front: true, back: true, surface: true }, findings: [
            { area: "edges", detail: "Minor back edge whitening.", photoIndices: [2], severity: "minor" }] } };
const input = { listingId: details.id, searchId: "00000000-0000-4000-8000-000000000001", question: "Why an 8?", history: [] };

test("listing chat answers only from trusted saved evidence with bounded photo citations", async () => {
    let calls = 0;
    const ask = createListingChat({ context: async () => ({ criteria, review: report }), details: async () => details,
        read: async request => { calls++; const prompt = JSON.parse(request.prompt); assert.equal(prompt.analysis.condition.grade, PHOTO_GRADES_SHOWN ? 8 : undefined); assert.equal(prompt.analysis.condition.condition, "near-mint");
            assert.equal(/Never give it a PSA grade/.test(request.instructions), !PHOTO_GRADES_SHOWN);
            assert.equal(prompt.analysis.condition.findings[0].photoIndices[0], 2); assert.equal(getAiUsageContext().listingId, details.id);
            assert.match(request.instructions, /not fresh visual inspection/); return { answer: "Minor whitening along the back edge lowers the photo estimate to 8.", photoIndices: [2] }; } });
    const result = await ask(input);
    assert.equal(result.answer, PHOTO_GRADES_SHOWN ? "Minor whitening along the back edge lowers the photo estimate to 8." : "Minor whitening along the back edge lowers its condition.");
    assert.equal(calls, 1); assert.deepEqual(result.photoIndices, [2]); assert.equal(result.sourceFingerprint, report.sourceFingerprint);
    await assert.rejects(ask({ ...input, report: { grade: 10 } }), /Ask a question/);
    await assert.rejects(ask({ ...input, question: "x".repeat(1201) }), /Ask a question/);
    assert.equal(calls, 1);
    await ask({ ...input, history: [{ role: "assistant", text: "a".repeat(2400) }] });
    assert.equal(calls, 2, "a valid earlier answer must remain valid conversation history");
    await assert.rejects(ask({ ...input, history: [{ role: "assistant", text: "a".repeat(2401) }] }), /Ask a question/);
});

test("graded follow-ups use the full saved label and edition line", async () => {
    const slabLabel = { grader: "PSA", grade: "9", photoIndex: 1, text: "1999 POKEMON GAME MEWTWO-HOLO #10 MINT 9",
        editionLine: "blank", edition: "unlimited", finish: "holo" } as const;
    const ask = createListingChat({ context: async () => ({ criteria: { ...criteria, grader: "PSA", grade: "9" },
        review: { ...report, slabLabel, conditionAssessment: undefined } }), details: async () => details,
        read: async request => {
            assert.deepEqual(JSON.parse(request.prompt).analysis.slabLabel, slabLabel);
            assert.match(request.instructions, /complete saved label transcription/); assert.doesNotMatch(request.instructions, /Never give it a PSA grade/);
            return { answer: "The PSA label shows MINT 9.", photoIndices: [] };
        } });
    await ask({ ...input, question: "What does the label say?" });
});

test("missing and changed listing evidence stop chat before any model call", async () => {
    const read = async () => { throw new Error("Must not call paid AI"); };
    await assert.rejects(createListingChat({ context: async () => null, read })(input), /Review this listing/);
    await assert.rejects(createListingChat({ context: async () => ({ criteria, review: report }), details: async () => ({ ...details, title: "Different copy" }), read })(input), /seller changed/);
});

test("invented photo citations are rejected and private history is bounded", async () => {
    const ask = createListingChat({ context: async () => ({ criteria, review: report }), details: async () => details,
        read: async () => ({ answer: "See an unavailable photo.", photoIndices: [9] }) });
    await assert.rejects(ask(input), /usable evidence/);
    await assert.rejects(ask({ ...input, history: Array.from({ length: 9 }, () => ({ role: "user", text: "A question" })) }), /Ask a question/);
});

test("chat keeps the established photo identity when seller text is wrong", async () => {
    const mislabeled = { ...details, title: "Charizard 4/102 Base Set" };
    const resolvedIdentity = [{ field: "name" as const, value: "Mewtwo", source: "photo" as const, photoIndices: [1],
        evidence: "Readable Mewtwo name on the front.", sellerCorrections: ["Charizard"] }];
    const ask = createListingChat({ details: async () => mislabeled,
        context: async () => ({ criteria, review: { ...report, resolvedIdentity, sourceFingerprint: listingSourceFingerprint(mislabeled) } }),
        read: async request => {
            const body = JSON.parse(request.prompt);
            assert.equal(body.listing.title, mislabeled.title, "retain original seller provenance");
            assert.deepEqual(body.analysis.resolvedIdentity, resolvedIdentity);
            assert.match(request.instructions, /takes precedence over superseded seller text/);
            return { answer: "The front photo establishes Mewtwo; the seller's Charizard title is mistaken.", photoIndices: [1] };
        } });
    assert.deepEqual((await ask({ ...input, question: "Why does the seller title say Charizard?" })).photoIndices, [1]);
});
