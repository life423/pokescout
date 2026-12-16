import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import type { ConditionAssessment, ListingReview } from "../../shared/listing-review.ts";
import type { IdentityReceipt } from "../../server/search/identity-receipt.ts";
import { originalPrinting } from "./printing-fixture.ts";

// This file tests durable receipts in its own file store; never the configured
// application database or spending ledger.
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "pokescout-stage-tests-"));
process.env.POKEMON_FLIPPER_STORAGE = "file";
process.env.POKEMON_FLIPPER_DATA_DIR = temporary;
process.env.OPENAI_TEXT_MODEL = "gpt-6-luna";
delete process.env.EBAY_SHIP_TO_ZIP;
const { createListingReviewer, LISTING_IDENTITY_SCHEMA, validateListingReading } = await import("../../server/search/listing-review.ts");
const { publicListingAnalysisBody, readCachedPublicListingAnalysis, runPublicListingAnalysis, StructuredAiResponseError } = await import("../../server/ai/text.ts");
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

function receiptStore() {
    const receipts = new Map<string, IdentityReceipt>();
    return {
        receipt: async (source: string, version: string) => receipts.get(`${source}:${version}`) ?? null,
        saveReceipt: async (value: IdentityReceipt) => { receipts.set(`${value.sourceFingerprint}:${value.analysisVersion}`, value); },
    };
}

function fullOutput(reading: ReturnType<typeof identity> = identity(), assessment: ConditionAssessment = condition(), concerns: NonNullable<ListingReview["conditionConcerns"]> = []) {
    return { identityReading: reading, conditionAssessment: { ...assessment, cgcGrade: 8.5 }, identityConcerns: concerns };
}
function analysisCache(resolve: (request: Parameters<typeof publicListingAnalysisBody>[0]) => unknown = request =>
    request.schemaName === "listing_full_assessment_v2" ? fullOutput() : identity()) {
    const accepted = new Map<string, unknown>();
    const calls: Parameters<typeof publicListingAnalysisBody>[0][] = [];
    return { accepted, calls,
        cachedRead: async (request: Parameters<typeof publicListingAnalysisBody>[0]) => accepted.has(JSON.stringify(request)) ? { output: accepted.get(JSON.stringify(request)) } : null,
        read: async (request: Parameters<typeof publicListingAnalysisBody>[0]) => {
            const key = JSON.stringify(request);
            if (accepted.has(key)) return accepted.get(key);
            calls.push(request); const output = resolve(request); accepted.set(key, output); return output;
        },
    };
}

test("real reviewer lets selected printing supersede a plausible receipt's guessed printing", async () => {
    const wrong = { ...identity(), printingAssessment: { ...originalPrinting(), release: "celebrations" as const,
        observations: originalPrinting().observations.map(item => item.feature === "anniversary-mark"
            ? { ...item, value: "present" as const, evidence: "The lead image appears to show the anniversary mark." } : item) } };
    // A provisionally identified reprint can still be the original in the
    // closer images. Neither client grouping nor saved server receipt is final.
    const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput() : wrong);
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, save: saveReviewContext, readSaved: readReviewContext,
        catalog: async () => ({ status: "matched", truncated: false,
            candidates: [{ id: "celebrations-test", name: "Mewtwo", number: "10/102", set: "Celebrations", finishes: ["holo"], source: "tcgdex" }] }) });
    const local = { ...input, searchId: "f23e726a-0323-442a-bd36-e57d5bed6015", criteria: parseCardSearch({ name: "Mewtwo", condition: "any" }) };
    const initial = await reviewer(local);
    assert.equal(initial.identityTriage, "plausible");
    const full = await reviewer({ ...local, criteria, mode: "deep" });
    assert.equal(cache.calls.length, 2);
    assert.equal(full.identityAnalysis, "full-photo-assessment");
    assert.equal(full.eligibleForComparison, true);
    assert.equal(full.conditionAssessment?.grade, 8);
});

test("fresh identity stops after one clear wrong-card photo without grading or escalation", async () => {
    const many = { ...details, images: Array.from({ length: 9 }, (_, i) => `https://i.ebayimg.com/images/g/wrong${i}/s-l1600.jpg`) };
    const requests: { stage: string; photos: number }[] = [];
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), details: async () => many, read: async request => {
        requests.push({ stage: JSON.parse(request.prompt).analysisStage, photos: request.images.length });
        return { ...identity(), observations: identity().observations.map(item => item.field === "name" ? { ...item, value: "Charizard" } :
            item.field === "number" ? { ...item, value: "4/102" } : item) };
    } });
    const report = await reviewer(input);
    assert.equal(report.verdict, "conflicting-evidence"); assert.equal(report.reviewedPhotoCount, 1);
    assert.deepEqual(requests, [{ stage: "identity", photos: 1 }]);
});


test("changed image bytes require new identity evidence", async () => {
    const many = { ...details, images: Array.from({ length: 9 }, (_, i) => `https://i.ebayimg.com/images/g/remap${i}/s-l1600.jpg`) };
    let revision = "first", calls = 0;
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), details: async () => many,
        images: async urls => urls.map(url => ({ url, dataUrl: `${revision}:${url}` })), read: async request => {
            if (JSON.parse(request.prompt).analysisStage === "condition") return { conditionAssessment: condition(), identityConcerns: [] };
            calls++; return identity();
        } });
    await reviewer(input);
    const first = calls;
    revision = "changed";
    await reviewer(input);
    assert.equal(calls, first + 1, "same CDN URL with changed bytes is not unchanged evidence");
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


test("failed initial sampled photos try only untouched seller views before concluding that no images are usable", async () => {
    const many = { ...details, images: Array.from({ length: 9 }, (_, i) => `https://i.ebayimg.com/images/g/fallback${i}/s-l1600.jpg`) };
    const downloads: string[][] = [];
    const reviewer = createListingReviewer({ ...base, details: async () => many, images: async urls => {
        downloads.push(urls);
        return downloads.length === 1 ? [] : urls.map(url => ({ url, dataUrl: "fixture" }));
    }, read: async () => identity() });
    const report = await reviewer(input);
    assert.equal(downloads.length, 2); assert.equal(downloads[0]!.length, 1); assert.equal(downloads[1]!.length, 8);
    assert.equal(downloads[1]!.some(url => downloads[0]!.includes(url)), false);
    assert.equal(report.identityStatus, "confirmed"); assert.equal(report.photoCoverage?.failed, 1);
    assert.equal(report.photoCoverage?.attempted, 2); assert.equal(report.reviewedPhotoCount, 1); assert.equal(report.photoCoverage?.omitted, 7);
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
    assert.equal((await saveReviewContext(searchId, criteria, conflicting)).identityStatus, "confirmed",
        "A later weak reading of unchanged evidence must not overwrite the stronger assessment");
    await saveReviewContext(searchId, criteria, { ...confirmed, checkedAt: "2026-11-27T23:02:00.000Z", sourceFingerprint: "b".repeat(64) });
    const changed = { ...weaker, checkedAt: "2026-11-27T23:03:00.000Z", sourceFingerprint: "d".repeat(64) };
    assert.equal((await saveReviewContext(searchId, criteria, changed)).identityStatus, "unresolved");
    const slowerStronger = { ...confirmed, checkedAt: "2026-11-27T23:02:30.000Z", sourceFingerprint: changed.sourceFingerprint };
    assert.equal((await saveReviewContext(searchId, criteria, slowerStronger)).identityAnalysis, "full-photo-reasoning",
        "the full-photo pass that started first but finishes last must beat later-started ordinary uncertainty");
});


test("a newer complete condition report with stronger identity keeps its updated grade and findings", async () => {
    const searchId = "c13e726a-0323-442a-bd36-e57d5bed6015";
    const reviewer = createListingReviewer({ ...base, now: () => new Date("2026-11-27T23:40:00.000Z"), read: async request =>
        JSON.parse(request.prompt).analysisStage === "identity" ? identity() : fullOutput() });
    const ordinary = { ...await reviewer({ ...input, searchId, mode: "deep" }), identityAnalysis: "standard" as const };
    assert.equal(ordinary.conditionStatus, "complete");
    await saveReviewContext(searchId, criteria, ordinary);
    const updatedCondition = { ...condition(), grade: 7, cgcGrade: 7.5, summary: "A full-view assessment identifies additional mild corner wear.", findings: [
        ...condition().findings, { area: "corners" as const, detail: "The back upper corners show mild wear.", photoIndices: [2], severity: "minor" as const },
    ] };
    const updated: ListingReview = { ...ordinary, checkedAt: "2026-11-27T23:41:00.000Z", identityAnalysis: "full-photo-assessment", conditionAssessment: updatedCondition };
    const saved = await saveReviewContext(searchId, criteria, updated);
    assert.equal(saved.reviewStage, "condition"); assert.equal(saved.identityAnalysis, "full-photo-assessment");
    assert.equal(saved.checkedAt, updated.checkedAt); assert.equal(saved.conditionAssessment?.grade, 7);
    assert.deepEqual(saved.conditionAssessment?.findings, updatedCondition.findings);
});


test("known seller feedback or availability failures stop before buying identity analysis", async () => {
    for (const override of [{ availability: "UNAVAILABLE" as const }, { seller: { username: "fixture", feedbackPercentage: 90, feedbackScore: 100 } }]) {
        const stages: string[] = [];
        const reviewer = createListingReviewer({ ...base, details: async () => ({ ...details, ...override }), read: async request => {
            stages.push(JSON.parse(request.prompt).analysisStage); return identity();
        } });
        const report = await reviewer(input);
        assert.equal(report.eligibleForComparison, false); assert.equal(report.preflightExcluded, true);
        assert.equal(report.reviewedPhotoCount, 0); assert.deepEqual(stages, []);
    }
});


test("the new photo model reads matching mini receipts without rebuying them", async t => {
    t.mock.method(globalThis, "fetch", () => assert.fail("an accepted photo answer must stay offline"));
    const request = { prompt: JSON.stringify({ listingId: details.id, sourceFingerprint: "f".repeat(64), listingTitle: details.title, itemSpecifics: {},
        sellerCondition: "", conditionNotes: [], photoOrder: [1], analysisStage: "identity", analysisMode: "initial" }),
        images: ["data:image/jpeg;base64,/9j/AA=="], instructions: "unchanged photo instructions", schemaName: "listing_identity_reading_v2", schema: {} };
    const { model, service_tier, prompt_cache_options, ...rest } = publicListingAnalysisBody(request, false);
    assert.equal(model, "gpt-6-luna");
    const old = { model: "gpt-5.4-mini", service_tier, prompt_cache_key: "pokescout:Confirm listing identity", ...rest };
    const hash = createHash("sha256").update(JSON.stringify(old)).digest("hex");
    await writeCache(`public-listing-analysis:v1:${hash}`, { version: 1, output: identity() });
    assert.deepEqual(await runPublicListingAnalysis(request), identity());
    assert.equal(await readCachedPublicListingAnalysis({ ...request, images: ["data:image/jpeg;base64,/9j/AQ=="] }), null);
});

test("saved public analysis reads are read-only", async () => {
    const image = `data:image/jpeg;base64,${Buffer.from([255, 216, 255, 0]).toString("base64")}`;
    const request = { prompt: JSON.stringify({ listingId: details.id, sourceFingerprint: "a".repeat(64), listingTitle: details.title, itemSpecifics: {},
        sellerCondition: "Ungraded", conditionNotes: [], photoOrder: [1], analysisStage: "identity", analysisMode: "initial" }),
        images: [image], instructions: "legacy public identity fixture", schemaName: "listing_identity_reading_v1", schema: {} };
    assert.equal(await readCachedPublicListingAnalysis(request), null);
    const hash = createHash("sha256").update(JSON.stringify(publicListingAnalysisBody(request))).digest("hex");
    await writeCache(`public-listing-analysis:v1:${hash}`, { version: 1, output: identity() });
    assert.deepEqual((await readCachedPublicListingAnalysis(request))?.output, identity());
    assert.deepEqual(await runPublicListingAnalysis(request), identity());
    const newMetadata = { ...request, prompt: JSON.stringify({ ...JSON.parse(request.prompt), sourceFingerprint: "b".repeat(64) }) };
    assert.equal(await readCachedPublicListingAnalysis(newMetadata), null);
    assert.deepEqual(await runPublicListingAnalysis(newMetadata), identity(), "the legacy response now covers the same photos and sanitized inputs");
});


test("authoritative detail preflight excludes unusable listings before photos or AI and preserves full snapshots", async () => {
    const cases: { detail: Partial<ListingDetails>; criteria?: Partial<typeof criteria> }[] = [
        { detail: { seller: { ...details.seller!, feedbackPercentage: 94.9 } } },
        { detail: { itemGroupType: "SELLER_DEFINED_VARIATIONS" } },
        { detail: { buyingOption: "AUCTION" } },
        { detail: {}, criteria: { minPrice: 30 } }, { detail: {}, criteria: { maxPrice: 28 } },
    ];
    for (const fixture of cases) {
        let saved: ListingReview | undefined;
        const reviewer = createListingReviewer({ ...base, details: async () => ({ ...details, ...fixture.detail }),
            images: async () => { throw new Error("Excluded listings must not download analysis photos."); },
            read: async () => { throw new Error("Excluded listings must not buy AI analysis."); },
            save: async (_search, _criteria, review) => { saved = review; return review; } });
        const report = await reviewer({ ...input, criteria: { ...criteria, ...fixture.criteria } });
        assert.equal(report.preflightExcluded, true); assert.equal(report.eligibleForComparison, false);
        assert.equal(report.needsFullReview, false); assert.equal(report.reviewedPhotoCount, 0); assert.deepEqual(report.photos, []);
        assert.equal(saved, report, "the exclusion is saved for resuming the same search");
        assert.deepEqual(report.listingSnapshot?.images, details.images, "the complete seller gallery is independent of the zero-photo AI sample");
        assert.equal(report.listingSnapshot?.detailStatus, "refreshed");
        assert.equal(report.listingSnapshot?.sourceFingerprint, report.sourceFingerprint);
        assert.equal(report.listingSnapshot?.price, report.refreshedTerms?.price);
        assert.equal(report.listingSnapshot?.shipping, report.refreshedTerms?.shipping);
        assert.equal(report.listingSnapshot?.total, report.refreshedTerms?.total);
    }
});


test("missing structured identity and condition still reach photo identification with an authoritative snapshot", async () => {
    let calls = 0;
    const reviewer = createListingReviewer({ ...base, details: async () => ({ ...details, cardCondition: null, aspects: {}, seller: null }), read: async () => { calls++; return identity(); } });
    const report = await reviewer({ ...input, criteria: { ...criteria, condition: "near-mint" } });
    assert.equal(report.preflightExcluded, undefined); assert.equal(report.identityStatus, "confirmed"); assert.equal(calls, 1);
    assert.deepEqual(report.listingSnapshot?.images, details.images); assert.equal(report.listingSnapshot?.seller, null);
    assert.equal(report.listingSnapshot?.title, details.title); assert.equal(report.listingSnapshot?.condition, "Ungraded");
});


test("technical analysis outcomes still return the refreshed listing snapshot", async () => {
    for (const failure of ["photos", "reading"]) {
        const reviewer = createListingReviewer({ ...base, images: async urls => failure === "photos" ? [] : urls.map(url => ({ url, dataUrl: "fixture" })), read: async () => null });
        const report = await reviewer(input);
        assert.equal(report.analysisOutcome, failure === "photos" ? "no-usable-photos" : "invalid-response");
        assert.equal(report.listingSnapshot?.id, details.id); assert.equal(report.listingSnapshot?.detailStatus, "refreshed");
        assert.deepEqual(report.listingSnapshot?.images, details.images); assert.equal(report.listingSnapshot?.total, 29);
    }
});


test("a listing starts identity analysis while another listing's detail request is still pending", { timeout: 2000 }, async () => {
    const otherId = "v1|120000000008|0";
    let releaseOther!: () => void, firstAiStarted!: () => void, otherDetailsFinished = false;
    const otherGate = new Promise<void>(resolve => { releaseOther = resolve; });
    const firstAi = new Promise<void>(resolve => { firstAiStarted = resolve; });
    const reviewer = createListingReviewer({ ...base, details: async id => {
        if (id === otherId) { await otherGate; otherDetailsFinished = true; }
        return { ...details, id };
    }, read: async request => { if (JSON.parse(request.prompt).listingId === details.id) firstAiStarted(); return identity(); } });
    const first = reviewer(input), other = reviewer({ ...input, listingId: otherId });
    try { await firstAi; assert.equal(otherDetailsFinished, false); }
    finally { releaseOther(); }
    const results = await Promise.all([first, other]);
    assert.ok(results.every(report => report.identityStatus === "confirmed"));
});


test("no AI phase sees the seller's condition wording", async () => {
    const worded = { ...details, title: "1999 Mewtwo 10/102 Base Set Unlimited Holo NM Near Mint", cardCondition: "Near mint or better",
        conditionNotes: ["Light whitening on the back"], aspects: { ...details.aspects, "Card Condition": "Near mint or better" },
        images: Array.from({ length: 3 }, (_, i) => `https://i.ebayimg.com/images/g/worded${i}/s-l1600.jpg`) };
    const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput() : identity());
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, details: async () => worded });
    await reviewer(input); await reviewer({ ...input, mode: "screen" });
    assert.ok(cache.calls.length >= 2);
    for (const call of cache.calls) {
        const prompt = JSON.parse(call.prompt);
        assert.equal(prompt.sellerCondition, ""); assert.deepEqual(prompt.conditionNotes, []);
        assert.equal(Object.hasOwn(prompt.itemSpecifics, "Card Condition"), false);
        assert.doesNotMatch(prompt.listingTitle, /\bNM\b|near mint/i);
        assert.match(prompt.listingTitle, /Mewtwo 10\/102 Base Set Unlimited Holo/);
    }
});

test("stage 1 leaves a back-only view plausible; stage 2 identifies and grades the complete gallery in one call", async () => {
    const gallery = { ...details, images: Array.from({ length: 9 }, (_, i) => `https://i.ebayimg.com/images/g/combined${i}/s-l1600.jpg`) };
    const weak = { observations: [], issues: ["unclear-photos"], unreadableFields: ["name", "number", "set", "language", "finish", "edition", "year", "grader", "grade"] };
    const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput() : weak);
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, details: async () => gallery });
    const initial = await reviewer(input);
    assert.equal(initial.identityTriage, "plausible"); assert.equal(initial.identityStatus, "unresolved");
    assert.equal(initial.conditionAssessment?.grade, null); assert.equal(cache.calls.length, 1); assert.equal(cache.calls[0]!.images.length, 1);
    const full = await reviewer({ ...input, mode: "screen" });
    assert.equal(full.mode, "deep"); assert.equal(full.identityAnalysis, "full-photo-assessment");
    assert.equal(full.identityStatus, "confirmed"); assert.equal(full.conditionStatus, "complete"); assert.equal(full.eligibleForComparison, true);
    assert.equal(full.conditionAssessment?.grade, 8); assert.equal(full.conditionAssessment?.cgcGrade, 8.5);
    assert.deepEqual(cache.calls.map(call => [JSON.parse(call.prompt).analysisStage, call.images.length]), [["identity", 1], ["condition", 9]]);
    assert.equal(cache.calls.some(call => /escalation|front_identity|screen_v1/.test(call.schemaName)), false);
});

test("full stage 2 replaces weaker identity assumptions with independently read photo evidence", async () => {
    const localInput = { ...input, searchId: "a83e726a-0323-442a-bd36-e57d5bed6015" };
    const mislabelled = { ...details, title: "1999 Mewtwo 10/102 Base Set Shadowless Holo" };
    const weak = { ...identity(), observations: identity().observations.map(item => item.field === "edition" ? { ...item, value: "shadowless", evidence: "Shadowless" } : item),
        printingAssessment: { ...originalPrinting(), edition: null, observations: originalPrinting().observations.map(item => item.feature === "artwork-shadow" ? { ...item, value: "unreadable", evidence: "Glare hides the printed frame." } : item) } };
    const strong = { ...identity(), observations: identity().observations.map(item => item.field === "edition" ? { ...item, source: "photo", photoIndex: 1, evidence: "The edition-stamp region is clear with no stamp and a printed artwork-frame shadow." } : item) };
    const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput(strong) : weak);
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, details: async () => mislabelled,
        save: saveReviewContext, readSaved: readReviewContext });
    const initial = await reviewer(localInput);
    assert.equal(initial.identityTriage, "plausible"); assert.equal(initial.identityStatus, "unresolved");
    const full = await reviewer({ ...localInput, mode: "deep" });
    assert.equal(full.identityStatus, "confirmed"); assert.equal(full.eligibleForComparison, true);
    assert.equal(full.resolvedIdentity?.find(item => item.field === "edition")?.value, "unlimited");
    assert.equal(full.identityAnalysis, "full-photo-assessment");
    assert.equal(full.observations.some(item => item.field === "edition" && item.value === "shadowless" && !item.supersededByPhoto), false);
    const saved = await readReviewContext(localInput.searchId, details.id);
    assert.equal(saved?.review.identityStatus, "confirmed");
    assert.equal(saved?.review.identityAnalysis, "full-photo-assessment");
    assert.equal(saved?.review.conditionAssessment?.cgcGrade, 8.5);
});

test("the full gallery can reject a card accepted by lightweight triage", async () => {
    const wrong = { ...identity(), observations: identity().observations.map(item => item.field === "name" ? { ...item, value: "Charizard", evidence: "Printed name Charizard." } :
        item.field === "number" ? { ...item, value: "4/102", evidence: "Printed number 4/102." } : item) };
    const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput(wrong) : identity());
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache });
    assert.equal((await reviewer(input)).identityTriage, "plausible");
    const full = await reviewer({ ...input, mode: "deep" });
    assert.equal(full.identityTriage, "rejected"); assert.equal(full.identityStatus, "conflicting"); assert.equal(full.eligibleForComparison, false);
    assert.equal(cache.calls.length, 2);
});

test("an invalid full identity citation cannot hide a validated photographed slab rejection", async () => {
    const local = { ...input, searchId: "a93e726a-0323-442a-bd36-e57d5bed6015" };
    const reading = { ...identity(), observations: [...identity().observations,
        { field: "grader", value: "PSA", source: "photo", photoIndex: 1, evidence: "The visible slab label reads PSA." },
        { field: "grade", value: "9", source: "photo", photoIndex: 1, evidence: "The visible slab label reads MINT 9." },
        { field: "number", value: "999", source: "title", photoIndex: null, evidence: "Holo" },
        { field: "year", value: "1999", source: "photo", photoIndex: 1, evidence: "The slab label reads 1999." },
    ], unreadableFields: ["set"] };
    const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput(reading) : identity());
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, save: saveReviewContext, readSaved: readReviewContext });
    await reviewer(local);
    const rejected = await reviewer({ ...local, mode: "deep" });
    assert.equal(rejected.analysisOutcome, "assessed"); assert.equal(rejected.identityTriage, "rejected");
    assert.equal(rejected.identityStatus, "conflicting"); assert.equal(rejected.eligibleForComparison, false);
    assert.equal(rejected.conditionAssessment?.grade, null); assert.equal(rejected.conditionAssessment?.cgcGrade ?? null, null);
    assert.equal(rejected.observations.some(item => item.value === "999" || item.field === "year" && item.source === "photo"), false);
    assert.equal(rejected.observations.some(item => item.field === "grader" && item.source === "photo" && item.value === "PSA" && item.relation === "conflicts"), true);
    assert.equal((await readReviewContext(local.searchId, details.id))?.review.identityTriage, "rejected");
    assert.equal((await reviewer({ ...local, mode: "deep" })).identityTriage, "rejected");
    assert.equal(cache.calls.length, 2, "accepted invalid output is never repurchased to repair the rejection");
});

test("discarding an unsupported seller claim retains separately valid full-photo assessment", async () => {
    const invalid = { ...identity(), observations: [...identity().observations,
        { field: "number", value: "999", source: "title", photoIndex: null, evidence: "Holo" },
    ] };
    const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput(invalid) : identity());
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache });
    await reviewer(input);
    const rejected = await reviewer({ ...input, mode: "deep" });
    assert.equal(rejected.analysisOutcome, "assessed"); assert.equal(rejected.eligibleForComparison, true);
    assert.equal(rejected.conditionAssessment?.grade, 8); assert.equal(rejected.conditionAssessment?.cgcGrade, 8.5);
    assert.ok(!rejected.observations.some(item => item.value === "999"));
    assert.notEqual(rejected.identityTriage, "rejected"); assert.equal(cache.calls.length, 2);
});

test("both condition modes and repeat searches reuse one target-independent combined assessment", async () => {
    const cache = analysisCache(), receipts = receiptStore();
    const reviewer = createListingReviewer({ ...base, ...receipts, ...cache });
    await reviewer(input);
    const full = await reviewer({ ...input, mode: "screen" });
    const again = await reviewer({ ...input, mode: "deep", criteria: { ...criteria, minPrice: 1, maxPrice: 100 } });
    assert.equal(full.conditionAssessment?.cgcGrade, 8.5); assert.equal(again.conditionStatus, "complete");
    assert.deepEqual(cache.calls.map(call => call.schemaName), ["listing_identity_reading_v2", "listing_full_assessment_v2"]);
    const prompt = JSON.parse(cache.calls[1]!.prompt);
    assert.deepEqual(prompt.identityEvidence, { name: null, number: null, set: null, release: null, edition: null });
    assert.equal(JSON.stringify(prompt).includes("criteria"), false);
});

test("one-photo galleries skip the paid condition check; two or more use only the single combined full call", async () => {
    for (const count of [1, 2, 3]) {
        const cache = analysisCache(request => request.schemaName !== "listing_full_assessment_v2" ? identity() :
            fullOutput(identity(), { ...condition(), findings: condition().findings.map(item => ({ ...item, photoIndices: [Math.min(item.photoIndices[0]!, count)] })) }));
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, details: async () => ({ ...details, images: details.images.slice(0, count) }) });
        await reviewer(input);
        const full = await reviewer({ ...input, mode: "screen" });
        assert.equal(full.mode, "deep"); assert.equal(full.conditionScreening, undefined);
        if (count === 1) {
            // One photo cannot show the back: no paid condition check, no grade, not comparable.
            assert.equal(cache.calls.length, 1); assert.equal(full.conditionAssessment?.grade, null);
            assert.equal(full.eligibleForComparison, false);
            continue;
        }
        assert.equal(cache.calls.length, 2);
        assert.equal(cache.calls[1]!.images.length, count);
    }
});

test("a failed combined response preserves accepted triage and never dispatches an AI repair", async () => {
    for (const failure of ["transport", "invalid", "cancel"]) {
        const local = { ...input, searchId: failure === "transport" ? "a13e726a-0323-442a-bd36-e57d5bed6015" : failure === "invalid" ? "a23e726a-0323-442a-bd36-e57d5bed6015" : "a33e726a-0323-442a-bd36-e57d5bed6015" };
        let calls = 0;
        const controller = new AbortController();
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), save: saveReviewContext, readSaved: readReviewContext, read: async request => {
            calls++;
            if (request.schemaName !== "listing_full_assessment_v2") return identity();
            if (failure === "transport") throw new Error("Provider unavailable");
            if (failure === "cancel") controller.abort();
            return { invalid: true };
        } });
        const initial = await reviewer(local);
        if (failure === "invalid") assert.equal((await reviewer({ ...local, mode: "deep" })).analysisOutcome, "invalid-response");
        else await assert.rejects(reviewer({ ...local, mode: "deep" }, controller.signal));
        const saved = await readReviewContext(local.searchId, details.id);
        assert.equal(saved?.review.identityStatus, initial.identityStatus); assert.equal(saved?.review.conditionAssessment?.grade, null);
        assert.equal(calls, 2);
    }
});

test("full identity survives invalid condition output without inventing a second company grade", async () => {
    const local = { ...input, searchId: "a43e726a-0323-442a-bd36-e57d5bed6015" };
    const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ?
        { identityReading: identity(), conditionAssessment: condition(), identityConcerns: [] } : identity());
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, save: saveReviewContext, readSaved: readReviewContext });
    await reviewer(local);
    const failed = await reviewer({ ...local, mode: "deep" });
    assert.equal(failed.analysisOutcome, "invalid-response"); assert.equal(failed.eligibleForComparison, false);
    assert.equal((await readReviewContext(local.searchId, details.id))?.review.identityAnalysis, "full-photo-assessment");
    assert.equal(failed.conditionAssessment?.cgcGrade ?? null, null); assert.equal(cache.calls.length, 2);
});

test("concrete full-photo concerns invalidate triage and cannot be erased by another unchanged pass", async () => {
    const local = { ...input, searchId: "a53e726a-0323-442a-bd36-e57d5bed6015" };
    const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput(identity(), condition(),
        [{ kind: "multiple-copies", photoIndices: [1, 2], evidence: "The two front photographs show distinct copies with different damage." }]) : identity());
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, save: saveReviewContext, readSaved: readReviewContext });
    await reviewer(local);
    const full = await reviewer({ ...local, mode: "deep" });
    assert.equal(full.identityTriage, "rejected"); assert.equal(full.eligibleForComparison, false);
    const calls = cache.calls.length;
    assert.equal((await reviewer({ ...local, mode: "deep" })).identityTriage, "rejected"); assert.equal(cache.calls.length, calls);
});

test("same-URL changed bytes invalidate a saved full grade, unchanged bytes reuse it, and no identity work is repurchased", async () => {
    const local = { ...input, searchId: "a63e726a-0323-442a-bd36-e57d5bed6015" };
    const cache = analysisCache(), receipts = receiptStore();
    let revision = 1, at = "2026-11-27T23:00:00.000Z";
    const reviewer = createListingReviewer({ ...base, ...receipts, ...cache, save: saveReviewContext, readSaved: readReviewContext,
        now: () => new Date(at), images: async urls => urls.map(url => ({ url, dataUrl: `bytes:${url}:${url === details.images[2] ? revision : 1}` })) });
    await reviewer(local); const full = await reviewer({ ...local, mode: "deep" });
    assert.equal(full.conditionAssessment?.grade, 8);
    const before = cache.calls.length;
    assert.equal((await reviewer(local)).conditionAssessment?.grade, 8); assert.equal(cache.calls.length, before);
    revision = 2; at = "2026-11-27T22:59:59.000Z";
    const changed = await reviewer(local);
    assert.equal(changed.sourceFingerprint, full.sourceFingerprint); assert.equal(changed.conditionAssessment?.grade, null);
    assert.equal((await readReviewContext(local.searchId, details.id))?.review.conditionAssessment?.grade, null);
    assert.equal(cache.calls.filter(call => call.schemaName === "listing_identity_reading_v2").length, 1);
    at = "2026-11-27T23:00:01.000Z";
    assert.equal((await reviewer({ ...local, mode: "deep" })).conditionStatus, "complete");
    assert.equal(cache.calls.filter(call => call.schemaName === "listing_full_assessment_v2").length, 2);
});

test("saved legacy single-grade results stay readable but do not skip the combined full scope", async () => {
    const local = { ...input, searchId: "a73e726a-0323-442a-bd36-e57d5bed6015" };
    const cache = analysisCache(), receipts = receiptStore();
    const reviewer = createListingReviewer({ ...base, ...receipts, ...cache, save: saveReviewContext, readSaved: readReviewContext });
    const initial = await reviewer(local);
    const legacy = { ...initial, mode: "deep" as const, reviewStage: "condition" as const, conditionStatus: "complete" as const,
        reviewStatus: "complete" as const, identityAnalysis: "full-photo-reasoning" as const, conditionAssessment: condition(), eligibleForComparison: true };
    await saveReviewContext(local.searchId, criteria, legacy);
    const full = await reviewer({ ...local, mode: "screen" });
    assert.equal(full.identityAnalysis, "full-photo-assessment"); assert.equal(full.conditionAssessment?.cgcGrade, 8.5);
    assert.equal(cache.calls.filter(call => call.schemaName === "listing_full_assessment_v2").length, 1);
});

test("unknown observed edition cannot become an invalid user search enum", async () => {
    const broad = { ...input, criteria: parseCardSearch({ name: "Mewtwo", condition: "any" }) };
    const photo = { ...identity(), observations: identity().observations.map(item => item.field === "edition" ?
        { ...item, source: "photo", photoIndex: 1, value: "unknown", evidence: "The stamp region cannot be read." } : item),
        printingAssessment: { ...originalPrinting(), edition: null } };
    const reviewer = createListingReviewer({ ...base, read: async () => photo, catalog: async () => ({ status: "matched", truncated: false,
        candidates: [{ id: "base1-10", name: "Mewtwo", number: "10/102", set: "Base Set", finishes: ["holo"], source: "tcgdex" }] }) });
    const report = await reviewer(broad);
    assert.equal(report.identityTriage, "plausible");
    assert.ok(!report.resolvedCriteria || ["any", "unlimited", "first-edition", "shadowless"].includes(report.resolvedCriteria.edition!));
});

test("unrecognized observed finishes use only supported catalog finish or any without weakening user validation", async () => {
    for (const value of ["unknown", "not visible", "unreadable finish"]) {
        for (const finishes of [["holo"], ["holo", "reverse-holo"]] as const) {
            const broad = { ...input, criteria: parseCardSearch({ name: "Mewtwo", condition: "any" }) };
            const photo = { ...identity(), observations: identity().observations.map(item => item.field === "finish" ?
                { ...item, source: "photo", photoIndex: 1, value, evidence: "The finish is not visible at this angle." } : item) };
            const reviewer = createListingReviewer({ ...base, read: async () => photo, catalog: async observed => {
                assert.equal(observed.finish, undefined);
                return { status: "matched", truncated: false, candidates: [{ id: "base1-10", name: "Mewtwo", number: "10/102", set: "Base Set",
                    finishes: [...finishes], source: "tcgdex" }] };
            } });
            const report = await reviewer(broad);
            assert.equal(report.identityTriage, "plausible");
            assert.equal(report.resolvedCriteria?.finish, finishes.length === 1 ? "holo" : "any");
            assert.equal(report.observations.some(item => item.field === "finish" && item.value === value), false);
        }
    }
    assert.throws(() => parseCardSearch({ name: "Mewtwo", finish: "unknown" }), /finish/i);
});

test("combined public scope uses low reasoning and one bounded output budget", () => {
    const image = "data:image/jpeg;base64," + Buffer.from("combined-scope").toString("base64");
    const prompt = { listingId: details.id, sourceFingerprint: "a".repeat(64), listingTitle: details.title, itemSpecifics: {}, sellerCondition: "Ungraded",
        conditionNotes: [], photoOrder: [1], analysisStage: "condition", analysisMode: "deep", identityEvidence: { name: null, number: null, set: null, release: null, edition: null } };
    const body = publicListingAnalysisBody({ prompt: JSON.stringify(prompt), images: [image], instructions: "fixture", schemaName: "listing_full_assessment_v2", schema: {} });
    assert.equal(body.max_output_tokens, 9000); assert.deepEqual(body.reasoning, { effort: "low" });
});


test("seller wear labels and missing shipping never prevent photographic assessment", async () => {
    for (const shipping of [null, 4]) {
        const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput(identity(), {
            ...condition(), confidence: "low", coverage: { front: true, back: true, surface: false },
            findings: condition().findings.map(item => item.area === "surface" ? { ...item, severity: "unassessable", detail: "Glare limits fine surface detail." } : item),
        }) : identity());
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache,
            details: async () => ({ ...details, shipping, cardCondition: "Moderately played", conditionNotes: ["Seller describes wear."] }) });
        const result = await reviewer({ ...input, mode: "deep", criteria: { ...criteria, condition: "near-mint" } });
        assert.equal(result.preflightExcluded, undefined);
        assert.equal(result.conditionStatus, "complete"); assert.equal(result.analysisOutcome, "assessed");
        assert.equal(result.conditionAssessment?.condition, "near-mint"); assert.equal(result.conditionAssessment?.confidence, "low");
        assert.equal(result.conditionAssessment?.grade, 8); assert.equal(result.conditionAssessment?.cgcGrade, 8.5);
        assert.equal(result.refreshedTerms?.total, shipping === null ? null : 29);
        assert.equal(result.listingSnapshot?.condition, "Moderately played");
        assert.equal(result.eligibleForComparison, shipping !== null);
    }
});


test("unknown availability preserves the photographic assessment without inventing a current offer", async () => {
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...analysisCache(), details: async () => ({ ...details, availability: "UNKNOWN" }) });
    const result = await reviewer({ ...input, mode: "deep" });
    assert.equal(result.preflightExcluded, undefined);
    assert.equal(result.conditionAssessment?.grade, 8);
    assert.equal(result.conditionStatus, "complete");
    assert.equal(result.eligibleForComparison, false);
    assert.equal(result.refreshedTerms?.availability, "UNKNOWN");
});

test("verify mode keeps the stricter of two grades and refuses an ungraded copy", async () => {
    const strict = { ...condition(), condition: "lightly-played", grade: 5, cgcGrade: 5 };
    const kind = { ...condition(), condition: "mint", grade: 10, cgcGrade: 10 };
    for (const [second, expected, searchId] of [[strict, 5, "b13e726a-0323-442a-bd36-e57d5bed6015"], [kind, 8, "b23e726a-0323-442a-bd36-e57d5bed6015"]] as const) {
        const local = { ...input, searchId };
        const cache = analysisCache(request => request.schemaName !== "listing_full_assessment_v2" ? identity() :
            JSON.parse(request.prompt).analysisMode === "verify" ? fullOutput(identity(), second) : fullOutput());
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, save: saveReviewContext, readSaved: readReviewContext });
        await reviewer(local); assert.equal((await reviewer({ ...local, mode: "deep" })).conditionAssessment?.grade, 8);
        const checked = await reviewer({ ...local, mode: "verify" });
        assert.equal(checked.conditionAssessment?.grade, expected);
        assert.equal((await readReviewContext(searchId, details.id))?.review.conditionAssessment?.grade, expected);
        assert.equal(cache.calls.filter(call => JSON.parse(call.prompt).analysisMode === "verify").length, 1);
    }
    const ungraded = createListingReviewer({ ...base, ...receiptStore(), ...analysisCache(), save: saveReviewContext, readSaved: readReviewContext });
    await assert.rejects(ungraded({ ...input, searchId: "b33e726a-0323-442a-bd36-e57d5bed6015", mode: "verify" }), /Grade this copy/);
});
