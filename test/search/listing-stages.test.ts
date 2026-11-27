import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import type { ConditionAssessment, ListingReview } from "../../shared/listing-review.ts";
import { originalPrinting } from "./printing-fixture.ts";

// This file tests durable receipts in its own file store; never the configured
// application database or spending ledger.
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "pokescout-stage-tests-"));
process.env.POKEMON_FLIPPER_STORAGE = "file";
process.env.POKEMON_FLIPPER_DATA_DIR = temporary;
delete process.env.EBAY_SHIP_TO_ZIP;
const { createListingReviewer, createOfferRefresher, LISTING_IDENTITY_SCHEMA, validateListingReading } = await import("../../server/search/listing-review.ts");
const { publicListingAnalysisBody, readCachedPublicListingAnalysis, StructuredAiResponseError } = await import("../../server/ai/text.ts");
const { writeCache } = await import("../../server/lib/cache.ts");
const { saveReviewContext, readReviewContext } = await import("../../server/search/review-context.ts");
const { parseCardSearch } = await import("../../server/search/card-search.ts");
test.after(() => {
    const target = fs.realpathSync(temporary), parent = fs.realpathSync(os.tmpdir());
    assert.ok(target.startsWith(parent + path.sep) && path.basename(target).startsWith("pokescout-stage-tests-"));
    fs.rmSync(target, { recursive: true, force: true });
});

const details: ListingDetails = { id: "v1|120000000009|0", title: "1999 Mewtwo 10/102 Base Set Unlimited Holo", url: "https://www.ebay.com/itm/120000000009",
    images: [1, 2, 3].map(index => `https://i.ebayimg.com/images/g/stage${index}/s-l1600.jpg`), price: 25, shipping: 4, shippingDestination: null,
    buyingOption: "FIXED_PRICE", bids: 0, endTime: null, seller: { username: "fixture", feedbackPercentage: 99.9, feedbackScore: 100 },
    condition: "Ungraded", cardCondition: null, conditionNotes: [], availability: "ACTIVE",
    aspects: { "Card Name": "Mewtwo", "Card Number": "10/102", Set: "Base Set", "Year Manufactured": "1999" } };
const criteria = parseCardSearch({ name: "Mewtwo", number: "10/102", set: "Base Set", year: 1999, finish: "holo", edition: "unlimited", condition: "any" });
const input = { listingId: details.id, searchId: "b23e726a-0323-442a-bd36-e57d5bed6015", criteria };
const identity = () => ({ observations: [
    { field: "name", value: "Mewtwo", source: "photo", photoIndex: 1, evidence: "Printed name Mewtwo." },
    { field: "number", value: "10/102", source: "photo", photoIndex: 1, evidence: "Printed number 10/102." },
    { field: "language", value: "English", source: "photo", photoIndex: 1, evidence: "Attack text reads Psychic." },
    { field: "finish", value: "holo", source: "title", photoIndex: null, evidence: "Holo" },
    { field: "edition", value: "unlimited", source: "title", photoIndex: null, evidence: "Unlimited" },
], issues: [], unreadableFields: ["set", "year", "grader", "grade"], printingAssessment: originalPrinting() });
const condition = (): ConditionAssessment => ({ condition: "near-mint", grade: 8, confidence: "medium", summary: "Clean front with slight back edge wear.",
    coverage: { front: true, back: true, surface: true }, findings: [
        { area: "front", detail: "Front is clear and intact.", photoIndices: [1], severity: "none-visible" },
        { area: "back", detail: "Back has slight edge whitening.", photoIndices: [2], severity: "minor" },
        { area: "surface", detail: "Angled view shows no major surface damage.", photoIndices: [3], severity: "none-visible" },
    ] });
const base = { ready: async () => {}, details: async () => details, images: async (urls: string[]) => urls.map(url => ({ url, dataUrl: "fixture" })),
    save: async (_search: string, _criteria: unknown, review: ListingReview) => review };

test("initial confirms only identity, and unchanged initial/deep identity shares an exact request body", async () => {
    const accepted = new Map<string, unknown>(), generations = { identity: 0, condition: 0 };
    const reviewer = createListingReviewer({ ...base, read: async request => {
        const stage = JSON.parse(request.prompt).analysisStage as keyof typeof generations;
        assert.equal(request.schemaName, stage === "identity" ? "listing_identity_reading_v2" : "listing_condition_assessment_v1");
        const hash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
        if (accepted.has(hash)) return accepted.get(hash);
        generations[stage]++;
        const output = stage === "identity" ? identity() : { conditionAssessment: condition(), identityConcerns: [] };
        accepted.set(hash, output); return output;
    } });
    const initial = await reviewer(input);
    assert.deepEqual(generations, { identity: 1, condition: 0 });
    assert.equal(initial.reviewStage, "identity"); assert.equal(initial.identityStatus, "confirmed");
    assert.equal(initial.conditionStatus, "not-reviewed"); assert.equal(initial.conditionAssessment?.grade, null);
    assert.equal(initial.eligibleForComparison, false); assert.equal(initial.needsFullReview, true);
    const final = await reviewer({ ...input, mode: "deep" });
    assert.deepEqual(generations, { identity: 1, condition: 1 });
    assert.equal(final.reviewStage, "condition"); assert.equal(final.conditionStatus, "complete"); assert.equal(final.eligibleForComparison, true);
    await reviewer({ ...input, mode: "deep" });
    assert.deepEqual(generations, { identity: 1, condition: 1 });
});

test("new identity schema requires photographed name/number independently of seller metadata", () => {
    assert.ok(LISTING_IDENTITY_SCHEMA.required.includes("photoIdentity"));
    const model = { ...identity(), observations: identity().observations.filter(item => !["name", "number"].includes(item.field)),
        unreadableFields: [...identity().unreadableFields, "name", "number"], photoIdentity: {
            name: { value: "Mewtwo", photoIndex: 1, evidence: 'The printed name reads "Mewtwo".' },
            number: { value: "10/102", photoIndex: 1, evidence: 'The printed collector number reads "10/102".' },
        } };
    const reading = validateListingReading(model, details, 3);
    assert.ok(reading.observations.some(item => item.field === "name" && item.source === "photo"));
    assert.ok(reading.observations.some(item => item.field === "number" && item.source === "photo"));
    assert.equal(reading.unreadableFields?.includes("name"), false);
    const unknown = validateListingReading({ ...model, photoIdentity: { name: { value: null, photoIndex: null, evidence: "The name area is not visible." },
        number: { value: null, photoIndex: null, evidence: "The number area is not visible." } } }, details, 3);
    assert.ok(unknown.unreadableFields?.includes("name")); assert.ok(unknown.unreadableFields?.includes("number"));
});

test("cached legacy identity buys only a bounded front supplement and maps its citations to the original views", async () => {
    const legacy = { ...identity(), observations: identity().observations.filter(item => !["name", "number"].includes(item.field)),
        unreadableFields: [...identity().unreadableFields, "name", "number"], printingAssessment: { ...originalPrinting(), observations: originalPrinting().observations.map(item =>
            ["front-layout", "copyright-line"].includes(item.feature) ? { ...item, photoIndices: [3] } : item) } };
    const before = JSON.stringify(legacy), requested: string[] = [];
    const reviewer = createListingReviewer({ ...base, cachedRead: async request => {
        if (request.schemaName === "listing_identity_reading_v2") return null;
        assert.equal(request.schemaName, "listing_identity_reading_v1"); return { output: legacy };
    }, read: async request => {
        requested.push(request.schemaName);
        assert.equal(request.schemaName, "listing_front_identity_v1", "the accepted identity extraction must not be regenerated");
        const prompt = JSON.parse(request.prompt);
        assert.equal(prompt.listingTitle, ""); assert.deepEqual(prompt.itemSpecifics, {});
        assert.equal(Object.hasOwn(prompt, "criteria"), false); assert.equal(Object.hasOwn(prompt, "identityEvidence"), false);
        assert.ok(request.images.length <= 3);
        return { name: { value: "Mewtwo", photoIndex: 1, evidence: "The front reads Mewtwo." },
            number: { value: "10/102", photoIndex: 1, evidence: "The front number reads 10/102." } };
    } });
    const report = await reviewer(input);
    assert.equal(report.identityStatus, "confirmed"); assert.equal(report.conditionStatus, "not-reviewed");
    assert.equal(report.observations.find(item => item.field === "name" && item.source === "photo")?.photoIndex, 3);
    assert.deepEqual(requested, ["listing_front_identity_v1"]); assert.equal(JSON.stringify(legacy), before);
});

test("a contradictory supplementary front reading blocks condition and a reprint skips the supplement entirely", async () => {
    let reprint = false, calls = 0;
    const reviewer = createListingReviewer({ ...base, cachedRead: async request => {
        if (request.schemaName !== "listing_identity_reading_v1") return null;
        const output = { ...identity(), observations: identity().observations.filter(item => !["name", "number"].includes(item.field)),
            unreadableFields: [...identity().unreadableFields, "name", "number"] };
        if (reprint) output.printingAssessment.observations[0]!.value = "present";
        return { output };
    }, read: async request => {
        calls++; assert.equal(request.schemaName, "listing_front_identity_v1");
        return { name: { value: "Charizard", photoIndex: 1, evidence: "Printed name Charizard." },
            number: { value: "4/102", photoIndex: 1, evidence: "Printed number 4/102." } };
    } });
    assert.equal((await reviewer({ ...input, mode: "deep" })).identityStatus, "conflicting");
    assert.equal(calls, 1, "conflicting front proof must not lead to condition assessment");
    reprint = true;
    assert.equal((await reviewer(input)).identityStatus, "conflicting"); assert.equal(calls, 1);
});

test("wrong seller identity is resolved from clear photos before condition, including catalog release year", async () => {
    const wrongSeller = { ...details, title: "2021 Charizard 4/102 Base Set 2 First Edition Non Holo Japanese PSA 10",
        condition: "Graded", aspects: { "Card Name": "Charizard", "Card Number": "4/102", Set: "Base Set 2", Language: "Japanese", Finish: "non-holo",
            Edition: "first-edition", "Year Manufactured": "2021", "Professional Grader": "PSA", Grade: "10" } };
    const photographic = { ...identity(), observations: [...identity().observations.map(item => item.field === "finish" || item.field === "edition"
        ? { ...item, source: "photo", photoIndex: 1, evidence: `Clearly visible ${item.field}: ${item.value}.` } : item),
        { field: "grader", value: "raw", source: "photo", photoIndex: 1, evidence: "The complete card edges are visible outside any grading slab." }],
        unreadableFields: ["set", "year", "grade"] };
    const stages: string[] = [];
    let saved: { criteria: typeof criteria; review: ListingReview } | null = null;
    const reviewer = createListingReviewer({ ...base, details: async () => wrongSeller,
        save: async (_search, requested, review) => { saved = { criteria: parseCardSearch(requested), review }; return review; }, read: async request => {
        const stage = JSON.parse(request.prompt).analysisStage; stages.push(stage);
        return stage === "condition" ? { conditionAssessment: condition(), identityConcerns: [] } : photographic;
    } });
    const report = await reviewer({ ...input, mode: "deep" });
    assert.deepEqual(stages, ["identity", "condition"]);
    assert.equal(report.identityStatus, "confirmed"); assert.equal(report.conditionStatus, "complete");
    assert.equal(report.eligibleForComparison, true); assert.deepEqual(report.unresolvedFields, []);
    assert.equal(report.resolvedIdentity?.find(item => item.field === "year")?.source, "catalog");
    assert.equal(report.resolvedIdentity?.find(item => item.field === "year")?.value, "1999");
    assert.ok(report.resolvedIdentity?.find(item => item.field === "number")?.sellerCorrections.length);
    assert.ok(report.observations.some(item => item.source === "item-specifics" && item.value === "Charizard" && item.supersededByPhoto));
    assert.equal(report.observations.some(item => item.relation === "conflicts"), false);
    assert.equal(wrongSeller.aspects["Card Name"], "Charizard", "original seller evidence is never rewritten");
    const refreshed = createOfferRefresher({ details: async () => ({ ...wrongSeller, price: 28 }), readSaved: async () => saved,
        save: async (_search, requested, review) => { saved = { criteria: parseCardSearch(requested), review }; return review; } });
    const offer = await refreshed(input);
    assert.equal(offer.offerAvailable, true); assert.deepEqual(offer.reasons, []);
    assert.equal((saved as unknown as { review: ListingReview }).review.eligibleForComparison, true);
    assert.equal(offer.refreshedTerms.total, 32, "fresh money does not reopen corrected seller identity");
});

test("failed initial sampled photos try only untouched seller views before concluding that no images are usable", async () => {
    const many = { ...details, images: Array.from({ length: 9 }, (_, i) => `https://i.ebayimg.com/images/g/fallback${i}/s-l1600.jpg`) };
    const downloads: string[][] = [];
    const reviewer = createListingReviewer({ ...base, details: async () => many, images: async urls => {
        downloads.push(urls);
        return downloads.length === 1 ? [] : urls.map(url => ({ url, dataUrl: "fixture" }));
    }, read: async () => identity() });
    const report = await reviewer(input);
    assert.equal(downloads.length, 2); assert.equal(downloads[0]!.length, 6); assert.equal(downloads[1]!.length, 3);
    assert.equal(downloads[1]!.some(url => downloads[0]!.includes(url)), false);
    assert.equal(report.identityStatus, "confirmed"); assert.equal(report.photoCoverage?.failed, 6);
    assert.equal(report.photoCoverage?.attempted, 9); assert.equal(report.reviewedPhotoCount, 3);
});

test("one distinct stronger full-photo identity task resolves missing proof and its accepted body is reusable for finalists", async () => {
    const many = { ...details, images: Array.from({ length: 9 }, (_, i) => `https://i.ebayimg.com/images/g/escalation${i}/s-l1600.jpg`) };
    const requests: string[] = [], accepted = new Map<string, unknown>();
    const incomplete = { ...identity(), observations: identity().observations.filter(item => item.field !== "name"),
        unreadableFields: [...identity().unreadableFields, "name"], photoIdentity: {
            name: { value: null, photoIndex: 1, evidence: "The ordinary reading did not establish the name." },
            number: { value: "10/102", photoIndex: 1, evidence: "Readable number 10/102." } } };
    const reviewer = createListingReviewer({ ...base, details: async () => many,
        cachedRead: async request => accepted.has(JSON.stringify(request)) ? { output: accepted.get(JSON.stringify(request)) } : null,
        read: async request => {
            const stage = JSON.parse(request.prompt).analysisStage; requests.push(stage);
            if (stage === "identity-escalation") assert.equal(request.images.length, 9);
            const output = stage === "identity" ? incomplete : stage === "condition" ? { conditionAssessment: condition(), identityConcerns: [] } : identity();
            accepted.set(JSON.stringify(request), output); return output;
        } });
    const initial = await reviewer(input);
    assert.equal(initial.identityStatus, "confirmed"); assert.equal(initial.reviewedPhotoCount, 9);
    assert.equal(initial.identityAnalysis, "full-photo-reasoning");
    const final = await reviewer({ ...input, mode: "deep" });
    assert.equal(final.eligibleForComparison, true);
    assert.equal(final.identityAnalysis, "full-photo-reasoning");
    assert.deepEqual(requests, ["identity", "identity-escalation", "condition"], "full finalist reuses the accepted stronger identity instead of buying an ordinary full extraction");
});

test("a stronger supported identity remains authoritative over later ordinary uncertainty of unchanged evidence", async () => {
    const searchId = "e23e726a-0323-442a-bd36-e57d5bed6015";
    const reviewer = createListingReviewer({ ...base, now: () => new Date("2026-11-27T23:00:00.000Z"), read: async () => identity() });
    const confirmed = { ...await reviewer({ ...input, searchId }), identityAnalysis: "full-photo-reasoning" as const };
    await saveReviewContext(searchId, criteria, confirmed);
    const weaker: ListingReview = { ...confirmed, checkedAt: "2026-11-27T23:01:00.000Z", identityAnalysis: "standard",
        identityStatus: "unresolved", printingStatus: "unresolved", reviewStatus: "insufficient-evidence", verdict: "unclear" };
    assert.equal((await saveReviewContext(searchId, criteria, weaker)).identityStatus, "confirmed");
    assert.equal((await readReviewContext(searchId, details.id))?.review.identityAnalysis, "full-photo-reasoning");
    const withCondition: ListingReview = { ...confirmed, checkedAt: "2026-11-27T23:01:10.000Z", identityAnalysis: "standard", reviewStage: "condition",
        conditionStatus: "complete", conditionAssessment: condition(), eligibleForComparison: true };
    const advanced = await saveReviewContext(searchId, criteria, withCondition);
    assert.equal(advanced.reviewStage, "condition", "a valid later condition pass must advance the stronger identity receipt");
    assert.equal(advanced.conditionAssessment?.grade, 8);
    assert.equal(advanced.identityAnalysis, "full-photo-reasoning");
    const differentEdition: ListingReview = { ...withCondition, checkedAt: "2026-11-27T23:01:20.000Z",
        printingAssessment: { ...originalPrinting(), edition: "shadowless" } };
    assert.equal((await saveReviewContext(searchId, criteria, differentEdition)).printingAssessment?.edition, "unlimited",
        "later condition cannot quietly replace the stronger identified edition with a different ordinary reading");
    const conflicting: ListingReview = { ...weaker, checkedAt: "2026-11-27T23:01:30.000Z", verdict: "conflicting-evidence", printingStatus: "conflicting", identityStatus: "conflicting" };
    assert.equal((await saveReviewContext(searchId, criteria, conflicting)).identityStatus, "conflicting");
    await saveReviewContext(searchId, criteria, { ...confirmed, checkedAt: "2026-11-27T23:02:00.000Z", sourceFingerprint: "b".repeat(64) });
    const changed = { ...weaker, checkedAt: "2026-11-27T23:03:00.000Z", sourceFingerprint: "d".repeat(64) };
    assert.equal((await saveReviewContext(searchId, criteria, changed)).identityStatus, "unresolved");
    const slowerStronger = { ...confirmed, checkedAt: "2026-11-27T23:02:30.000Z", sourceFingerprint: changed.sourceFingerprint };
    assert.equal((await saveReviewContext(searchId, criteria, slowerStronger)).identityAnalysis, "full-photo-reasoning",
        "the full-photo pass that started first but finishes last must beat later-started ordinary uncertainty");
});

test("a late stronger identity augments completed condition and cannot clear an existing photo conflict", async () => {
    const searchId = "f23e726a-0323-442a-bd36-e57d5bed6015";
    const reviewer = createListingReviewer({ ...base, now: () => new Date("2026-11-27T23:30:00.000Z"), read: async request =>
        JSON.parse(request.prompt).analysisStage === "identity" ? identity() : { conditionAssessment: condition(), identityConcerns: [] } });
    const completed = await reviewer({ ...input, searchId, mode: "deep" });
    await saveReviewContext(searchId, criteria, completed);
    const slowerStrongIdentity: ListingReview = { ...completed, checkedAt: "2026-11-27T23:29:00.000Z", identityAnalysis: "full-photo-reasoning",
        reviewStage: "identity", conditionStatus: "not-reviewed", conditionAssessment: undefined, eligibleForComparison: false };
    const retained = await saveReviewContext(searchId, criteria, slowerStrongIdentity);
    assert.equal(retained.identityAnalysis, "full-photo-reasoning"); assert.equal(retained.reviewStage, "condition");
    assert.equal(retained.conditionAssessment?.grade, 8); assert.equal(retained.eligibleForComparison, true);
    assert.equal(retained.checkedAt, completed.checkedAt, "the newer condition assessment keeps its timestamp");
    const conflicting: ListingReview = { ...completed, checkedAt: "2026-11-27T23:31:00.000Z", reviewStatus: "insufficient-evidence",
        verdict: "conflicting-evidence", printingStatus: "conflicting", identityStatus: "conflicting", eligibleForComparison: false,
        conditionConcerns: [{ kind: "different-release", photoIndices: [3], evidence: "The close-up clearly shows a different release mark." }] };
    await saveReviewContext(searchId, criteria, conflicting);
    for (const checkedAt of ["2026-11-27T23:29:00.000Z", "2026-11-27T23:32:00.000Z"]) {
        const keptConflict = await saveReviewContext(searchId, criteria, { ...slowerStrongIdentity, checkedAt });
        assert.equal(keptConflict.identityStatus, "conflicting"); assert.equal(keptConflict.eligibleForComparison, false);
    }
});

test("a newer complete condition report with stronger identity keeps its updated grade and findings", async () => {
    const searchId = "a13e726a-0323-442a-bd36-e57d5bed6015";
    const reviewer = createListingReviewer({ ...base, now: () => new Date("2026-11-27T23:40:00.000Z"), read: async request =>
        JSON.parse(request.prompt).analysisStage === "identity" ? identity() : { conditionAssessment: condition(), identityConcerns: [] } });
    const ordinary = await reviewer({ ...input, searchId, mode: "deep" });
    await saveReviewContext(searchId, criteria, ordinary);
    const updatedCondition = { ...condition(), grade: 7, summary: "A full-view assessment identifies additional mild corner wear.", findings: [
        ...condition().findings, { area: "corners" as const, detail: "The back upper corners show mild wear.", photoIndices: [2], severity: "minor" as const },
    ] };
    const updated: ListingReview = { ...ordinary, checkedAt: "2026-11-27T23:41:00.000Z", identityAnalysis: "full-photo-reasoning", conditionAssessment: updatedCondition };
    const saved = await saveReviewContext(searchId, criteria, updated);
    assert.equal(saved.reviewStage, "condition"); assert.equal(saved.identityAnalysis, "full-photo-reasoning");
    assert.equal(saved.checkedAt, updated.checkedAt); assert.equal(saved.conditionAssessment?.grade, 7);
    assert.deepEqual(saved.conditionAssessment?.findings, updatedCondition.findings);
});

test("expanded Base Set guidance reuses accepted earlier full-photo identity rather than buying replacement work", async () => {
    let generated = 0, acceptedLegacy = 0;
    const reviewer = createListingReviewer({ ...base, cachedRead: async request => {
        if (request.schemaName === "listing_identity_escalation_v1" && !request.instructions.includes("PRINTED drop shadow immediately")) {
            acceptedLegacy++; return { output: identity() };
        }
        return null;
    }, read: async request => {
        generated++;
        assert.equal(JSON.parse(request.prompt).analysisStage, "condition", "the earlier stronger identity must remain reusable");
        return { conditionAssessment: condition(), identityConcerns: [] };
    } });
    const report = await reviewer({ ...input, mode: "deep" });
    assert.equal(report.identityAnalysis, "full-photo-reasoning"); assert.equal(report.eligibleForComparison, true);
    assert.equal(acceptedLegacy, 1); assert.equal(generated, 1);
});

test("malformed accepted identity can buy a distinct stronger task, while a valid conflicting photo skips it", async () => {
    const stages: string[] = [];
    const malformed = { ...identity(), observations: [...identity().observations, { field: "grade", value: "9", source: "item-specifics", photoIndex: null, evidence: "Invented slab grade" }] };
    let wrongPhoto = false;
    const reviewer = createListingReviewer({ ...base, read: async request => {
        const stage = JSON.parse(request.prompt).analysisStage; stages.push(stage);
        return stage === "identity" ? wrongPhoto ? { ...malformed, observations: [...malformed.observations,
            { field: "name", value: "Charizard", source: "photo", photoIndex: 1, evidence: "Printed name Charizard." }] } : malformed : identity();
    } });
    assert.equal((await reviewer(input)).identityStatus, "confirmed");
    assert.deepEqual(stages, ["identity", "identity-escalation"]);
    stages.length = 0; wrongPhoto = true;
    assert.equal((await reviewer(input)).identityStatus, "conflicting"); assert.deepEqual(stages, ["identity"]);
});

test("complete visual identity does not buy stronger analysis for seller feedback or availability concerns", async () => {
    for (const override of [{ availability: "UNKNOWN" as const }, { seller: { username: "fixture", feedbackPercentage: 90, feedbackScore: 100 } }]) {
        const stages: string[] = [];
        const reviewer = createListingReviewer({ ...base, details: async () => ({ ...details, ...override }), read: async request => {
            stages.push(JSON.parse(request.prompt).analysisStage); return identity();
        } });
        const report = await reviewer(input);
        assert.equal(report.eligibleForComparison, false); assert.equal(report.printingStatus, "supported");
        assert.deepEqual(report.unresolvedFields, []); assert.deepEqual(stages, ["identity"]);
    }
});

test("accepted incomplete ordinary responses escalate once while incomplete stronger and condition responses stay local", async () => {
    const stages: string[] = [];
    let scenario = "ordinary", saved: ListingReview | null = null;
    const incomplete = { ...identity(), observations: identity().observations.filter(item => item.field !== "language"),
        unreadableFields: [...identity().unreadableFields, "language"] };
    const reviewer = createListingReviewer({ ...base, save: async (_search, _criteria, review) => { saved = review; return review; }, read: async request => {
        const stage = JSON.parse(request.prompt).analysisStage; stages.push(stage);
        if (scenario === "ordinary" && stage === "identity" || scenario === "stronger" && stage === "identity-escalation" || scenario === "condition" && stage === "condition")
            throw new StructuredAiResponseError("Saved accepted response used its output budget before producing usable JSON.");
        return scenario === "stronger" && stage === "identity" ? incomplete : identity();
    } });
    assert.equal((await reviewer(input)).identityStatus, "confirmed"); assert.deepEqual(stages, ["identity", "identity-escalation"]);
    stages.length = 0; scenario = "stronger";
    const failedStronger = await reviewer(input);
    assert.equal(failedStronger.analysisOutcome, "invalid-response"); assert.equal(failedStronger.eligibleForComparison, false);
    assert.equal((saved as unknown as ListingReview).analysisOutcome, "assessed", "accepted partial evidence survives the stronger technical failure");
    assert.deepEqual(stages, ["identity", "identity-escalation"]);
    stages.length = 0; scenario = "condition";
    const failedCondition = await reviewer({ ...input, mode: "deep" });
    assert.equal(failedCondition.analysisOutcome, "invalid-response"); assert.equal(failedCondition.identityStatus, "confirmed");
    assert.equal(failedCondition.conditionStatus, "failed"); assert.equal((saved as unknown as ListingReview).identityStatus, "confirmed");
    assert.deepEqual(stages, ["identity", "condition"]);
});

test("an accepted failed stronger cache entry cannot authorize replacement paid work", async () => {
    let paid = 0, legacy = 0;
    const reviewer = createListingReviewer({ ...base, cachedRead: async request => {
        if (request.schemaName === "listing_identity_escalation_v1") throw new StructuredAiResponseError("Accepted incomplete response retained.");
        legacy++; throw new Error("Do not consult an obsolete legacy record after the stronger accepted result.");
    }, read: async () => { paid++; return identity(); } });
    const report = await reviewer({ ...input, mode: "deep" });
    assert.equal(report.analysisOutcome, "invalid-response"); assert.equal(report.eligibleForComparison, false);
    assert.equal(paid, 0); assert.equal(legacy, 0);
});

test("a real stronger transport failure still propagates rather than pretending the provider accepted it", async () => {
    const failure = new Error("Network connection failed before response acceptance");
    const reviewer = createListingReviewer({ ...base, read: async request => {
        if (JSON.parse(request.prompt).analysisStage === "identity-escalation") throw failure;
        return { ...identity(), observations: identity().observations.filter(item => item.field !== "language"), unreadableFields: [...identity().unreadableFields, "language"] };
    } });
    await assert.rejects(reviewer(input), error => error === failure);
});

test("legacy cache reads are read-only and an unreadable cache cannot authorize replacement analysis", async () => {
    const image = `data:image/jpeg;base64,${Buffer.from([255, 216, 255, 0]).toString("base64")}`;
    const request = { prompt: JSON.stringify({ listingId: details.id, sourceFingerprint: "a".repeat(64), listingTitle: details.title, itemSpecifics: {},
        sellerCondition: "Ungraded", conditionNotes: [], photoOrder: [1], analysisStage: "identity", analysisMode: "initial" }),
        images: [image], instructions: "legacy public identity fixture", schemaName: "listing_identity_reading_v1", schema: {} };
    assert.equal(await readCachedPublicListingAnalysis(request), null);
    const hash = createHash("sha256").update(JSON.stringify(publicListingAnalysisBody(request))).digest("hex");
    await writeCache(`public-listing-analysis:v1:${hash}`, { version: 1, output: identity() });
    assert.deepEqual((await readCachedPublicListingAnalysis(request))?.output, identity());
    let calls = 0;
    const reviewer = createListingReviewer({ ...base, cachedRead: async () => { throw new Error("cache unavailable"); }, read: async () => { calls++; return identity(); } });
    await assert.rejects(reviewer(input), /cache unavailable/); assert.equal(calls, 0);
});

test("conflicting identity stops before condition; concrete condition-stage identity concerns invalidate a prior match", async () => {
    let wrong = true, conditionCalls = 0;
    const reviewer = createListingReviewer({ ...base, read: async request => {
        if (JSON.parse(request.prompt).analysisStage === "identity") {
            const output = identity();
            if (wrong) output.printingAssessment.observations[0]!.value = "present";
            return output;
        }
        conditionCalls++;
        return { conditionAssessment: condition(), identityConcerns: [{ kind: "different-release", photoIndices: [1], evidence: "A visible anniversary logo contradicts the original-release reading." }] };
    } });
    const rejected = await reviewer({ ...input, mode: "deep" });
    assert.equal(rejected.identityStatus, "conflicting"); assert.equal(conditionCalls, 0);
    wrong = false;
    const later = await reviewer({ ...input, mode: "deep" });
    assert.equal(conditionCalls, 1); assert.equal(later.identityStatus, "conflicting"); assert.equal(later.eligibleForComparison, false);
});

test("condition provider/validation failures retain the independently confirmed identity receipt", async () => {
    for (const failure of ["provider", "validation"]) {
        let saved: ListingReview | null = null;
        const reviewer = createListingReviewer({ ...base, save: async (_search, _criteria, review) => { saved = review; return review; }, read: async request => {
            if (JSON.parse(request.prompt).analysisStage === "identity") return identity();
            if (failure === "provider") throw new Error("condition service unavailable");
            return { conditionAssessment: { malformed: true }, identityConcerns: [] };
        } });
        if (failure === "provider") await assert.rejects(reviewer({ ...input, mode: "deep" }), /condition service/);
        else {
            const result = await reviewer({ ...input, mode: "deep" });
            assert.equal(result.analysisOutcome, "invalid-response"); assert.equal(result.identityStatus, "confirmed"); assert.equal(result.conditionStatus, "failed");
        }
        const retained = saved as unknown as ListingReview;
        assert.equal(retained.reviewStage, "identity"); assert.equal(retained.identityStatus, "confirmed"); assert.equal(retained.conditionStatus, "not-reviewed");
    }
});

test("condition cannot erase a stock/substitute-photo concern from the independent identity stage", async () => {
    const reviewer = createListingReviewer({ ...base, read: async request => JSON.parse(request.prompt).analysisStage === "identity"
        ? { ...identity(), issues: ["stock-photo"] } : { conditionAssessment: condition(), identityConcerns: [] } });
    const report = await reviewer({ ...input, mode: "deep" });
    assert.equal(report.identityStatus, "confirmed");
    assert.equal(report.conditionAssessment?.grade, null); assert.equal(report.conditionStatus, "insufficient-evidence");
    assert.equal(report.eligibleForComparison, false);
});

test("a later identity stage cannot downgrade a complete condition receipt, but changed evidence or a conflict can", async () => {
    const reviewer = createListingReviewer({ ...base, now: () => new Date("2026-11-27T22:00:00.000Z"), read: async request =>
        JSON.parse(request.prompt).analysisStage === "identity" ? identity() : { conditionAssessment: condition(), identityConcerns: [] } });
    const complete = await reviewer({ ...input, mode: "deep" });
    await saveReviewContext(input.searchId, criteria, complete);
    const laterIdentity: ListingReview = { ...complete, checkedAt: "2026-11-27T22:01:00.000Z", reviewStage: "identity", conditionStatus: "not-reviewed", eligibleForComparison: false };
    assert.equal((await saveReviewContext(input.searchId, criteria, laterIdentity)).reviewStage, "condition");
    assert.equal((await readReviewContext(input.searchId, details.id))?.review.conditionStatus, "complete");
    const conflict: ListingReview = { ...laterIdentity, verdict: "conflicting-evidence", identityStatus: "conflicting", printingStatus: "conflicting" };
    assert.equal((await saveReviewContext(input.searchId, criteria, conflict)).identityStatus, "conflicting");
    await saveReviewContext(input.searchId, criteria, { ...complete, checkedAt: "2026-11-27T22:02:00.000Z" });
    const changed = { ...laterIdentity, checkedAt: "2026-11-27T22:03:00.000Z", sourceFingerprint: "f".repeat(64) };
    assert.equal((await saveReviewContext(input.searchId, criteria, changed)).reviewStage, "identity");
});
