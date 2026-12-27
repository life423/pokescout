import { anyCondition } from "../../shared/deals.ts";
import { DEFAULT_SHIPPING_ZIP } from "../../shared/shipping-zip.ts";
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
const { createStrongGrader } = await import("../../server/search/strong-grade.ts");
const { publicListingAnalysisBody, runPublicListingAnalysis, StructuredAiResponseError } = await import("../../server/ai/text.ts");
const { writeCache } = await import("../../server/lib/cache.ts");
const { saveReviewContext, readReviewContext } = await import("../../server/search/review-context.ts");
const { parseCardSearch } = await import("../../server/search/card-search.ts");
test.after(() => {
    const target = fs.realpathSync(temporary), parent = fs.realpathSync(os.tmpdir());
    assert.ok(target.startsWith(parent + path.sep) && path.basename(target).startsWith("pokescout-stage-tests-"));
    fs.rmSync(target, { recursive: true, force: true });
});

const details: ListingDetails = { id: "v1|120000000009|0", title: "1999 Mewtwo 10/102 Base Set Unlimited Holo", url: "https://www.ebay.com/itm/120000000009",
    images: [1, 2, 3].map(index => `https://i.ebayimg.com/images/g/stage${index}/s-l1600.jpg`), price: 25, shipping: 4, shippingDestination: DEFAULT_SHIPPING_ZIP,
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
    return { identityReading: reading, conditionAssessment: { cgcGrade: 8.5, ...assessment }, identityConcerns: concerns };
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


test("a saved check without a grade gives way to a cautious one, but not to a repeat of itself", async () => {
    const searchId = "f13e726a-0323-442a-bd36-e57d5bed6015";
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), now: () => new Date("2026-11-27T23:00:00.000Z"), read: async () => identity() });
    const open: ListingReview = { ...await reviewer({ ...input, searchId }), identityAnalysis: "full-photo-assessment", reviewStage: "condition", mode: "deep", gradeOpen: true,
        conditionStatus: "insufficient-evidence", reviewStatus: "insufficient-evidence", eligibleForComparison: false, conditionAssessment: { ...condition(), condition: null, grade: null, confidence: "low" } };
    await saveReviewContext(searchId, criteria, open);
    const graded: ListingReview = { ...open, gradeOpen: undefined, strongGrade: true, cautiousGrade: true, conditionStatus: "complete", reviewStatus: "complete", eligibleForComparison: true,
        conditionAssessment: { ...condition(), condition: "moderately-played", grade: 4, cgcGrade: 4, summary: "Counted as moderately played, the best condition its photos prove.", confidence: "medium" } };
    const saved = await saveReviewContext(searchId, criteria, graded);
    assert.deepEqual([saved.conditionAssessment?.grade, saved.cautiousGrade, saved.eligibleForComparison], [4, true, true]);
    assert.equal((await readReviewContext(searchId, details.id))?.review.conditionAssessment?.grade, 4);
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
});

test("a saved public answer is reused without a provider call, whatever the source fingerprint", async t => {
    t.mock.method(globalThis, "fetch", () => assert.fail("an accepted photo answer must stay offline"));
    const image = `data:image/jpeg;base64,${Buffer.from([255, 216, 255, 0]).toString("base64")}`;
    const request = { prompt: JSON.stringify({ listingId: details.id, sourceFingerprint: "a".repeat(64), listingTitle: details.title, itemSpecifics: {},
        sellerCondition: "Ungraded", conditionNotes: [], photoOrder: [1], analysisStage: "identity", analysisMode: "initial" }),
        images: [image], instructions: "public identity fixture", schemaName: "listing_identity_reading_v2", schema: {} };
    const hash = createHash("sha256").update(JSON.stringify(publicListingAnalysisBody(request, false))).digest("hex");
    await writeCache(`public-listing-analysis:v1:${hash}`, { version: 1, output: identity() });
    assert.deepEqual(await runPublicListingAnalysis(request), identity());
    const newMetadata = { ...request, prompt: JSON.stringify({ ...JSON.parse(request.prompt), sourceFingerprint: "b".repeat(64) }) };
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
    await reviewer(input); await reviewer({ ...input, mode: "deep" });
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
    const full = await reviewer({ ...input, mode: "deep" });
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

test("the full look keeps a finish cited on the original thumbnail only while the same photo is verifiable", async () => {
    for (const thumbnail of ["unchanged", "replaced", "unavailable"]) {
        const first = identity();
        first.observations.push({ field: "finish", value: "holo", source: "photo", photoIndex: 1, evidence: "Foil stars in the illustration." });
        const full = identity();
        full.observations = full.observations.filter(item => item.field !== "finish");
        full.unreadableFields.push("finish");
        const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput(full) : first);
        let initial = true;
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache,
            images: async (urls, _signal, options) => {
                if (options?.rendition === 500) {
                    if (!initial && thumbnail === "unavailable") return [];
                    return urls.map(url => ({ url: url.replace("s-l1600", "s-l500"), dataUrl: initial || thumbnail === "unchanged" ? "first photo" : "changed photo" }));
                }
                return [...urls].reverse().map(url => ({ url, dataUrl: "large " + url }));
            } });
        await reviewer(input);
        initial = false;
        const reviewed = await reviewer({ ...input, mode: "deep" });
        const finish = reviewed.observations.find(item => item.source === "photo" && item.field === "finish");
        assert.equal(finish?.photoIndex, thumbnail === "unchanged" ? details.images.length : undefined);
        assert.equal(cache.calls.length, 2);
    }
});

test("Find checks an apparent foil against the photographed plain printing before rejecting it", async () => {
    const set = "Fossil", name = "Raichu", number = "29/62";
    const target = parseCardSearch({ name, set, number, finish: "non-holo" });
    const offer = { ...details, title: "Raichu 29/62 Fossil", aspects: { Set: set } };
    const printing = { ...originalPrinting(), release: "other", observations: [
        { feature: "anniversary-mark", value: "absent", photoIndices: [1], evidence: "No Pikachu anniversary logo on the front." },
        { feature: "expansion-symbol", value: "present", photoIndices: [1], evidence: "Fossil symbol next to the printed number." },
        { feature: "edition-stamp", value: "absent", photoIndices: [1], evidence: "The visible area for the 1st Edition stamp is blank." },
        { feature: "variant-stamp", value: "absent", photoIndices: [1], evidence: "The artwork and border have no extra stamp." },
    ] };
    const photo = { ...identity(), printingAssessment: printing, unreadableFields: ["year", "grade", "edition"],
        observations: [["name", name], ["number", number], ["language", "English"], ["finish", "holo"], ["grader", "raw"]]
            .map(([field, value]) => ({ field, value, source: "photo", photoIndex: 1, evidence: field === "finish" ? "Reflective illustration" : value })) };
    const exact = { name, number, set, year: 1999, catalogId: "base3-29", finishes: ["non-holo"],
        exclusiveFinish: "non-holo", sourceUrl: "https://api.tcgdex.net/v2/en/cards/base3-29" };
    for (const [record, shouldPass] of [[exact, true], [{ ...exact, number: "14/62" }, false],
        [{ ...exact, finishes: ["holo", "non-holo"] }, false], [{ ...exact, set: "Jungle" }, false],
        [{ ...exact, exclusiveFinish: undefined }, false], [{ ...exact, sourceUrl: "https://api.pkmnprices.com/v1/cards/1" }, false]] as const) {
        const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput(photo) : photo);
        const reviewer = createListingReviewer({ ...base, ...cache, ...receiptStore(), details: async () => offer,
            finishPrinting: async (observedName, observedNumber) => {
                assert.deepEqual([observedName, observedNumber], [name, number]);
                return record;
            } });
        const first = await reviewer({ ...input, criteria: target });
        assert.equal(first.identityTriage, shouldPass ? "plausible" : "rejected");
        if (shouldPass) {
            const full = await reviewer({ ...input, criteria: target, mode: "deep" });
            assert.equal(full.eligibleForComparison, true, full.warnings.join(" | "));
            assert.equal(full.resolvedIdentity?.find(f => f.field === "finish")?.source, "catalog");
            assert.ok(full.observations.some(o => o.field === "finish" && o.value === "holo" && o.supersededByCatalog));
            assert.equal(full.conditionAssessment?.grade, 8);
            const broad = await reviewer({ ...input, searchId: "ba3e726a-0323-442a-bd36-e57d5bed6015", criteria: parseCardSearch({ name }) });
            assert.equal(broad.identifiedCard?.number, number);
            assert.equal(broad.resolvedCriteria?.finish, "non-holo", broad.warnings.join(" | "));
        }
    }
    const twoSets = structuredClone(photo);
    twoSets.printingAssessment.observations.push({ feature: "expansion-symbol", value: "present", photoIndices: [2], evidence: "Jungle symbol on another card front." });
    const mixed = createListingReviewer({ ...base, ...analysisCache(() => twoSets), ...receiptStore(), details: async () => offer, finishPrinting: async () => exact as any });
    assert.equal((await mixed({ ...input, criteria: target })).identityTriage, "rejected");
    // The same gallery stays out when the finish couldn't be read, or when one note covers both photos.
    const review = async (symbols: { photoIndices: number[]; evidence: string }[], finish: boolean) => {
        const value = structuredClone(photo);
        if (!finish) value.observations = value.observations.filter(item => item.field !== "finish");
        value.printingAssessment.observations = [...value.printingAssessment.observations.filter(item => item.feature !== "expansion-symbol"),
            ...symbols.map(item => ({ feature: "expansion-symbol", value: "present", ...item }))];
        const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput(value) : value);
        const reviewer = createListingReviewer({ ...base, ...cache, ...receiptStore(), details: async () => offer, finishPrinting: async () => exact as any });
        await reviewer({ ...input, criteria: target });
        return (await reviewer({ ...input, criteria: target, mode: "deep" })).resolvedIdentity?.some(item => item.field === "finish" && item.source === "catalog") ?? false;
    };
    const fossil = { photoIndices: [1], evidence: "Fossil symbol next to the printed number." };
    assert.equal(await review([fossil], false), true);
    assert.equal(await review([fossil, { photoIndices: [2], evidence: "Jungle symbol on another card front." }], false), false);
    assert.equal(await review([{ photoIndices: [1, 2], evidence: "Photo 1 shows the Fossil claw; photo 2 shows a Jungle flower." }], true), false);
    assert.equal(await review([fossil, { photoIndices: [2], evidence: "A small symbol beside the number." }], false), true, "an unnamed symbol is not another set");
});

test("a holo read as a reverse holo gets a separate look at its foil before it is ruled out", async () => {
    // Charizard 6/165, December 25: a real holo was read as the reverse holo and removed.
    const run = async (seen: "holo" | "reverse-holo" | null, { title = "Charizard 6/165 Holo Expedition eSeries Pokemon", finishes = ["holo", "reverse-holo"], read = "reverse-holo", finish = "holo" as "holo" | "reverse-holo", name = "Charizard", number = "6/165", set = "Expedition Base Set", printed = number } = {}) => {
        const looked: string[] = [], offer = { ...details, title, aspects: { Set: set } };
        const photo = { ...identity(), unreadableFields: ["year", "grade", "edition"], printingAssessment: { ...originalPrinting(), release: "other", observations: [
            { feature: "anniversary-mark", value: "absent", photoIndices: [1], evidence: "No anniversary logo." }] },
            observations: [["name", name], ["number", printed], ["language", "English"], ["finish", read], ["grader", "raw"]]
                .map(([field, value]) => ({ field, value, source: "photo", photoIndex: 1, evidence: field === "finish" ? "Foil visible on the card" : value })) };
        const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput(photo) : photo);
        const reviewer = createListingReviewer({ ...base, ...cache, ...receiptStore(), details: async () => offer, finishPrinting: async () => ({ name, number, set, catalogId: "ecard1-6", finishes }) as any,
            foil: async url => { looked.push(url); return seen; } });
        const target = parseCardSearch({ name, set, number, finish });
        const first = await reviewer({ ...input, criteria: target }), full = first.identityTriage === "plausible" ? await reviewer({ ...input, criteria: target, mode: "deep" }) : null;
        return { looked: looked.length > 0, kept: full?.identityTriage === "plausible" };
    };
    assert.deepEqual(await run("holo"), { looked: true, kept: true });
    assert.deepEqual(await run("reverse-holo"), { looked: true, kept: false });
    assert.deepEqual(await run(null), { looked: true, kept: false }, "an unclear photo leaves the first reading");
    assert.deepEqual(await run("holo", { title: "Charizard 6/165 Reverse Holo Expedition" }), { looked: false, kept: false }, "the seller and the photo agree");
    assert.deepEqual(await run("holo", { finishes: ["holo"] }), { looked: false, kept: false });
    // Rayquaza ex 97/97, December 25: foil in the artwork and the border of every copy, read as a reverse holo.
    const ex = { name: "Rayquaza ex", number: "97/97", set: "Dragon", title: "Rayquaza ex 97/97 EX Dragon", finishes: ["holo", "non-holo"] };
    assert.deepEqual(await run(null, ex), { looked: false, kept: true });
    assert.deepEqual(await run(null, { ...ex, finishes: ["holo", "reverse-holo"] }), { looked: false, kept: false }, "both foils of an EX set are in the artwork");
    assert.deepEqual(await run("holo", { printed: "39/165" }), { looked: false, kept: false }, "another card needs no look");
    assert.deepEqual(await run("reverse-holo", { read: "holo", finish: "reverse-holo", title: "Charizard 6/165 Expedition" }), { looked: true, kept: true });
});

test("a first look's misread number or unclear foil goes to the full check instead of ruling the copy out", async () => {
    // Alakazam 1/110, December 25: two holos were read as reverse holos from one small photo, one of them also as 3/110.
    const name = "Alakazam", number = "1/110", set = "Legendary Collection", target = parseCardSearch({ name, set, number, finish: "holo" });
    const run = async (first: [string, string], full: [string, string], { seen = null as "holo" | "reverse-holo" | null, title = "Alakazam Holo Pokemon Legendary Collection #1 2002", twin = false, closer = full } = {}) => {
        let checks = 0;
        const reading = ([printed, finish]: [string, string]): any => ({ ...identity(), unreadableFields: ["year", "grade", "edition"], printingAssessment: { ...originalPrinting(), release: "other", observations: [
            ["anniversary-mark", "absent", "No Pikachu logo"], ["expansion-symbol", "present", "Legendary Collection symbol"], ["variant-stamp", "absent", "No extra stamp."]].map(([feature, value, evidence]) => ({ feature, value, photoIndices: [1], evidence })) },
            observations: [["name", name], ["number", printed], ["language", "English"], ["finish", finish], ["grader", "raw"]].map(([field, value]) => ({ field, value, source: "photo", photoIndex: 1, evidence: field === "finish" ? "Foil pattern across the card" : value })) });
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), details: async () => ({ ...details, title, aspects: {} }), foil: async () => seen, page: async () => null,
            read: async request => request.schemaName === "listing_full_assessment_v2" ? fullOutput(reading(checks++ ? closer : full)) : reading(first),
            finishPrinting: async (_name: string, asked: string) => asked === number || twin ? { name, number: asked, set, catalogId: "lc-1", finishes: ["holo", "reverse-holo"] } as any : undefined });
        const small = await reviewer({ ...input, criteria: target });
        return small.identityTriage === "plausible" ? (await reviewer({ ...input, criteria: target, mode: "deep" })).identityTriage : "first look";
    };
    assert.equal(await run([number, "reverse-holo"], [number, "holo"]), "plausible");
    assert.equal(await run(["3/110", "reverse-holo"], [number, "holo"]), "plausible");
    assert.equal(await run(["3/110", "holo"], ["3/110", "holo"]), "rejected", "the full check reads the same number");
    // Mewtwo ex 101/109, December 26: read right at first, then as 10/109. A closer look reads the number again.
    assert.equal(await run([number, "holo"], ["3/110", "holo"], { closer: [number, "holo"] }), "plausible", "the first look had read the right one");
    assert.equal(await run([number, "holo"], ["3/110", "holo"]), "rejected", "the closer look reads the other number too");
    assert.equal(await run([number, "holo"], ["3/110", "holo"], { twin: true, closer: [number, "holo"] }), "rejected", "the name has a card with that number");
    assert.equal(await run([number, "reverse-holo"], [number, "reverse-holo"]), "rejected", "the full check reads the same foil");
    assert.equal(await run([number, "reverse-holo"], [number, "holo"], { seen: "reverse-holo" }), "first look");
    assert.equal(await run(["3/110", "holo"], [number, "holo"], { twin: true }), "first look", "the name has a card with that number");
    assert.equal(await run(["3/110", "holo"], [number, "holo"], { title: "Alakazam 3/110 Legendary Collection" }), "first look", "the seller names that number");
    assert.equal(await run(["1/102", "holo"], [number, "holo"]), "first look", "another set's total");
});

test("a full look that loses sight of the foil doesn't rule out a card printed only as a holo", async () => {
    // Dark Gengar 6/105, December 24: the first look saw its foil, the full one called it non-holo.
    const name = "Dark Gengar", number = "6/105", set = "Neo Destiny", offer = { ...details, title: "Dark Gengar 6/105 Neo Destiny", aspects: { Set: set } };
    const reading = (finish: string): any => ({ ...identity(), unreadableFields: ["year", "grade", "edition"], printingAssessment: { ...originalPrinting(), release: "other", observations: [
        ["anniversary-mark", "absent", "No Pikachu anniversary logo on the front."], ["expansion-symbol", "present", "A small star symbol by the number."],
        ["edition-stamp", "absent", "The stamp area is blank."], ["variant-stamp", "absent", "No extra stamp."]].map(([feature, value, evidence]) => ({ feature, value, photoIndices: [1], evidence })) },
        observations: [["name", name], ["number", number], ["language", "English"], ["finish", finish], ["grader", "raw"]]
            .map(([field, value]) => ({ field, value, source: "photo", photoIndex: 1, evidence: field === "finish" ? value === "holo" ? "Reflective illustration" : "Flat illustration" : value })) });
    for (const [first, full, only, kept] of [["holo", "non-holo", "holo", true], ["non-holo", "holo", "non-holo", false]] as const) {
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput(reading(full)) : reading(first)), details: async () => offer,
            finishPrinting: async () => ({ name, number, set, year: 2002, catalogId: "neo4-6", finishes: [only], exclusiveFinish: only, sourceUrl: "https://api.tcgdex.net/v2/en/cards/neo4-6" }) as any });
        const local = { ...input, criteria: parseCardSearch({ name, set, number, finish: only }) };
        await reviewer(local);
        assert.equal((await reviewer({ ...local, mode: "deep" })).eligibleForComparison, kept, `${first} then ${full}`);
    }
});

test("a finish the catalog overruled in the first look doesn't come back to rule the copy out", async () => {
    // Nidoqueen 23/64, December 25: the first look saw foil on a card sold only without it. The full check read neither the finish nor the
    // set symbol, so the foil was carried over with nothing left to overrule it.
    const name = "Nidoqueen", number = "23/64", set = "Jungle", offer = { ...details, title: "Jungle #23/64 Nidoqueen (23) LP/EX", aspects: {} };
    const reading = (finish: string | null, clear: boolean): any => ({ ...identity(), unreadableFields: ["year", "grade", ...(finish ? [] : ["finish"]), "edition"],
        printingAssessment: { release: clear ? "other" : "unknown", edition: null, confidence: clear ? "medium" : "low", observations: [["anniversary-mark", "absent", "No anniversary logo."],
            ["expansion-symbol", clear ? "present" : "unreadable", clear ? "Jungle set symbol at lower right" : "The symbol is not clear."], ["edition-stamp", clear ? "absent" : "unreadable", "Area below the artwork."],
            ["variant-stamp", "absent", "No extra stamp."]].map(([feature, value, evidence]) => ({ feature, value, photoIndices: [1], evidence })) },
        observations: [...[["name", name], ["number", number], ["language", "English"], ["grader", "raw"], ...(finish ? [["finish", finish]] : [])]
            .map(([field, value]) => ({ field, value, source: "photo", photoIndex: 1, evidence: field === "finish" ? "Holofoil in illustration" : value })),
            { field: "set", value: set, source: "title", photoIndex: null, evidence: "Jungle #23/64" }] });
    for (const [only, kept] of [["non-holo", true], [undefined, false]] as const) {
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), page: async () => null, details: async () => offer,
            read: async request => request.schemaName !== "listing_full_assessment_v2" ? reading("holo", true) : fullOutput(reading(null, false)),
            finishPrinting: async () => ({ name, number, set, year: 1999, catalogId: "base2-23", finishes: only ? [only] : ["holo", "non-holo"], exclusiveFinish: only, sourceUrl: "https://api.tcgdex.net/v2/en/cards/base2-23" }) as any });
        const local = { ...input, criteria: parseCardSearch({ name, set, number, finish: "non-holo", edition: "unlimited" }) };
        assert.equal((await reviewer(local)).identityTriage, only ? "plausible" : "rejected");
        const checked = await reviewer({ ...local, mode: "deep" });
        // Kept means still open: what the photos left unread is looked at again.
        assert.deepEqual([checked.identityTriage, checked.unsettled?.question, checked.unsettled?.closerLook], kept ? ["plausible", "printing", true] : ["rejected", undefined, undefined]);
    }
});

test("an edition in the seller's Finish field doesn't bring back a foil the catalog overruled", async () => {
    // Pidgeot 24/64, December 25: kept through both checks, then ruled out when the seller's full page, opened for the delivery cost, said "Finish: Unlimited".
    const name = "Pidgeot", number = "24/64", set = "Jungle";
    const reading: any = { ...identity(), unreadableFields: ["year", "grade"], printingAssessment: { release: "other", edition: "unlimited", confidence: "high", observations: [["anniversary-mark", "absent", "No Pikachu logo"],
        ["expansion-symbol", "present", "Jungle symbol at lower right of artwork"], ["edition-stamp", "absent", "No stamp below artwork"], ["variant-stamp", "absent", "No extra stamp."]].map(([feature, value, evidence]) => ({ feature, value, photoIndices: [1], evidence })) },
        observations: [...[["name", name], ["number", number], ["language", "English"], ["finish", "holo"]].map(([field, value]) => ({ field, value, source: "photo", photoIndex: 1, evidence: field === "finish" ? "Holofoil star pattern in artwork" : value })),
            { field: "set", value: set, source: "title", photoIndex: null, evidence: set }] };
    for (const [finish, kept] of [["Unlimited", true], ["Regular", true], ["Holo", false]] as const) {
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...analysisCache(() => reading), details: async () => ({ ...details, title: "Pidgeot (24) Unlimited Rare Jungle 24/64 MP", aspects: { Set: set, Finish: finish } }),
            finishPrinting: async () => ({ name, number, set, year: 1999, catalogId: "base2-24", finishes: ["non-holo"], exclusiveFinish: "non-holo", sourceUrl: "https://api.tcgdex.net/v2/en/cards/base2-24" }) as any });
        const first = await reviewer({ ...input, criteria: parseCardSearch({ name, set, number, finish: "non-holo", edition: "unlimited" }) });
        assert.deepEqual([first.identityTriage, first.verdict], kept ? ["plausible", "likely-match"] : ["rejected", "conflicting-evidence"], finish);
    }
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
    const full = await reviewer({ ...input, mode: "deep" });
    const again = await reviewer({ ...input, mode: "deep", criteria: { ...criteria, minPrice: 1, maxPrice: 100 } });
    assert.equal(full.conditionAssessment?.cgcGrade, 8.5); assert.equal(again.conditionStatus, "complete");
    assert.deepEqual(cache.calls.map(call => call.schemaName), ["listing_identity_reading_v2", "listing_full_assessment_v2"]);
    const prompt = JSON.parse(cache.calls[1]!.prompt);
    assert.deepEqual(prompt.identityEvidence, { name: null, number: null, set: null, release: null, edition: null });
    assert.equal(JSON.stringify(prompt).includes("criteria"), false);
});

test("an exact raw Buy It Now copy with one photo is checked like any other and counts as heavily played", async () => {
    // Nidoqueen 23/64, December 25: four of these were left out unseen because "a condition check needs two views".
    const summary = { ...details, fromSearchSummary: true, images: details.images.slice(0, 1) }, front = condition();
    const seen = { ...identity(), printingAssessment: { ...originalPrinting(), observations: [...originalPrinting().observations,
        { feature: "variant-stamp", value: "absent", photoIndices: [1], evidence: "The artwork and border have no extra stamp." }] } } as ReturnType<typeof identity>;
    const cache = analysisCache(request => request.schemaName !== "listing_full_assessment_v2" ? seen :
        fullOutput(seen, { ...front, condition: null, grade: null, cgcGrade: null, coverage: { ...front.coverage, back: false },
            findings: front.findings.filter(item => item.area !== "back").map(item => ({ ...item, photoIndices: [1] })) }));
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, details: async () => summary });
    const first = await reviewer(input);
    assert.deepEqual([first.preflightExcluded, first.identityTriage, first.needsFullReview], [undefined, "plausible", true]);
    const full = await reviewer({ ...input, mode: "deep" });
    assert.deepEqual([full.gradeOpen, full.conditionAssessment?.grade, full.eligibleForComparison], [true, null, false]);
    assert.equal(cache.calls.length, 2, "no closer look: there is no other photo");
    const kept = await createStrongGrader({ read: async () => ({ criteria, review: full }), save: async (_id, _criteria, value) => value,
        marks: async () => ({ number: criteria.number!, hp: null }), grade: async () => assert.fail("a second side is needed") })(input.searchId, input.listingId, new AbortController().signal);
    assert.deepEqual([kept?.conditionAssessment?.grade, kept?.conditionAssessment?.condition, kept?.cautiousGrade, kept?.eligibleForComparison], [3, "heavily-played", true, true]);
});

test("one sampled photo, unresolved printing and download failures stay on their existing paths", async () => {
    for (const scenario of ["preview", "broad", "fallback", "unavailable"]) {
        const count = scenario === "preview" || scenario === "fallback" ? 2 : 1;
        const summary = { ...details, fromSearchSummary: true, images: details.images.slice(0, count) };
        const cache = analysisCache();
        const reviewer = createListingReviewer({ ...base, ...cache, details: async () => summary,
            images: async urls => scenario === "unavailable" || scenario === "fallback" && urls[0] === summary.images[0]
                ? [] : base.images(urls) });
        const report = await reviewer(scenario === "broad" ? { ...input, criteria: { name: "Mewtwo" } } : input);
        assert.equal(report.preflightExcluded, undefined, scenario);
        assert.equal(report.analysisOutcome, scenario === "unavailable" ? "no-usable-photos" : "assessed", scenario);
        assert.equal(cache.calls.length, scenario === "unavailable" ? 0 : 1, scenario);
        if (scenario === "fallback") assert.equal(report.photos[0]?.url, summary.images[1]);
    }
});

test("a condition check is one combined call, and waits when a one-photo view is only what loaded", async () => {
    for (const count of [1, 2, 3]) {
        const cache = analysisCache(request => request.schemaName !== "listing_full_assessment_v2" ? identity() :
            fullOutput(identity(), { ...condition(), findings: condition().findings.map(item => ({ ...item, photoIndices: [Math.min(item.photoIndices[0]!, count)] })) }));
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, details: async () => ({ ...details, images: details.images.slice(0, count) }) });
        await reviewer(input);
        const full = await reviewer({ ...input, mode: "deep" });
        assert.equal(full.mode, "deep"); assert.equal(full.conditionScreening, undefined);
        assert.equal(cache.calls.length, 2);
        assert.equal(cache.calls[1]!.images.length, count);
    }
    // Only one of three photos loaded. The others may load next time, so nothing is settled or paid for yet.
    const cache = analysisCache();
    const partial = createListingReviewer({ ...base, ...receiptStore(), ...cache, images: async urls => Object.assign(await base.images(urls.slice(0, 1)), { audit: { attempted: 3, failed: 2, omitted: 0, duplicates: [] } }) });
    await partial(input);
    const full = await partial({ ...input, mode: "deep" });
    assert.deepEqual([cache.calls.length, full.gradeOpen, full.conditionAssessment?.grade, full.eligibleForComparison], [1, undefined, null, false]);
});

test("Dark Slowbro preserves a full photo reading when absent year and grade are repeated as blank seller fields", async () => {
    const reading = identity();
    reading.observations.push(
        { field: "year", value: "", source: "title", photoIndex: null, evidence: "No year stated" },
        { field: "grade", value: "", source: "item-specifics", photoIndex: null, evidence: "No grade stated" });
    const extraction = validateListingReading(reading, details, 3, true);
    assert.deepEqual(extraction.observations, identity().observations);
    assert.deepEqual(extraction.unreadableFields, reading.unreadableFields);
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), read: async () => fullOutput(reading) });
    const result = await reviewer({ ...input, mode: "deep" });
    assert.equal(result.eligibleForComparison, true);
    assert.equal(result.conditionAssessment?.grade, 8);
    assert.equal(result.conditionAssessment?.cgcGrade, 8.5);
    assert.throws(() => validateListingReading({ ...reading, unreadableFields: ["set", "grader"] }, details, 3, true));
    reading.observations.at(-1)!.source = "photo";
    assert.throws(() => validateListingReading(reading, details, 3, true));
});

test("a failed assessment after all photos load does not report a seller photo download failure", async () => {
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), save: saveReviewContext, readSaved: readReviewContext,
        read: async () => { throw new Error("Assessment unavailable"); } });
    const local = { ...input, searchId: "cf003a6a-0323-442a-bd36-e57d5bed6015", mode: "deep" };
    await assert.rejects(reviewer(local), /Assessment unavailable/);
    const saved = await readReviewContext(local.searchId, local.listingId);
    assert.equal(saved?.review.photoCoverage?.failed, 0);
    assert.equal(saved?.review.photoCoverage?.attempted, 3);
    assert.equal(saved?.review.eligibleForComparison, false);
    assert.doesNotMatch(saved!.review.warnings.join(" "), /could not be loaded/i);
});

test("a failed combined response preserves accepted triage and is asked again at most once", async () => {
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
        assert.equal(calls, failure === "invalid" ? 3 : 2);
    }
});

test("publish a successful full-photo reading and its grade together without exposing a half-finished review", async () => {
    const local = { ...input, searchId: "4070e2c6-0e8b-4049-a70c-676273065329" };
    const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput() : identity());
    const published: ListingReview[] = [];
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, readSaved: readReviewContext,
        save: async (...args) => {
            const review = await saveReviewContext(...args);
            if (review.identityAnalysis === "full-photo-assessment") published.push(review);
            return review;
        } });
    await reviewer(local);
    const final = await reviewer({ ...local, mode: "deep" });
    assert.equal(final.eligibleForComparison, true);
    assert.deepEqual(published.map(r => [r.reviewStage, r.conditionAssessment?.grade]), [["condition", 8]]);
    const saved = await readReviewContext(local.searchId, details.id);
    assert.equal(saved?.review.conditionAssessment?.cgcGrade, final.conditionAssessment?.cgcGrade);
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
    assert.equal(failed.conditionAssessment?.cgcGrade ?? null, null); assert.equal(cache.calls.length, 3);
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

test("a card lying behind the one for sale is not a second copy", async () => {
    const run = async (evidence: string, photoIndices: number[], searchId: string) => {
        const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput({ ...identity(), issues: ["multiple-cards"] },
            { ...condition(), findings: condition().findings.map((item: any) => item.area === "back" ? { ...item, photoIndices: [2, 3] } : { ...item, photoIndices: [1] }) },
            [{ kind: "multiple-copies", photoIndices, evidence }]) : identity());
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, save: saveReviewContext, readSaved: readReviewContext });
        await reviewer({ ...input, searchId });
        return reviewer({ ...input, searchId, mode: "deep" });
    };
    const behind = "A different card face is visible beneath/behind the photographed card.";
    const kept = await run(behind, [3], "c5b1e726-0323-442a-bd36-e57d5bed6015");
    assert.deepEqual([kept.verdict, kept.eligibleForComparison, kept.conditionConcerns ?? []], ["likely-match", true, []]);
    assert.equal(typeof kept.conditionAssessment?.grade, "number");
    assert.equal((await run("An additional card edge/header is visible behind the Kingdra.", [3], "c5b9e726-0323-442a-bd36-e57d5bed6015")).eligibleForComparison, true);
    // The only front, or a real second copy, still rules the listing out.
    for (const [index, [evidence, photos]] of ([[behind, [1]], ["Photo 3 shows a different copy of the card with other damage.", [3]],
        ["Two overlapping Meganium fronts are visible, one behind the other card.", [3]], ["Three separate Alakazam cards in cases are shown.", [3]],
        ["Two cards are pictured; another card lies behind the photographed card.", [3]]] as [string, number[]][]).entries())
        assert.equal((await run(evidence, photos, `c5b${index + 2}e726-0323-442a-bd36-e57d5bed6015`)).eligibleForComparison, false, evidence);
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

test("a failed full-gallery read keeps the original thumbnail identity, but invalidates a changed prior grade", async () => {
    const local = { ...input, searchId: "a83e726a-0323-442a-bd36-e57d5bed6025" };
    const cache = analysisCache();
    let fail = true, revision = 0;
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, save: saveReviewContext, readSaved: readReviewContext,
        async read(request, ...args) {
            if (fail && request.schemaName === "listing_full_assessment_v2") throw new Error("Grade unavailable");
            return cache.read(request, ...args);
        },
        images: async (urls, _signal, options) => urls.map(url => {
            const actual = options?.rendition ? url.replace("s-l1600", "s-l" + options.rendition) : url;
            return { url: actual, dataUrl: "bytes:" + actual + ":" + revision };
        }),
    });
    const first = await reviewer(local);
    assert.equal(first.identityStatus, "confirmed");
    const saved = () => readReviewContext(local.searchId, details.id);
    const before = await saved();
    await assert.rejects(reviewer({ ...local, mode: "deep" }), /Grade unavailable/);
    assert.deepEqual(await saved(), before);
    fail = false;
    const full = await reviewer({ ...local, mode: "deep" });
    assert.equal(full.conditionAssessment?.grade, 8);
    revision++;
    fail = true;
    await assert.rejects(reviewer({ ...local, mode: "deep" }), /Grade unavailable/);
    assert.equal((await saved())?.review.conditionAssessment?.grade, null);
});

test("a new search rechecks full-size receipt bytes and falls back to one identity photo on a changed back", async () => {
    const cache = analysisCache();
    const loads: string[][] = [];
    let backRevision = 1;
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache,
        images: async (urls, _signal, options) => {
            assert.ok(urls.length <= options!.maxImages!);
            assert.equal(options?.maxTotalBytes, 20 * 1024 * 1024);
            const actual = urls.map(url => options?.rendition ? url.replace("s-l1600", `s-l${options.rendition}`) : url);
            loads.push(actual);
            return actual.map((url, i) => ({ url, dataUrl: `bytes:${url}:${i === 1 ? backRevision : 1}` }));
        } });
    await reviewer(input);
    const full = await reviewer({ ...input, mode: "deep" });
    assert.equal(full.conditionStatus, "complete");
    assert.deepEqual(loads[0], [details.images[0]!.replace("s-l1600", "s-l500")]);
    assert.deepEqual(loads[1], details.images);

    // Only the public identity receipt is available in this new search.
    cache.accepted.clear();
    const repeat = { ...input, searchId: "ca9e726a-0323-442a-bd36-e57d5bed6015" };
    const same = await reviewer(repeat);
    assert.equal(cache.calls.length, 2, "matching bytes must not buy another identity read");
    assert.deepEqual(loads[2], details.images);
    assert.equal(same.identityAnalysis, "full-photo-assessment");
    assert.equal(same.reviewStage, "identity");
    assert.equal(same.conditionAssessment?.grade, null);
    assert.equal(same.eligibleForComparison, false);

    backRevision++;
    const changed = await reviewer({ ...repeat, searchId: "da9e726a-0323-442a-bd36-e57d5bed6015" });
    assert.equal(changed.identityAnalysis, "standard");
    assert.equal(changed.eligibleForComparison, false);
    assert.equal(changed.conditionAssessment?.grade, null);
    assert.deepEqual(cache.calls.map(c => c.images.length), [1, details.images.length, 1]);
    assert.deepEqual(loads.slice(2), [details.images, details.images]);
});

test("a full-size saved condition review reuses its own photo rendition", async () => {
    const local = { ...input, searchId: "a83e726a-0323-442a-bd36-e57d5bed6015" };
    const cache = analysisCache(), sizes: (number | undefined)[] = [];
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, save: saveReviewContext, readSaved: readReviewContext,
        images: async (urls, _signal, options) => {
            sizes.push(options?.rendition);
            return urls.map(url => { const actual = options?.rendition ? url.replace("s-l1600", `s-l${options.rendition}`) : url;
                return { url: actual, dataUrl: `bytes:${actual}` }; });
        } });
    await reviewer(local);
    await reviewer({ ...local, mode: "deep" });
    const calls = cache.calls.length;
    await reviewer(local);
    assert.equal(sizes.at(-1), undefined, "saved full-size bytes are checked at their original size");
    assert.equal(cache.calls.length, calls, "reopening the saved review does not buy another assessment");
});

test("an older 1000px condition review stays reusable after the full-size upgrade", async () => {
    const local = { ...input, searchId: "a93e726a-0323-442a-bd36-e57d5bed6015" };
    const cache = analysisCache(), sizes: (number | undefined)[] = [];
    let simulateLegacy = true;
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, save: saveReviewContext, readSaved: readReviewContext,
        images: async (urls, _signal, options) => {
            sizes.push(options?.rendition);
            const rendition = options?.rendition ?? (simulateLegacy ? 1000 : undefined);
            return urls.map(url => { const actual = rendition ? url.replace("s-l1600", `s-l${rendition}`) : url;
                return { url: actual, dataUrl: `bytes:${actual}` }; });
        } });
    await reviewer(local);
    await reviewer({ ...local, mode: "deep" });
    const calls = cache.calls.length;
    simulateLegacy = false;
    await reviewer(local);
    assert.equal(sizes.at(-1), 1000);
    assert.equal(cache.calls.length, calls, "the upgrade does not repurchase unchanged older evidence");
});

test("saved legacy single-grade results stay readable but do not skip the combined full scope", async () => {
    const local = { ...input, searchId: "a73e726a-0323-442a-bd36-e57d5bed6015" };
    const cache = analysisCache(), receipts = receiptStore();
    const reviewer = createListingReviewer({ ...base, ...receipts, ...cache, save: saveReviewContext, readSaved: readReviewContext });
    const initial = await reviewer(local);
    const legacy = { ...initial, mode: "deep" as const, reviewStage: "condition" as const, conditionStatus: "complete" as const,
        reviewStatus: "complete" as const, identityAnalysis: "full-photo-reasoning" as const, conditionAssessment: condition(), eligibleForComparison: true };
    await saveReviewContext(local.searchId, criteria, legacy);
    const full = await reviewer({ ...local, mode: "deep" });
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
        assert.equal(result.conditionAssessment?.condition, "moderately-played"); assert.equal(result.conditionAssessment?.confidence, "low");
        assert.deepEqual([result.photoAssessment?.condition, result.photoAssessment?.grade, result.photoAssessment?.cgcGrade], ["near-mint", 8, 8.5], "the photo grade is kept beside the seller's word");
        assert.equal(result.refreshedTerms?.total, shipping === null ? null : 29);
        assert.equal(result.listingSnapshot?.condition, "Moderately played");
        assert.equal(result.eligibleForComparison, false, "so it doesn't fit a search for near mint");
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

test("verify mode cannot keep a matching grade over fresh conflicting photo evidence", async () => {
    const examples = ["number", "name", "finish", "anniversary", "stamp", "special", "unreadable-stamp", "same",
        "number-bad-grade", "finish-bad-concerns", "bad-grade-only", "valid-concern-bad-grade", "possible-fold",
        "mixed-concerns", "creased-bad-concerns", "number-changed-photo", "number-price-change", "finish-suffix"] as const;
    for (const [index, example] of examples.entries()) {
        const next = identity();
        const marks = next.printingAssessment.observations;
        if (example === "anniversary") marks[0] = { ...marks[0]!, value: "present", evidence: "Anniversary logo on the art." };
        if (example === "stamp" || example === "unreadable-stamp")
            marks.push({ feature: "variant-stamp", photoIndices: [1], value: example === "stamp" ? "present" : "unreadable",
                evidence: example === "stamp" ? "STAFF stamp across art." : "Glare across art." });
        const field = example.split("-")[0];
        if (field === "number" || field === "name" || field === "finish") {
            const value = field === "number" ? "11/102" : field === "name" ? "Raichu" :
                example === "finish-suffix" ? "Holo (Reverse)" : "reverse-holo";
            const row = next.observations.find(o => o.field === field)!;
            Object.assign(row, { value, source: "photo", photoIndex: 1, evidence: "Visible on front: " + value });
        }
        const reply = fullOutput(next);
        if (example === "possible-fold") reply.conditionAssessment.findings[1]!.detail = "A crease is possible near the lower edge.";
        if (example === "creased-bad-concerns") reply.conditionAssessment.findings[1]!.detail = "A card crease crosses the border.";
        if (example === "special") Object.assign(reply.identityReading, { issues: ["special-printing"] });
        if (example.includes("bad-grade")) reply.conditionAssessment.findings[0]!.photoIndices = [999];
        if (example.endsWith("bad-concerns") || example === "valid-concern-bad-grade")
            reply.identityConcerns.push({ kind: "different-card", photoIndices: [example.endsWith("bad-concerns") ? 999 : 1],
                evidence: "Different printed number on the other front." });
        if (example === "mixed-concerns") reply.identityConcerns.push(
            { kind: "different-card", photoIndices: [1], evidence: "The printed name is different." },
            { kind: "stock-photo", photoIndices: [999], evidence: "Invalid index." });
        const local = { ...input, criteria: { ...criteria, maxPrice: 50 }, searchId: "c23e726a-0323-442a-bd36-e57d5bed60" + index.toString(16).padStart(2, "0") };
        let revision = 1, price = details.price, now = Date.parse("2026-12-01T01:00:00Z");
        const cache = analysisCache(request => request.schemaName !== "listing_full_assessment_v2" ? identity() :
            JSON.parse(request.prompt).analysisMode === "verify" ? reply : fullOutput());
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, save: saveReviewContext, readSaved: readReviewContext,
            now: () => new Date(now), details: async () => ({ ...details, price }),
            images: async urls => urls.map((url, i) => ({ url, dataUrl: "bytes-" + i + "-" + (i === 1 ? revision : 1) })) });
        await reviewer(local);
        const first = await reviewer({ ...local, mode: "deep" });
        assert.equal(first.reviewStatus, "complete", example);
        const original = await readReviewContext(local.searchId, local.listingId);
        now += 1000;
        if (example === "number-changed-photo") revision++;
        const checked = await reviewer({ ...local, mode: "verify" });
        const keep = example === "same" || example === "bad-grade-only";
        assert.equal(checked.reviewStatus, keep ? "complete" : "insufficient-evidence", example);
        if (!keep) {
            assert.equal(checked.eligibleForComparison, false, example);
            assert.equal(checked.conditionAssessment?.grade, null, example);
            const stored = await readReviewContext(local.searchId, local.listingId);
            assert.equal(stored?.review.eligibleForComparison, false, example);
            if (example === "number-changed-photo") {
                assert.notDeepEqual(stored?.photoEvidence, original?.photoEvidence, "bind the veto to the changed back");
                assert.equal(stored?.review.checkedAt, new Date(now).toISOString());
                assert.equal((await saveReviewContext(local.searchId, local.criteria, first, original?.photoEvidence)).eligibleForComparison,
                    false, "a late write for the previous gallery cannot clear the newer veto");
            }
            assert.equal((await saveReviewContext(local.searchId, local.criteria, first, stored?.photoEvidence)).eligibleForComparison,
                false, "a late earlier result cannot restore a withheld grade");
            const calls = cache.calls.length;
            if (example === "number-price-change") {
                price = 60;
                assert.equal((await reviewer({ ...local, mode: "deep" })).preflightExcluded, true);
                price = details.price;
            }
            for (const mode of ["deep", "initial", "deep"]) {
                const repeated = await reviewer({ ...local, mode });
                assert.equal(repeated.eligibleForComparison, false, example + " replay " + mode);
                assert.equal(repeated.conditionAssessment?.grade, null, example + " replay " + mode);
            }
            assert.equal(cache.calls.length, calls, "unchanged rejected evidence needs no repeat analysis");
            now += 1000;
            revision++;
            const updated = await reviewer({ ...local, mode: "deep" });
            assert.equal(updated.reviewStatus, "complete", example + " changed gallery");
            if (example === "number-changed-photo") {
                const latest = await readReviewContext(local.searchId, local.listingId);
                await saveReviewContext(local.searchId, local.criteria, first, original?.photoEvidence);
                const after = await readReviewContext(local.searchId, local.listingId);
                assert.equal(after?.review.checkedAt, updated.checkedAt, "an older complete grade cannot displace the new one");
                assert.deepEqual(after?.photoEvidence, latest?.photoEvidence);
            }
        }
        assert.equal(cache.calls.filter(r => JSON.parse(r.prompt).analysisMode === "verify").length, 1, example);
    }
});

test("verify mode keeps the stricter of two grades and refuses an ungraded copy", async () => {
    const strict = { ...condition(), condition: "lightly-played", grade: 5, cgcGrade: 5 };
    const kind = { ...condition(), grade: 9, cgcGrade: 9 };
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

function slabReading(grader = "PSA", grade = "9", slabStatus = "standard") {
    const read = (field: string, value: string) => ({ field, value, source: "photo", photoIndex: 1, evidence: "The photographed label shows " + value });
    return { ...identity(), slabStatus, unreadableFields: ["set", "year"],
        labelViews: [{ photoIndex: 1, text: grader + " " + grade, certificate: null, editionLine: "unreadable" }],
        observations: [...identity().observations, read("finish", "holo"), read("grader", grader), read("grade", grade)] };
}

test("a FireRed & LeafGreen common called a holo is its reverse holo", async () => {
    // Pikachu 74/112, December 26: its reverse holo has the foil in the artwork, and six real ones were ruled out as holos.
    const name = "Pikachu", set = "FireRed & LeafGreen";
    const run = async (title: string, seen: string | null, finish: "reverse-holo" | "non-holo" | "holo" = "reverse-holo", number = "74/112", aspects = {}) => {
        const photo: any = { ...identity(), unreadableFields: ["set", "year", "grade", "edition", ...(seen ? [] : ["finish"])], printingAssessment: { ...originalPrinting(), release: "other", observations: [
            { feature: "variant-stamp", value: "absent", photoIndices: [1], evidence: "No added stamp." }] },
            observations: [...[["name", name], ["number", number], ["language", "English"], ...(seen ? [["finish", seen]] : []), ["grader", "raw"]].map(([field, value]) => ({ field, value, source: "photo", photoIndex: 1, evidence: value })),
                { field: "set", value: set, source: "title", photoIndex: null, evidence: set }] };
        const reviewer = createListingReviewer({ ...base, ...analysisCache(() => photo), ...receiptStore(), details: async () => ({ ...details, title, aspects }), finishPrinting: async () => undefined, foil: async () => null });
        const { identityStatus, remainingQuestions } = await reviewer({ ...input, criteria: parseCardSearch({ name, set, number, finish }) });
        return identityStatus === "confirmed" && !remainingQuestions.some(question => /finish/i.test(question));
    };
    assert.equal(await run("Pikachu 74/112 FireRed & LeafGreen", "holo"), true);
    assert.equal(await run("Pikachu 74/112 Holo FireRed & LeafGreen", "holo", "reverse-holo", "74/112", { Finish: "Holo" }), true);
    assert.equal(await run("Pikachu 74/112 Holo FireRed & LeafGreen", null, "reverse-holo", "74/112", { Finish: "Holo" }), true, "the seller's word alone");
    assert.equal(await run("Pikachu 74/112 FireRed & LeafGreen", "non-holo"), false);
    assert.equal(await run("Pikachu 74/112 FireRed & LeafGreen", "holo", "non-holo"), false);
    assert.equal(await run("Pikachu 4/112 FireRed & LeafGreen", "holo", "reverse-holo", "4/112"), false, "a rare was sold as a holo too");
});

test("the set's name in the picture of an EX card is its reverse holo's mark, not an added stamp", async () => {
    // Pikachu 60/106 Emerald: every reverse holo of ten EX sets carries the set's name, and an added stamp rules a copy out.
    const name = "Pikachu", number = "60/106";
    const run = async ({ stamp = "“EX EMERALD” logo stamp at the lower right of the artwork" as string | null, seen = "holo", finish = "reverse-holo" as "reverse-holo" | "non-holo" | "holo", set = "Emerald", finishes = ["reverse-holo", "non-holo"], mark = null as boolean | null } = {}) => {
        const photo: any = { ...identity(), issues: stamp ? ["special-printing"] : [], unreadableFields: ["set", "year", "grade", "edition"], printingAssessment: { ...originalPrinting(), release: "other", observations: [
            { feature: "variant-stamp", value: stamp ? "present" : "absent", photoIndices: [1], evidence: stamp ?? "No added stamp." }] },
            observations: [...[["name", name], ["number", number], ["language", "English"], ["finish", seen], ["grader", "raw"]].map(([field, value]) => ({ field, value, source: "photo", photoIndex: 1, evidence: value })),
                { field: "set", value: set, source: "title", photoIndex: null, evidence: set }] };
        const looked: string[] = [], reviewer = createListingReviewer({ ...base, ...analysisCache(() => photo), ...receiptStore(), details: async () => ({ ...details, title: `Pikachu ${number} EX ${set} Holo Stamped`, aspects: {} }),
            foil: async () => null, mark: async (_url, asked) => { looked.push(asked); return mark; }, finishPrinting: async () => ({ name, number, set, year: 2005, catalogId: "ex9-60", finishes }) as any });
        const { identityTriage, observations } = await reviewer({ ...input, criteria: parseCardSearch({ name, set, number, finish }) });
        return [identityTriage, observations.find(item => item.field === "finish" && item.source === "photo")?.value, ...looked];
    };
    assert.deepEqual(await run(), ["plausible", "reverse-holo"]);
    assert.deepEqual(await run({ finish: "holo", finishes: ["holo", "reverse-holo"] }), ["rejected", "reverse-holo"], "it isn't the holo");
    assert.deepEqual(await run({ finish: "non-holo" }), ["rejected", "reverse-holo"]);
    assert.equal((await run({ stamp: "“EX EMERALD” and STAFF stamps on the artwork" }))[0], "rejected", "an event's stamp still counts");
    assert.equal((await run({ stamp: "PRERELEASE stamp on the artwork" }))[0], "rejected");
    assert.equal((await run({ set: "Hidden Legends" }))[0], "rejected", "a set that doesn't print its name there");
    // Foil in the artwork, and no word of the stamp.
    assert.deepEqual(await run({ stamp: null }), ["plausible", "reverse-holo"], "the catalog has no holo of it");
    assert.deepEqual(await run({ stamp: null, finishes: ["holo", "reverse-holo"], mark: true }), ["plausible", "reverse-holo", "stamp"]);
    assert.deepEqual(await run({ stamp: null, finishes: ["holo", "reverse-holo"], mark: false }), ["rejected", "holo", "stamp"]);
});

test("a loose promo stays when its title names the promo set in pieces", async () => {
    // Mew ex 053, December 26.
    const name = "Mew ex", number = "053", set = "Scarlet & Violet Promo Cards", target = parseCardSearch({ name, set, number, finish: "holo" });
    const run = async (title: string, seller: string, printed = number, aspects = {}) => {
        const photo: any = { ...identity(), unreadableFields: ["set", "year", "grade", "edition"], printingAssessment: { ...originalPrinting(), release: "other", observations: [
            { feature: "variant-stamp", value: "absent", photoIndices: [1], evidence: "No added stamp." }] },
            observations: [...[["name", name], ["number", printed], ["language", "English"], ["finish", "holo"], ["grader", "raw"]].map(([field, value]) => ({ field, value, source: "photo", photoIndex: 1, evidence: value })),
                { field: "set", value: seller, source: "title", photoIndex: null, evidence: seller }] };
        const reviewer = createListingReviewer({ ...base, ...analysisCache(() => photo), ...receiptStore(), details: async () => ({ ...details, title, aspects }), finishPrinting: async () => undefined });
        return (await reviewer({ ...input, criteria: target })).identityStatus;
    };
    assert.equal(await run("Mew ex SVP 053 Black Star Promo Full Art NM", "Black Star Promo"), "confirmed");
    assert.equal(await run("Mew EX 053 Promo Holo SV Scarlet & Violet Card NM", "Scarlet & Violet"), "confirmed");
    assert.equal(await run("Mew ex SVP EN 053 Promo NM", "Promo", "SVP EN 053"), "confirmed");
    assert.equal(await run("Mew EX 053 Promo Holo SV Scarlet & Violet Card NM", "Scarlet & Violet", "053", { Set: "Scarlet & Violet" }), "confirmed");
    assert.notEqual(await run("Mew ex SVP EN 151 Promo NM", "Promo", "SVP EN 151"), "confirmed");
    assert.notEqual(await run("Mew ex 053 Obsidian Flames Holo NM", "Obsidian Flames"), "confirmed");
});

async function sylveonSlab(edition: string, wanted = "any", stamp = "absent", grader = "PSA") {
    const name = "Sylveon VMAX", number = "212/203", set = "Evolving Skies";
    const reading = { ...slabReading(grader, "10"), unreadableFields: ["year"],
        printingAssessment: { release: "other", edition: null, confidence: "high", observations: [["anniversary-mark", "absent"], ["edition-stamp", stamp], ["copyright-line", "present"], ["front-layout", "present"], ["variant-stamp", "absent"]]
            .map(([feature, value]) => ({ feature, value, photoIndices: [1], evidence: "Seen on the front" })) },
        observations: [["name", name], ["number", number], ["set", set], ["language", "English"], ["finish", "holo"], ["grader", grader], ["grade", "10"], ["edition", edition]]
            .map(([field, value]) => ({ field, value, source: "photo", photoIndex: 1, evidence: value })) };
    return createListingReviewer({ ...base, ...receiptStore(), details: async () => ({ ...details, title: "PSA 10 Sylveon VMAX 212/203", aspects: {}, condition: "Graded" }),
        read: async () => reading, finishPrinting: async () => undefined })({ ...input,
        criteria: parseCardSearch({ name, number, set, grader: "PSA", grade: "10", finish: "holo", edition: wanted }) });
}

test("a rarity, artwork or blank in the edition field leaves the photographed stamp in charge", async () => {
    for (const value of ["Secret Rare", "Secret Rare (label designation)", "Full Art", "First Partner Illustration", "Not printed"]) {
        const match = await sylveonSlab(value);
        assert.equal(match.eligibleForComparison, true, match.summary);
        assert.equal(match.slabLabel?.edition, "unlimited");
        const stamped = await sylveonSlab(value, "unlimited", "present");
        assert.equal(stamped.eligibleForComparison, false);
        assert.equal(stamped.labelUnsure, undefined);
    }
});

test("a different label edition is proof and an unknown printing stays unsettled", async () => {
    for (const [value, wanted] of [["1st Edition", "unlimited"], ["Unlimited", "first-edition"], ["Shadowless", "unlimited"]] as const) {
        const review = await sylveonSlab(value, wanted, "unreadable");
        assert.deepEqual([review.eligibleForComparison, review.labelUnsure], [false, undefined]);
    }
    for (const value of ["4th print", "Celebrations reprint", "unclear stamp"]) {
        const review = await sylveonSlab(value);
        assert.deepEqual([review.eligibleForComparison, review.labelUnsure], [false, "printing"]);
    }
});

test("an unknown grader gets a second look and another company rules the slab out", async () => {
    const unsure = await sylveonSlab("Unlimited", "any", "absent", "FSA");
    assert.notEqual(unsure.verdict, "conflicting-evidence");
    assert.deepEqual([unsure.eligibleForComparison, unsure.slabLabel, unsure.labelUnsure], [false, undefined, "label"]);
    for (const grader of ["SGC", "CGC", "BGS", "Beckett", "TAG", "ACE"]) {
        const review = await sylveonSlab("Unlimited", "any", "absent", grader);
        assert.deepEqual([review.eligibleForComparison, review.labelUnsure], [false, undefined], grader);
    }
});

test("promo slabs pass on their printed label, whatever the photos make of the foil", async () => {
    // Pikachu 085, December 25: 18 PSA 9 slabs read, none shown.
    const name = "Pikachu with Grey Felt Hat", number = "085", set = "SV: Scarlet & Violet Promo Cards";
    const label = "2023 POKEMON SVP EN #085 PIKACHU/GREY FELT HAT MINT POKEMON X VAN GOGH 9";
    const run = async ({ text = label, seenSet = "SVP EN", printed = "085/SVP EN", finish = "holo", logo = "absent", issues = ["special-printing"], only = "non-holo" } = {}) => {
        const reading = { ...slabReading(), issues, unreadableFields: ["year"], labelViews: [{ photoIndex: 1, text, certificate: null, editionLine: "blank" }],
            printingAssessment: { release: "other", edition: null, confidence: "high", observations: [["anniversary-mark", logo], ["edition-stamp", "absent"], ["copyright-line", "present"], ["front-layout", "present"], ["variant-stamp", "absent"]]
                .map(([feature, value]) => ({ feature, value, photoIndices: [1], evidence: "Seen on the front" })) },
            observations: [["name", name], ["number", printed], ["set", seenSet], ["language", "English"], ["finish", finish], ["grader", "PSA"], ["grade", "9"]]
                .filter(([, value]) => value).map(([field, value]) => ({ field, value, source: "photo", photoIndex: 1, evidence: value })) };
        return createListingReviewer({ ...base, ...receiptStore(), details: async () => ({ ...details, title: "PSA 9 Pikachu with Grey Felt Hat 085", aspects: {}, condition: "Graded" }), read: async () => reading,
            finishPrinting: async () => ({ name, number, set: "SVP Black Star Promos", catalogId: "svp-085", finishes: only ? [only] : ["holo", "non-holo"], exclusiveFinish: only || undefined }) as any })(
            { ...input, criteria: parseCardSearch({ name, number, set, grader: "PSA", grade: "9", finish: "non-holo" }) });
    };
    for (const change of [{}, { seenSet: "Pokemon x Van Gogh", printed: "085/???", issues: [] }, { logo: "present" }, { finish: "non-holo" }, { seenSet: "Scarlet & Violet Promo (SVP EN)" }]) {
        const review = await run(change);
        assert.deepEqual([review.eligibleForComparison, review.verdict, review.slabLabel?.grade], [true, "likely-match", "9"], `${JSON.stringify(change)} ${review.warnings.join(" | ")}`);
    }
    for (const change of [{ only: "" }, { issues: ["stock-photo"] }, { text: "2023 P.M. BLACK STAR PROMO POKEMON X VAN GOGH PIKACHU/GFH-2 CARD PK-EN MINT 9", seenSet: "2023 P.M. Black Star Promo", printed: "085/SVP" }])
        assert.equal((await run(change)).eligibleForComparison, false, JSON.stringify(change));
    // Item 128255258737: the number wasn't read. That asks for another look; it doesn't prove another card.
    const unread = { text: "2023 POKEMON SVP EN PIKACHU/GREY FELT HAT MINT 9", printed: "", seenSet: "SVP Black Star Promos" };
    const open = await run(unread);
    assert.deepEqual([open.eligibleForComparison, open.labelUnsure, open.identityTriage === "rejected"], [false, "label", false], open.warnings.join(" | "));
    for (const change of [{ only: "" }, { printed: "027/SVP EN" }, { text: "2023 POKEMON SVP EN #027 PIKACHU MINT 9" }, { seenSet: "Crown Zenith" }])
        assert.notEqual((await run({ ...unread, ...change })).verdict, "likely-match", JSON.stringify(change));
});

test("a seller's scratch disclosure survives a saved label replay at the same grade and price", async () => {
    const target = { ...input, criteria: parseCardSearch({ ...criteria, grader: "PSA", grade: "9" }) };
    const offer = { ...details, condition: "Graded", conditionNotes: [
        "Seller description: Slab has micro scratches on the surface but there is a deeper scratch on the back pictured",
        "Seller description: No cracks or bad damage to the slab besides the scratch on the back",
    ] };
    const cache = analysisCache(request => {
        assert.deepEqual(JSON.parse(request.prompt).conditionNotes, []);
        assert.doesNotMatch(request.prompt, /scratch/i);
        return slabReading();
    });
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, details: async () => offer });
    for (let i = 0; i < 2; i++) {
        cache.accepted.clear();
        const review = await reviewer(target);
        assert.equal(review.eligibleForComparison, true);
        assert.equal(review.slabLabel?.grade, "9");
        assert.equal(review.refreshedTerms?.total, 29);
        assert.equal(review.slabLabel?.holderWarning, "Seller reports scratches on the case.");
    }
    assert.equal(cache.calls.length, 1);
});

test("a cracked holder prevents a pick without mistaking the disclosure for a change in grade", async () => {
    const target = { ...input, criteria: parseCardSearch({ ...criteria, grader: "PSA", grade: "9" }) };
    const seller = await createListingReviewer({ ...base, details: async () => ({ ...details, conditionNotes: ["The holder has a crack."] }),
        read: async () => slabReading() })(target);
    assert.equal(seller.slabLabel?.grade, "9");
    assert.equal(seller.eligibleForComparison, false);
    assert.match(seller.summary, /case/);
    const photographed = await createListingReviewer({ ...base, read: async () => slabReading("PSA", "9", "damaged-holder") })(target);
    assert.equal(photographed.eligibleForComparison, false);
});

function fossilReading(stamp: "present" | "absent" | "unreadable", line: "printed" | "blank" | "unreadable", extra = "") {
    const printing = originalPrinting();
    printing.release = "other";
    printing.edition = null;
    Object.assign(printing.observations.find(o => o.feature === "edition-stamp")!, { value: stamp, evidence: "Stamp area below artwork: " + stamp });
    Object.assign(printing.observations.find(o => o.feature === "expansion-symbol")!, { value: "present", evidence: "Fossil symbol" });
    return { slabStatus: "standard", printingAssessment: printing, issues: [], unreadableFields: ["edition", "year"],
        observations: Object.entries({ name: "Gengar", set: "Fossil", number: "5/62", language: "English", finish: "holo", grade: "9", grader: "PSA" })
            .map(([field, value]) => ({ field, value, photoIndex: 1, evidence: "Photo shows " + value, source: "photo" })),
        labelViews: [{ photoIndex: 1, certificate: null, text: "1999 POKEMON FOSSIL / GENGAR-HOLO / " + extra + " #5 MINT 9", editionLine: line }] };
}
test("Expedition CGC 9 needs a reverse designation on the label before a reverse holo can rank", async () => {
    const { supportedReview } = await import("../../shared/deals.ts");
    const card = { name: "Charmander", number: "97/165", set: "Expedition Base Set", grader: "CGC", grade: "9" };
    const criteria = parseCardSearch({ ...card, finish: "reverse-holo" });
    const check = (designation: string, finish = "reverse-holo") => {
        const reading = fossilReading("absent", "unreadable");
        reading.unreadableFields = ["year"];
        reading.labelViews[0]!.text = "CGC Charmander Pokémon (2002) Expedition - 97/165 " + designation + " MINT 9";
        reading.observations = Object.entries({ ...card, finish, language: "English", edition: "unlimited" })
            .map(([field, value]) => ({ field, value, photoIndex: 1, evidence: "Photo shows " + value, source: "photo" }));
        const copy = { ...details, title: "Charmander Expedition 97/165 CGC 9 Reverse Holo", condition: "Graded", aspects: {} };
        return createListingReviewer({ ...base, details: async () => copy, read: async () => reading })
            ({ ...input, criteria: parseCardSearch({ ...card, finish }) });
    };
    const good = await check("Reverse Holo");
    assert.ok(supportedReview(good, criteria, true), good.summary);
    const unclear = await check("");
    assert.equal(unclear.eligibleForComparison, false);
    assert.equal(unclear.labelUnsure, "label");
    assert.equal(supportedReview({ ...good, slabLabel: { ...good.slabLabel!, text: "CGC Charmander Expedition 97/165 MINT 9" } }, criteria, true), false);
    assert.equal((await check("", "non-holo")).eligibleForComparison, true);
});


const fossil = parseCardSearch({ name: "Gengar", number: "5/62", set: "Fossil", finish: "holo", grader: "PSA", grade: "9", edition: "unlimited" });
const fossilOffer = async () => ({ ...details, title: "Gengar Fossil PSA 9", condition: "Graded", aspects: {} });

test("the initial graded check reads the third label line and reconciles it with the card before ranking", async () => {
    const review = (reading: ReturnType<typeof fossilReading>, edition = fossil.edition) =>
        createListingReviewer({ ...base, details: fossilOffer, ...receiptStore(), read: async request => {
            assert.match(request.instructions, /third PSA row/);
            assert.match(request.instructions, /read every visible label line again/);
            assert.equal(request.schemaName, "listing_slab_label_v3");
            return reading;
        } })({ ...input, criteria: { ...fossil, edition } });
    for (const mark of ["1ST EDITION", "1st Ed.", "1STEDITION", "FIRST EDITION"]) {
        const first = fossilReading("unreadable", "printed", mark);
        assert.equal((await review(first)).eligibleForComparison, false);
        assert.equal((await review(first, "first-edition")).slabLabel?.edition, "first-edition");
    }
    assert.equal((await review(fossilReading("unreadable", "blank"))).eligibleForComparison, true);
    assert.equal((await review(fossilReading("unreadable", "unreadable"))).eligibleForComparison, false);
    assert.equal((await review(fossilReading("absent", "unreadable"))).eligibleForComparison, true);
    assert.equal((await review(fossilReading("present", "unreadable"), "first-edition")).eligibleForComparison, true);
    assert.equal((await review(fossilReading("absent", "printed", "1ST EDITION"), "any")).eligibleForComparison, false);
    assert.equal((await review(fossilReading("present", "blank"), "any")).eligibleForComparison, false);
    const partial = fossilReading("unreadable", "printed", "1ST EDITION");
    partial.labelViews.push({ photoIndex: 2, text: "PSA", editionLine: "unreadable", certificate: null });
    const retained = await review(partial, "first-edition");
    assert.equal(retained.eligibleForComparison, true);
    assert.equal(retained.slabLabel?.photoIndex, 1);
    assert.equal(retained.slabLabel?.edition, "first-edition");
    partial.labelViews[1]!.text = "PSA 9 UNLIMITED";
    partial.labelViews[1]!.editionLine = "printed";
    assert.equal((await review(partial, "any")).eligibleForComparison, false);
    const cropped = fossilReading("unreadable", "blank");
    cropped.labelViews[0]!.text = "MINT 9";
    assert.equal((await review(cropped)).eligibleForComparison, false);
    const noTranscript = fossilReading("absent", "unreadable");
    noTranscript.labelViews = [];
    assert.equal((await review(noTranscript)).eligibleForComparison, false);
    const firstEight = fossilReading("present", "printed", "1ST EDITION");
    firstEight.labelViews[0]!.text = "1999 POKEMON FOSSIL #5 / GENGAR-HOLO NM-MT / 1ST EDITION 8";
    firstEight.observations.find(x => x.field === "grade")!.value = "8";
    assert.equal((await review(firstEight)).eligibleForComparison, false);
    const correctGrade = await createListingReviewer({ ...base, ...receiptStore(), details: fossilOffer, read: async () => firstEight })({
        ...input, criteria: { ...fossil, grade: "8", edition: "first-edition" } });
    assert.equal(correctGrade.eligibleForComparison, true);
    assert.equal(correctGrade.slabLabel?.editionLine, "printed");
    const wrongNumber = fossilReading("absent", "blank");
    wrongNumber.labelViews[0]!.text = "1999 POKEMON FOSSIL GENGAR #20 MINT 9";
    assert.equal((await review(wrongNumber)).eligibleForComparison, false);
    const wrongGrade = fossilReading("absent", "blank");
    wrongGrade.labelViews[0]!.text = "1999 POKEMON FOSSIL GENGAR-HOLO #5 NM-MT 8";
    assert.equal((await review(wrongGrade)).eligibleForComparison, false);
});

test("a PSA label that says Pokemon Rocket is a Team Rocket card", async () => {
    const rocket = (sets: string[], extra: string, line: "printed" | "blank") => {
        const reading = fossilReading("unreadable", line);
        Object.assign(reading.printingAssessment.observations.find(o => o.feature === "expansion-symbol")!, { value: "present", evidence: "Team Rocket R symbol" });
        const seen = (field: string, value: string, photoIndex = 1) => ({ field, value, photoIndex, evidence: "Photo shows " + value, source: "photo" });
        reading.observations = [...Object.entries({ name: "Dark Raichu", number: "83/82", language: "English", finish: "holo", grade: "8", grader: "PSA" }).map(([field, value]) => seen(field, value)),
            ...sets.map(set => seen("set", set))];
        reading.labelViews = [{ photoIndex: 1, certificate: null, text: "2000 POKEMON ROCKET / DARK RAICHU-HOLO / " + extra + " #83 NM-MT 8", editionLine: line }];
        return reading;
    };
    const review = (reading: ReturnType<typeof rocket>, edition: string, offer: Partial<ListingDetails> = {}) => createListingReviewer({ ...base, ...receiptStore(), read: async () => reading,
        details: async () => ({ ...details, title: "Dark Raichu 83/82 PSA 8", condition: "Graded", aspects: {}, ...offer }) })({ ...input,
        criteria: parseCardSearch({ name: "Dark Raichu", number: "83/82", set: "Team Rocket", finish: "holo", grader: "PSA", grade: "8", edition }) });
    for (const sets of [["2000 Pokemon Rocket"], ["Team Rocket"], ["Team Rocket", "2000 POKEMON ROCKET"]]) {
        assert.equal((await review(rocket(sets, "1ST EDITION", "printed"), "first-edition")).slabLabel?.edition, "first-edition", sets.join());
        assert.equal((await review(rocket(sets, "1ST EDITION", "printed"), "unlimited")).eligibleForComparison, false, sets.join());
        assert.equal((await review(rocket(sets, "", "blank"), "unlimited")).slabLabel?.edition, "unlimited", sets.join());
        assert.equal((await review(rocket(sets, "", "blank"), "first-edition")).eligibleForComparison, false, sets.join());
    }
    // PSA prints the finish onto the name.
    const named = (name: string) => {
        const reading = rocket(["Team Rocket"], "1ST EDITION", "printed");
        reading.observations.push({ field: "name", value: name, photoIndex: 1, evidence: "Label reads " + name, source: "photo" });
        return review(reading, "first-edition");
    };
    assert.equal((await named("DARK RAICHU-HOLO")).eligibleForComparison, true);
    assert.equal((await named("RAICHU-HOLO")).eligibleForComparison, false);
    // Sellers title the card 2000 while eBay's own details for it say 1999.
    const dated = (titleYear: string, detailYear: string) => review(rocket(["Team Rocket"], "1ST EDITION", "printed"), "first-edition",
        { title: `Dark Raichu Holo #83 1st Edition Team Rocket ${titleYear} PSA 8`, aspects: { Set: "Team Rocket", "Year Manufactured": detailYear } });
    assert.equal((await dated("2000", "1999")).eligibleForComparison, true);
    const split = rocket(["Team Rocket"], "1ST EDITION", "printed");
    split.unreadableFields = ["edition"];
    split.observations.push(...["1995", "2000"].map(value => ({ field: "year", value, photoIndex: null as unknown as number, evidence: value, source: "title" })));
    assert.equal((await review(split, "first-edition", { title: "Dark Raichu 83/82 1995-2000 1st Edition PSA 8" })).eligibleForComparison, true);
    // A title can quote the whole copyright line, and a year copied from it is not another card.
    for (const [title, detail] of [["1995-2000", "1999"], ["1999/2000", "2000"], ["1995-2000", "2002"], ["2000", "2004"]] as const)
        assert.equal((await dated(title, detail)).eligibleForComparison, true, title + " / " + detail);
    for (const [title, detail] of [["2021", "1999"], ["2016", "2021"], ["2021", "2016"], ["1999-2021", "1999"], ["1995-2000", "2016"]] as const)
        assert.equal((await dated(title, detail)).verdict, "conflicting-evidence", title + " / " + detail);
    assert.equal((await review(rocket(["2004 Pokemon EX Team Rocket Returns"], "1ST EDITION", "printed"), "first-edition")).eligibleForComparison, false);
});

test("only a previously unresolved Fossil edition needs a new reading and its replacement is reused", async () => {
    const { slabReceiptVersions } = await import("../../server/search/identity-receipt.ts");
    const [, old] = slabReceiptVersions("gpt-6-luna");
    for (const stamp of ["unreadable", "absent", "present"] as const) {
        const store = receiptStore();
        const request = { ...input, criteria: fossil };
        await createListingReviewer({ ...base, ...store, details: fossilOffer, read: async () => fossilReading(stamp, "unreadable"),
            saveReceipt: async receipt => store.saveReceipt({ ...receipt, analysisVersion: old }) })(request);
        const cache = analysisCache(() => fossilReading("absent", "blank"));
        const reviewer = createListingReviewer({ ...base, ...store, ...cache, details: fossilOffer });
        assert.equal((await reviewer(request)).eligibleForComparison, stamp !== "present");
        cache.accepted.clear();
        assert.equal((await reviewer(request)).eligibleForComparison, stamp !== "present");
        assert.equal(cache.calls.length, stamp === "unreadable" ? 1 : 0);
    }
});

test("one readable slab view replaces all raw grading and comparison calls, with refreshed shipped totals", async () => {
    const { createOfferRefresher } = await import("../../server/search/listing-review.ts");
    const { createDealEvaluator } = await import("../../server/search/deal-evaluation.ts");
    const { searchListingFromDetails } = await import("../../server/search/card-search.ts");
    const { runDealWorkflow } = await import("../../server/search/deal-workflow.ts");
    const { runGradedSelection } = await import("../../server/search/graded/run.ts");
    const target = parseCardSearch({ ...criteria, grader: "PSA", grade: "9", condition: "near-mint" });
    assert.equal(target.condition, "any");
    const now = new Date(), searchId = "fea34cba-7e24-4669-8734-5cd6f8c64ce5";
    const rows = [[80, 25], [91, 2], [89, 0], [110, 0]].map(([price, shipping], index): ListingDetails => ({
        ...details, id: `v1|12000000000${index}|0`, images: details.images.slice(0, 1), price: price!, shipping: shipping!,
        condition: "Graded", aspects: { ...details.aspects, "Professional Grader": "PSA", Grade: "9" }
    }));
    const byId = async (id: string) => rows.find(row => row.id === id)!;
    const cache = analysisCache(request => {
        assert.equal(request.schemaName, "listing_slab_label_v3");
        assert.equal(request.images.length, 1);
        publicListingAnalysisBody(request);
        return slabReading();
    });
    const common = { details: byId, now: () => now, readSaved: readReviewContext, save: saveReviewContext };
    const reviewer = createListingReviewer({ ...base, ...common, ...receiptStore(), ...cache,
        images: async urls => urls.map(url => ({ url, dataUrl: "data:image/jpeg;base64,YWJj" })) });
    const refresh = createOfferRefresher(common);
    const evaluator = createDealEvaluator({ ready: async () => {}, now: () => now, details: byId, destination: () => DEFAULT_SHIPPING_ZIP,
        select: async () => assert.fail("No AI ranking"), verify: async () => assert.fail("No second opinion"),
        market: async request => { assert.equal(request.grader, "PSA"); return []; } });
    const result = await runDealWorkflow({ searchId, query: "Mewtwo PSA 9", checkedAt: now.toISOString(), shippingDestination: DEFAULT_SHIPPING_ZIP,
        totalFound: rows.length, searched: rows.length, detailChecks: rows.length, identityCandidateIds: rows.map(row => row.id), excluded: 0, verified: [],
        candidates: rows.map(row => searchListingFromDetails(row, now.toISOString(), [])), best: null, notice: "" }, target, {
        graded(data, emit, signal) {
            return runGradedSelection(data, target, { ...this, now: () => +now,
                quote: async row => ({ ...row, gradedQuote: "available" }) }, emit, signal);
        },
        review: (listing, criteria, mode) => {
            assert.equal(mode, "initial");
            return reviewer({ listingId: listing.id, searchId, criteria, mode });
        },
        refresh: (listing, criteria) => {
            if (listing.id === rows[2]!.id) rows[2]!.shipping = 15;
            return refresh({ listingId: listing.id, searchId, criteria });
        },
        compare: (criteria, listingIds) => evaluator({ searchId, criteria, listingIds }),
    }, { phase: stage => assert.notEqual(stage, "assessing"), started() {}, reviewed() {}, resolved() {} }, new AbortController().signal);
    assert.equal(result.status, "complete", result.note + JSON.stringify(result.reviews[rows[0]!.id]?.result?.warnings));
    assert.equal(cache.calls.length, 3, "the $110 copy cannot enter the top three");
    assert.equal(result.evaluation?.evaluatedListingIds.length, 3);
    assert.deepEqual(result.evaluation?.recommendations.map(pick => pick.total), [93, 104, 105]);
    assert.equal(result.reviews[rows[3]!.id], undefined);
    const [winner] = result.evaluation!.recommendations;
    assert.equal(winner!.listingId, rows[1]!.id);
    assert.equal(winner!.total, 93);
    assert.match(winner!.reason, /\$11\.00/);
    const repeated = await reviewer({ searchId, listingId: winner!.listingId, criteria: target, mode: "deep" });
    assert.equal(cache.calls.length, 3);
    assert.equal(repeated.conditionStatus, "not-required");
    assert.equal(repeated.conditionAssessment, undefined);
    assert.equal(repeated.slabLabel?.grade, "9");
});

test("a seller grade is never a substitute for an ordinary matching label in a single photo", async () => {
    const target = parseCardSearch({ ...criteria, grader: "CGC", grade: "9.5" });
    const copy = { ...details, condition: "Graded", aspects: { ...details.aspects, "Professional Grader": "CGC", Grade: "9.5" } };
    const check = async (output: unknown) => createListingReviewer({ ...base, details: async () => copy, read: async () => output })({ ...input, criteria: target });
    const good = slabReading("CGC", "9.5");
    assert.equal((await check(good)).eligibleForComparison, true);
    const split = { ...good, observations: good.observations.map(item => item.field === "grade" ? { ...item, photoIndex: 2 } : item) };
    const missing = { ...good, observations: good.observations.filter(item => item.field !== "grade") };
    for (const output of [split, missing, slabReading("PSA", "9"), slabReading("CGC", "9"), { ...good, issues: ["stock-photo"] },
        ...["premium", "qualified", "unreadable", "damaged-holder", "different-copy", "ungraded"].map(slabStatus => ({ ...good, slabStatus }))]) {
        const rejected = await check(output);
        assert.equal(rejected.eligibleForComparison, false, JSON.stringify(output));
        assert.equal(rejected.conditionAssessment, undefined);
    }
});

test("graded offers separate editions and finishes, preserve ties and reject stale or absent label proof", async () => {
    const { supportedReview } = await import("../../shared/deals.ts");
    const { aboutSamePrice, rankSlabs } = await import("../../server/search/graded/rank.ts");
    const target = parseCardSearch({ ...criteria, grade: "8.5", grader: "PSA", finish: "any", edition: "any" });
    const review = await createListingReviewer({ ...base, read: async () => slabReading("psa", "8.5") })({ ...input, criteria: target });
    assert.equal(supportedReview(review, target, true), true, JSON.stringify(review.warnings));
    assert.equal(supportedReview({ ...review, slabLabel: undefined }, target, true), false);
    assert.equal(supportedReview({ ...review, photos: [] }, target, true), false);
    assert.equal(supportedReview(review, { ...target, grade: "9" }, true), false);
    assert.equal(supportedReview(review, { ...target, grader: "BGS" }, true), false);
    assert.equal(supportedReview(review, { ...target, edition: "first-edition" }, true), false);
    assert.equal(supportedReview(review, { ...target, finish: "non-holo" }, true), false);
    const row = (listingId: string, total: number, variation: Partial<NonNullable<ListingReview["slabLabel"]>> = {}) =>
        ({ ...review, listingId, slabLabel: { ...review.slabLabel!, ...variation }, refreshedTerms: { ...review.refreshedTerms!, total } });
    const picks = rankSlabs([row("b", 50), row("reverse", 52, { finish: "reverse-holo" }),
        row("first", 70, { edition: "first-edition" }), row("a", 50), row("first-high", 76.25, { edition: "first-edition" })]);
    assert.deepEqual(picks.map(pick => pick.listingId), ["a", "b"]);
    assert.match(picks[0]!.reason, /Tied/);
    assert.equal(picks[1]!.alternative, "tie");
    const single = rankSlabs([row("unlimited", 50), row("first", 70, { edition: "first-edition" })]);
    assert.deepEqual(single.map(pick => pick.listingId), ["unlimited"]);
    assert.match(single[0]!.reason, /Only matching/);
    const first = rankSlabs([row("first", 70, { edition: "first-edition" }), row("first-high", 76.25, { edition: "first-edition" })]);
    assert.match(first[0]!.reason, /\$6\.25/);
    // Light scratches settle a tie, and a small gap only within what counts as about the same price.
    const scratched = { holderWarning: "Seller reports scratches on the case." };
    assert.deepEqual(rankSlabs([row("a", 50, scratched), row("b", 50)]).map(pick => pick.listingId), ["b", "a"]);
    assert.deepEqual(rankSlabs([row("a", 50, scratched), row("b", 52)]).map(pick => pick.listingId), ["a", "b"]);
    const cleaner = rankSlabs([row("a", 50, scratched), row("c", 60), row("b", 52)], 200);
    assert.deepEqual(cleaner.map(pick => [pick.listingId, pick.label, pick.alternative]), [["b", "best-overall", undefined], ["a", "good-deal", "next"], ["c", "good-deal", "third"]]);
    assert.match(cleaner[0]!.reason, /Clean case for \$2\.00 more/);
    assert.match(cleaner[1]!.reason, /\$2\.00 less.*scratched/);
    assert.equal(aboutSamePrice([48, 50, 51, 58].map(price => ({ price })), 50.5), 50);
    assert.equal(aboutSamePrice([400, 900].map(price => ({ price })), 650), 2500, "never more than a new case costs");
    assert.equal(aboutSamePrice([], 50), 0);
});

test("PSA 1999 Pokemon Game label and photographed Unlimited features corroborate a partial copyright reading", async () => {
    const { supportedReview } = await import("../../shared/deals.ts");
    const { rankSlabs } = await import("../../server/search/graded/rank.ts");
    const target = parseCardSearch({ ...criteria, grade: "9", grader: "PSA" });
    const vintage = { ...details, title: "Nintendo 1999 Pokemon Game Mewtwo Holo Rare #10 PSA 9 Graded",
        condition: "Graded", aspects: { Set: "1999 Pokemon Game", "Card Number": "#10", "Professional Grader": "PSA", Grade: "9" } };
    const label = { field: "set", value: "1999 Pokemon Game", source: "photo", photoIndex: 1, evidence: "Slab label reads 1999 POKEMON GAME." };
    const reading = slabReading();
    reading.observations = [...reading.observations.filter(item => item.source === "photo"), label];
    reading.unreadableFields = ["year", "edition"];
    reading.printingAssessment.observations.find(item => item.feature === "copyright-line")!.evidence = "Bottom strip reads ©1995, 96, 98 Nintendo.";
    const review = (output: typeof reading) => createListingReviewer({ ...base, details: async () => vintage,
        read: async () => structuredClone(output) })({ ...input, criteria: target });
    const verified = await review(reading);
    assert.equal(supportedReview(verified, target, true), true, JSON.stringify(verified.warnings));
    assert.equal(verified.resolvedIdentity?.find(item => item.field === "set")?.value, "Base Set");
    assert.match(rankSlabs([verified])[0]!.reason, /Only matching PSA 9/);
    for (const feature of ["edition-stamp", "artwork-shadow", "anniversary-mark", "expansion-symbol", "copyright-line"]) {
        const wrong = structuredClone(reading);
        const observation = wrong.printingAssessment.observations.find(item => item.feature === feature)!;
        observation.value = observation.value === "present" ? "absent" : "present";
        // An expansion symbol is proof only when the reading names the later set's symbol.
        if (feature === "expansion-symbol") observation.evidence = "Base Set 2 symbol right of the art.";
        assert.equal((await review(wrong)).eligibleForComparison, false, feature);
    }
    // Readings often add the set name to the PSA label, and call Base Set's rarity star an expansion symbol.
    for (const value of ["1999 Pokemon Game (Base Set)", "1999 Pokémon Game / Base Set"]) {
        const named = structuredClone(reading);
        named.observations.find(item => item.field === "set")!.value = value;
        assert.equal(supportedReview(await review(named), target, true), true, value);
    }
    const labelForAnotherSet = structuredClone(reading);
    labelForAnotherSet.observations.find(item => item.field === "set")!.value = "1999 Pokemon Game Jungle";
    assert.equal((await review(labelForAnotherSet)).eligibleForComparison, false);
    const star = structuredClone(reading);
    Object.assign(star.printingAssessment.observations.find(item => item.feature === "expansion-symbol")!,
        { value: "present", evidence: "Black star expansion symbol visible beside 2/102 at lower right." });
    assert.equal(supportedReview(await review(star), target, true), true, "the rarity star is not an expansion symbol");
    const symbol = structuredClone(reading);
    Object.assign(symbol.printingAssessment.observations.find(item => item.feature === "expansion-symbol")!,
        { value: "present", evidence: "Base Set 2 star symbol to the right of the height/weight strip." });
    assert.equal((await review(symbol)).eligibleForComparison, false, "a named later-set symbol still conflicts");
    for (const [field, value] of [["number", "014/034"], ["grade", "8"], ["set", "Trading Card Game Classic"], ["language", "Japanese"]]) {
        const other = structuredClone(reading);
        other.observations.find(item => item.field === field)!.value = value!;
        assert.equal((await review(other)).eligibleForComparison, false, field);
    }
    // A readable grade transcript would corroborate the full front in the
    // next test. Here the only set claim must come from the seller.
    const sellerOnly = { ...reading, labelViews: reading.labelViews.map(view => ({ ...view, text: "PSA" })),
        observations: reading.observations.filter(item => item.field !== "set"),
        unreadableFields: [...reading.unreadableFields, "set"] };
    assert.equal((await review(sellerOnly)).eligibleForComparison, false);
});

test("the same saved photos recover the holo-only printing and return two delivered prices without cert service", async () => {
    const { supportedReview } = await import("../../shared/deals.ts");
    const { rankSlabs } = await import("../../server/search/graded/rank.ts");
    const target = parseCardSearch({ ...criteria, grader: "PSA", grade: "9" });
    const observed = slabReading();
    observed.observations = observed.observations.filter(item => item.field !== "edition" && item.field !== "finish");
    observed.observations.push({ field: "set", value: "Base Set", source: "title", photoIndex: null, evidence: "Base Set" },
        { field: "finish", value: "Holo", source: "item-specifics", photoIndex: null, evidence: "Finish: Holo" });
    observed.unreadableFields = ["edition", "year"];
    observed.printingAssessment.edition = null;
    observed.printingAssessment.observations.find(o => o.feature === "copyright-line")!.evidence = "Bottom line reads ©1995, 96, 98 Nintendo.";
    const row = async (suffix: number, price: number, shipping: number, value = observed, feedback = 100) => {
        const copy = { ...details, seller: { ...details.seller!, feedbackPercentage: feedback }, condition: "Graded",
            title: "Pokemon TCG PSA 9 Base Set Mewtwo Holo Rare Card 10/102 1999 English", price, shipping,
            id: `v1|12345678901${suffix}|0`, aspects: { ...details.aspects, Finish: "Holo", Grade: "9", "Certification Number": "9990000" + suffix } };
        return createListingReviewer({ ...base, details: async () => copy, read: async () => structuredClone(value) })({
            ...input, listingId: copy.id, criteria: target });
    };
    const first = await row(2, 400, 0), second = await row(1, 420, 0), third = await row(3, 395, 30);
    assert.ok(supportedReview(first, target, true), JSON.stringify(first.warnings));
    assert.equal(first.resolvedIdentity?.find(f => f.field === "finish")?.source, "catalog");
    assert.equal(first.certificate?.status, "unavailable");
    assert.equal(first.certificate?.source, "seller");
    const picks = rankSlabs([third, second, first]);
    assert.deepEqual(picks.map(row => [row.total, row.alternative]), [[400, undefined], [420, "next"], [425, "third"]]);
    assert.match(picks[2]!.reason, /\$25\.00 more than the best deal/);
    assert.match(picks[0]!.reason, /\$20\.00/);
    assert.equal(rankSlabs([first, await row(4, 385, 15)])[1]?.alternative, "tie");
    assert.equal(rankSlabs([first, await row(5, 377, 2)])[0]!.total, 379);
    assert.equal((await row(6, 350, 0, observed, 94)).eligibleForComparison, false);
    const ambiguous = structuredClone(observed);
    ambiguous.printingAssessment.confidence = "medium";
    assert.equal((await row(6, 350, 0, ambiguous)).eligibleForComparison, false);
    const wrong = structuredClone(observed);
    wrong.printingAssessment.observations.find(o => o.feature === "anniversary-mark")!.value = "present";
    assert.equal((await row(7, 355, 0, wrong)).eligibleForComparison, false);
    const partial = (text: string, reading = observed) => ({ ...reading,
        labelViews: text ? [{ photoIndex: 1, text, certificate: null }] : [] });
    const gradeOnly = "MINT 9 PSA 12345678";
    assert.ok(supportedReview(await row(8, 400, 0, partial(gradeOnly)), target, true));
    for (const conflict of ["BASE SET 2", "LEGENDARY COLLECTION", "EVOLUTIONS", "CELEBRATIONS"])
        assert.equal((await row(8, 400, 0, partial(gradeOnly + " " + conflict))).eligibleForComparison, false);
    assert.equal((await row(8, 400, 0, partial(""))).eligibleForComparison, false);
    assert.equal((await row(8, 400, 0, partial(gradeOnly, wrong))).eligibleForComparison, false);
    assert.equal((await row(8, 400, 0, partial(gradeOnly, ambiguous))).eligibleForComparison, false);
});

test("label transcription, front and rear cert agreement, and PSA record conflicts", async () => {
    const { parsePsaRecord } = await import("../../server/search/graded/certificate.ts");
    const { supportedReview } = await import("../../shared/deals.ts");
    const target = parseCardSearch({ ...criteria, grader: "PSA", grade: "9" });
    const photo = slabReading();
    photo.observations = photo.observations.filter(item => item.field !== "finish");
    photo.printingAssessment.observations.find(o => o.feature === "copyright-line")!.evidence = "©1995, 96, 98 Nintendo";
    const front = { photoIndex: 1, text: "1999 POKEMON GAME #10 MEWTWO-HOLO MINT 9 PSA 01234567", certificate: "01234567" };
    const back = { photoIndex: 2, text: "PSA 01234567", certificate: "01234567" };
    const record = { IsValidRequest: true, ServerMessage: "Request successful", PSACert: {
        CertNumber: front.certificate, CardGrade: "MINT 9", Subject: "MEWTWO-HOLO", CardNumber: "10", Brand: "POKEMON GAME", Year: "1999" } };
    assert.equal(parsePsaRecord({ IsValidRequest: true, ServerMessage: "No data found" }, front.certificate), null);
    assert.equal(parsePsaRecord(record, "91234567"), null);
    const check = (views: import("../../server/search/graded/certificate.ts").LabelView[] = [front, back], overrides = {}, cert = front.certificate) => createListingReviewer({
        ...base, details: async () => ({ ...details, condition: "Graded", aspects: { ...details.aspects, "Certification Number": cert } }),
        read: async request => {
            assert.equal(request.schemaName, "listing_slab_label_v3");
            return { ...structuredClone(photo), labelViews: views };
        },
        certificate: async number => parsePsaRecord({ ...record, PSACert: { ...record.PSACert, ...overrides } }, number),
    })({ ...input, criteria: target });
    const good = await check();
    assert.equal(good.slabLabel?.text, front.text);
    assert.equal(good.certificate?.source, "photo");
    assert.equal(good.certificate?.status, "matched");
    assert.ok(supportedReview(good, target, true), JSON.stringify(good.warnings));
    for (const fields of [{ CardGrade: "8" }, { CardNumber: "11" }, { Subject: "MEW-HOLO" }, { Brand: "Pokemon Base Set 2" }, { Year: "2023" }, { Variety: "1st Edition" }, { Qualifier: "OC" }]) {
        const result = await check(undefined, fields);
        assert.equal(result.certificate?.status, "conflict", JSON.stringify(fields));
        assert.equal(supportedReview(result, target, true), false);
    }
    assert.equal((await check([front, { ...back, certificate: "01234568", text: "PSA 01234568" }])).eligibleForComparison, false);
    const typo = await check([front], {}, "01234568");
    assert.equal(typo.certificate?.number, front.certificate);
    assert.ok(supportedReview(typo, target, true));
    assert.match(typo.warnings.join(" "), /seller entered a different certificate/i);
    const sellerOnly = await check([{ ...front, certificate: null, text: "1999 POKEMON GAME #10 MEWTWO-HOLO MINT 9" }], { Subject: "MEW" });
    assert.equal(sellerOnly.certificate?.source, "seller");
    assert.equal(sellerOnly.certificate?.status, "inconclusive");
    assert.match(sellerOnly.warnings.join(" "), /different PSA record/);
    assert.ok(supportedReview(sellerOnly, target, true));
    assert.equal((await check([{ ...front, photoIndex: 10 }])).analysisOutcome, "invalid-response");
    for (const text of [front.text + " 1ST EDITION", front.text + " (OC)", ...["MINT 8", "NM-MT+ 8.5", "NM 7", "EX 5", "VG-EX 4", "FR 1.5"]
        .map(grade => front.text.replace("MINT 9", grade))])
        assert.equal((await check([{ ...front, text }])).eligibleForComparison, false, text);
});

test("CGC and Beckett label text can corroborate English Base Set without a seller set or a full Wizards line", async () => {
    const copy = { ...details, title: "Mewtwo 10/102", aspects: {}, condition: "Graded" };
    for (const [grader, grade, phrase] of [["CGC", "7", "CGC 1999 Pokemon Base Set NM 7"],
        ["CGC", "8.5", "CGC Pokemon Base Set NM/Mint+ 8.5"], ["BGS", "8.5", "BGS 1999 Pokemon Base NM-MT+ 8.5 Corners 9.5"]] as const) {
        const reading = slabReading(grader, grade);
        reading.observations = reading.observations.filter(item => item.source === "photo" && item.field !== "finish");
        reading.printingAssessment.observations.find(o => o.feature === "copyright-line")!.evidence = "©1995, 96, 98 Nintendo";
        const check = (text: string) => createListingReviewer({ ...base, details: async () => copy,
            read: async () => ({ ...structuredClone(reading), labelViews: [{ photoIndex: 1, text: text + " MEWTWO-HOLO Unlimited", certificate: null }] })
        })({ ...input, criteria: { ...criteria, grader, grade } });
        const review = await check(phrase);
        assert.equal(review.eligibleForComparison, true, phrase + JSON.stringify(review.warnings));
        assert.equal(review.resolvedIdentity?.find(row => row.field === "set")?.value, "Base Set");
        assert.equal(review.slabLabel?.finish, "holo");
        assert.equal(review.slabLabel?.edition, "unlimited");
        assert.equal((await check(phrase.replace(grade, "6"))).eligibleForComparison, false);
        assert.equal((await check(phrase.replace(grader, "PSA"))).eligibleForComparison, false);
        for (const wrong of ["BASE SET 2", "LEGENDARY COLLECTION", "Evolutions", "Celebrations"])
            assert.equal((await check(phrase + " " + wrong)).eligibleForComparison, false, wrong);
    }
});

test("graded receipt versions survive wording changes, require identical photo bytes and support previous schemas", async () => {
    const { slabReceiptVersions } = await import("../../server/search/identity-receipt.ts");
    const [key, ...legacy] = slabReceiptVersions("gpt-6-luna");
    assert.equal(key, createHash("sha256").update(JSON.stringify(["gpt-6-luna", "listing_slab_label_v3"])).digest("hex"));
    assert.equal(legacy[0], createHash("sha256").update(JSON.stringify(["gpt-6-luna", "listing_slab_label_v2"])).digest("hex"));
    assert.deepEqual(legacy.slice(1).map(version => version.slice(0, 8)), ["684dcac4", "fcc7dcf1"]);
    const target = { ...input, criteria: { ...criteria, grader: "PSA", grade: "9" } };
    const saved: IdentityReceipt[] = [];
    const reviewer = createListingReviewer({ ...base, read: async () => slabReading(), saveReceipt: async r => { saved.push(r); } });
    await reviewer(target);
    assert.equal(saved[0]?.analysisVersion, key);
    for (const version of [key, ...legacy]) {
        const old = structuredClone(saved[0]!);
        old.analysisVersion = version;
        if (version === legacy.at(-1)) delete old.labelViews;
        const reuse = createListingReviewer({ ...base, read: async () => assert.fail("unnecessary paid photo read"),
            receipt: async (_, requested) => requested === version ? old : null });
        assert.equal((await reuse(target)).eligibleForComparison, true);
    }
    const changed = createListingReviewer({ ...base, receipt: async () => saved[0]!,
        images: async urls => urls.map(url => ({ url, dataUrl: "changed" })), read: async () => slabReading("PSA", "8") });
    assert.equal((await changed(target)).eligibleForComparison, false);
});

test("grade and card identity come first, and an unreadable or partial serial cannot veto the label", async () => {
    const target = parseCardSearch({ ...criteria, grader: "PSA", grade: "9" });
    const copy = { ...details, condition: "Graded", aspects: { ...details.aspects, "Certification Number": "12345" } };
    const text = "PSA 1999 POKEMON GAME #10 MEWTWO-HOLO MINT 9";
    const check = (labelText: string, certificate: string | null) => createListingReviewer({
        ...base, details: async () => copy, certificate: async () => assert.fail("no readable number"),
        read: async request => {
            assert.match(request.instructions, /^Read the grading company and main numeric card grade FIRST/);
            assert.doesNotMatch(request.instructions, /FIRST CHECK, before anything else|Transcribe ALL/);
            assert.equal(Object.hasOwn(JSON.parse(request.prompt).itemSpecifics, "Certification Number"), false);
            const reading = slabReading();
            reading.observations = reading.observations.filter(o => o.field !== "grader" && o.field !== "grade");
            return { ...reading, labelViews: [{ photoIndex: 1, text: labelText, certificate }] };
        },
    })({ ...input, criteria: target });
    for (const serial of [null, "1234?", "91234567"]) {
        const result = await check(text, serial);
        assert.equal(result.eligibleForComparison, true, JSON.stringify(result.warnings));
        assert.equal(result.slabLabel?.grade, "9");
        assert.equal(result.certificate, undefined);
    }
    for (const ambiguous of ["PSA 10/102", "PSA Corners 9.5", "PSA AUTO MINT 9", "PSA NM 7", "MINT 9", "PSA 123456789"])
        assert.equal((await check(ambiguous, null)).eligibleForComparison, false, ambiguous);
});

test("final graded offer pricing uses the fresh quote without accepting changed photos, expired terms or a different destination", async () => {
    const { createDealEvaluator } = await import("../../server/search/deal-evaluation.ts");
    const { dealEvidenceKey } = await import("../../shared/deals.ts");
    const now = new Date();
    const copy = { ...details, price: 400, shipping: 0, retrievedAt: now.toISOString(), condition: "Graded" };
    const target = parseCardSearch({ ...criteria, grader: "PSA", grade: "9", maxPrice: 430 });
    const review = await createListingReviewer({ ...base, details: async () => copy, read: async () => slabReading() })({ ...input, criteria: target });
    const compare = (changes: Partial<ListingDetails>) => createDealEvaluator({ ready: async () => {}, destination: () => DEFAULT_SHIPPING_ZIP,
        now: () => now, context: async () => ({ version: 1, searchId: input.searchId, review, criteria: target }),
        details: async () => ({ ...copy, ...changes }), market: async () => [],
    })({ searchId: input.searchId, listingIds: [copy.id], criteria: target });
    const cheaper = await compare({ price: 375, shipping: 5 });
    assert.equal(cheaper.recommendations[0]?.total, 380);
    assert.equal(cheaper.evidence[0]?.key, dealEvidenceKey({ ...review, refreshedTerms: cheaper.gradedOffers![0]!.refreshedTerms }));
    assert.equal(review.refreshedTerms?.total, 400);
    for (const change of [{ price: 410, shipping: 21 }, { images: [details.images[1]!] }, { shippingDestination: "12345" },
        { retrievedAt: new Date(+now - 600_000).toISOString() }, { availability: "UNAVAILABLE" }, { shipping: null },
        { seller: { ...copy.seller!, feedbackPercentage: 92 } }] as Partial<ListingDetails>[]) {
        const result = await compare({ price: 380, ...change });
        assert.equal(result.recommendations.length, 0, JSON.stringify(change));
        assert.equal(result.gradedOffers![0]!.offerAvailable, false);
    }
});

test("a label read the photos leave unsure is marked so, and a second look reads the photos afresh", async () => {
    const target = { ...input, criteria: parseCardSearch({ ...criteria, grader: "PSA", grade: "9" }) };
    const offer = { ...details, condition: "Graded" };
    const reading = (symbol: { value: string; evidence: string }) => {
        const value = slabReading();
        Object.assign(value.printingAssessment.observations.find(item => item.feature === "expansion-symbol")!, symbol);
        return value;
    };
    const instructions: string[] = [], prompts: Record<string, unknown>[] = [];
    const reviewer = (output: ReturnType<typeof slabReading>) => createListingReviewer({ ...base, ...receiptStore(), details: async () => offer,
        read: async request => { instructions.push(request.instructions); prompts.push(JSON.parse(request.prompt)); return structuredClone(output); } });
    const blurred = reviewer(reading({ value: "unreadable", evidence: "The symbol area is hidden by glare." }));
    const first = await blurred(target);
    assert.equal(first.eligibleForComparison, false);
    assert.equal(first.labelUnsure, "printing");
    assert.equal(instructions.length, 1);
    await blurred(target);
    assert.equal(instructions.length, 1, "an ordinary repeat reuses the saved reading");
    await blurred(target, undefined, { secondLook: "printing" });
    assert.equal(instructions.length, 2, "a second look never reuses it");
    assert.match(instructions[1]!, /SECOND LOOK/);
    assert.doesNotMatch(instructions[0]!, /SECOND LOOK/);
    // Neither look is told what the seller says about the slab. A false grade there was read off the label.
    for (const prompt of prompts) assert.deepEqual([prompt.listingTitle, prompt.itemSpecifics], ["Graded Pokemon card", {}]);
    assert.deepEqual(prompts.map(prompt => prompt.closerLook), [undefined, undefined]);
    await blurred(target, undefined, { secondLook: "label" });
    assert.equal(prompts[2]!.closerLook, "slab-label", "a doubt about the label goes to the stronger model");
    const reprint = await reviewer(reading({ value: "present", evidence: "Base Set 2 symbol to the right of the art." }))(target);
    assert.equal(reprint.eligibleForComparison, false);
    assert.equal(reprint.labelUnsure, undefined, "a visible reprint mark is proof, not doubt");
});

for (const [index, kind] of (["stock-photo", "different-card", "no-grade", "variant-stamp"] as const).entries())
    test("a second opinion withholding evidence supersedes an optimistic grade: " + kind, async () => {
        const searchId = "c" + index + "3e726a-0323-442a-bd36-e57d5bed6015";
        const local = { ...input, searchId };
        const cache = analysisCache(request => {
            if (request.schemaName !== "listing_full_assessment_v2") return identity();
            if (JSON.parse(request.prompt).analysisMode !== "verify") return fullOutput();
            if (kind === "variant-stamp") {
                const reading = identity();
                reading.printingAssessment.observations.push({ feature: "variant-stamp", value: "present", photoIndices: [1], evidence: "PRERELEASE over the artwork" });
                return fullOutput(reading);
            }
            if (kind === "no-grade") return { ...fullOutput(), conditionAssessment: {
                ...condition(), condition: null, grade: null, cgcGrade: null, confidence: "low",
                summary: "Reflections obscure too much of the card to grade." } };
            return fullOutput(identity(), condition(), [{ kind, photoIndices: [1], evidence: "Photo evidence conflicts with the selected copy." }]);
        });
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, save: saveReviewContext, readSaved: readReviewContext });
        await reviewer(local);
        assert.equal((await reviewer({ ...local, mode: "deep" })).conditionAssessment?.grade, 8);
        const checked = await reviewer({ ...local, mode: "verify" });
        assert.equal(checked.eligibleForComparison, false);
        assert.equal(checked.conditionAssessment?.grade, null);
        if (kind !== "no-grade") assert.equal(checked.identityTriage, "rejected");
        const saved = (await readReviewContext(searchId, details.id))!.review;
        assert.equal(saved.eligibleForComparison, false);
        assert.equal(saved.conditionAssessment?.grade, null);
    });

test("Scyther: a contact graphic cannot disqualify two separately cited card faces", async () => {
    const { validateConditionReading } = await import("../../server/search/listing-review.ts");
    const graphic = "Promotional graphic asks viewers to contact seller for additional card photos; not a card view.";
    const check = (index: number, evidence: string, missingBack = false) => {
        const assessment = condition();
        assessment.coverage.back = !missingBack;
        assessment.findings.find(f => f.area === "surface")!.photoIndices = [1];
        return validateConditionReading({ conditionAssessment: assessment,
            identityConcerns: [{ kind: "stock-photo", photoIndices: [index], evidence }] }, 3);
    };
    assert.equal(check(3, graphic).assessment.grade, 8);
    assert.equal(check(3, graphic).concerns.length, 0);
    assert.equal(check(1, graphic).assessment.grade, null);
    assert.equal(check(3, graphic, true).assessment.grade, null);
    // The seller's own front and back are still there, so the borrowed picture says nothing about this copy.
    assert.equal(check(3, "Promotional graphic shows a stock image of the card.").assessment.grade, 8);
    assert.equal(check(1, "Photo 1 is a stock image of the card.").assessment.grade, null);
});

test("a raw second opinion cannot dispatch a Browse call reserved for final prices", async () => {
    const { reserveSearchBrowseRequest } = await import("../../server/ebay/search-budget.ts");
    const { withProviderContext } = await import("../../server/lib/provider-context.ts");
    const searchId = "44989cf6-6839-485f-8926-930eb3563278";
    let dispatched = 0;
    const browse = async () => {
        await reserveSearchBrowseRequest(async () => {});
        dispatched++;
        return details;
    };
    await withProviderContext({ searchId }, async () => {
        for (let i = 0; i < 20; i++) await browse();
    });
    const reviewer = createListingReviewer({ ...base, details: browse, read: async () => { throw new Error("unexpected AI call"); } });
    await assert.rejects(reviewer({ ...input, searchId, mode: "verify" }), /reserved for final price checks/);
    assert.equal(dispatched, 20);
    await withProviderContext({ searchId }, browse);
    assert.equal(dispatched, 21);
});

test("a delivery cost found after the full check makes the same reading comparable without another paid check", async () => {
    const cache = analysisCache(), local = { ...input, searchId: "0a3e726a-0323-442a-bd36-e57d5bed6015" };
    let shipping: number | null = null, clock = Date.parse("2026-11-27T18:00:00.000Z");
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, save: saveReviewContext, readSaved: readReviewContext,
        now: () => new Date(clock += 1_000), details: async () => ({ ...details, shipping }) });
    assert.equal((await reviewer({ ...local, mode: "initial" })).identityTriage, "plausible");
    const waiting = await reviewer({ ...local, mode: "deep" });
    assert.equal(waiting.conditionAssessment?.grade, 8);
    assert.equal(waiting.awaitingDelivery, true);
    assert.equal(waiting.eligibleForComparison, false);
    const paid = cache.calls.length;
    shipping = 4;
    const settled = await reviewer({ ...local, mode: "deep" });
    assert.equal(cache.calls.length, paid);
    assert.equal(settled.eligibleForComparison, true);
    assert.equal(settled.awaitingDelivery, undefined);
    assert.equal(settled.refreshedTerms?.total, 29);
    assert.equal(settled.conditionAssessment?.grade, 8);
    assert.deepEqual(settled.remainingQuestions?.filter(question => /delivery/i.test(question)), []);
    const saved = await readReviewContext(local.searchId, details.id);
    assert.equal(saved?.review.eligibleForComparison, true, "the comparison reads the saved review");
    assert.equal(saved?.review.refreshedTerms?.total, 29);
});

test("a seller's Heavily played that arrives with the delivery cost still lowers the grade", async () => {
    const reading: any = identity();
    reading.printingAssessment.observations = [...reading.printingAssessment.observations.filter((item: any) => item.feature !== "variant-stamp"),
        { feature: "variant-stamp", value: "absent", photoIndices: [1], evidence: "The artwork and border have no extra stamp." }];
    const cache = analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput(reading) : reading);
    const local = { ...input, searchId: "0a3e726a-0323-442a-bd36-e57d5bed6017" };
    let late: Partial<ListingDetails> = { shipping: null };
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...cache, save: saveReviewContext, readSaved: readReviewContext,
        details: async () => ({ ...details, ...late }) });
    await reviewer({ ...local, mode: "initial" });
    assert.equal((await reviewer({ ...local, mode: "deep" })).conditionAssessment?.grade, 8);
    const paid = cache.calls.length;
    late = { shipping: 4, cardCondition: "Heavily played (Poor)" };
    for (let round = 0; round < 2; round++) {
        const settled = await reviewer({ ...local, mode: "deep" });
        assert.equal(settled.conditionAssessment?.grade, 4);
        assert.equal(settled.photoAssessment?.grade, 8, "what the photos showed is kept");
        assert.equal(settled.eligibleForComparison, true);
        assert.deepEqual((await readReviewContext(local.searchId, details.id))?.review.conditionAssessment, settled.conditionAssessment);
    }
    assert.equal(cache.calls.length, paid);
});

test("a title without the set is settled by the photographed name and full number when the catalog has one such card", async () => {
    const name = "Pichu", number = "12/111", set = "Neo Genesis";
    const target = parseCardSearch({ name, set, number, finish: "holo", edition: "any" });
    const offer = { ...details, title: "Pichu Holo Neo Pokemon Card 12/111", aspects: {} };
    const only = { name, number, set, year: 2000, catalogId: "neo1-12", finishes: ["holo"], sourceUrl: "https://api.tcgdex.net/v2/en/cards/neo1-12" };
    const review = async (record: object | undefined, change: (photo: any) => void = () => {}, listed = offer) => {
        const photo: any = { ...identity(), unreadableFields: ["set", "year", "grade"], printingAssessment: { ...originalPrinting(), release: "other", observations: [
            { feature: "anniversary-mark", value: "absent", photoIndices: [1], evidence: "No Pikachu anniversary logo on the front." },
            { feature: "expansion-symbol", value: "present", photoIndices: [1], evidence: "A small star symbol below the artwork." },
            { feature: "edition-stamp", value: "absent", photoIndices: [1], evidence: "The area for the 1st Edition stamp is blank." },
            { feature: "variant-stamp", value: "absent", photoIndices: [1], evidence: "The artwork and border have no extra stamp." }] },
            observations: [["name", name], ["number", number], ["language", "English"], ["finish", "holo"], ["grader", "raw"]]
                .map(([field, value]) => ({ field, value, source: "photo", photoIndex: 1, evidence: `Printed ${field}: ${value}` })) };
        change(photo);
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...analysisCache(request => request.schemaName === "listing_full_assessment_v2" ? fullOutput(photo) : photo),
            details: async () => listed as ListingDetails, finishPrinting: async () => record as any });
        await reviewer({ ...input, criteria: target });
        return reviewer({ ...input, criteria: target, mode: "deep" });
    };
    const settled = await review(only);
    assert.deepEqual(settled.unresolvedFields, [], settled.warnings.join(" | "));
    assert.equal(settled.eligibleForComparison, true, settled.warnings.join(" | "));
    assert.equal(settled.resolvedIdentity?.find(item => item.field === "set")?.source, "catalog");
    const observed = (photo: any, feature: string) => photo.printingAssessment.observations.find((item: any) => item.feature === feature);
    const open: [string, object | undefined, ((photo: any) => void)?, typeof offer?][] = [
        ["no single card in the catalog", undefined],
        ["the catalog's card is in another set", { ...only, set: "Neo Destiny" }],
        ["anniversary logo not readable", only, photo => { observed(photo, "anniversary-mark").value = "unreadable"; }],
        ["anniversary logo", only, photo => { observed(photo, "anniversary-mark").value = "present"; }],
        ["another set's symbol", only, photo => { observed(photo, "expansion-symbol").evidence = "Team Rocket symbol below the artwork."; }],
        ["language not read", only, photo => { photo.observations = photo.observations.filter((item: any) => item.field !== "language"); }],
        ["number without its total", only, photo => { photo.observations.find((item: any) => item.field === "number").value = "12"; }],
        ["a wrong set and a third set's symbol", only, photo => { observed(photo, "expansion-symbol").evidence = "Team Rocket symbol below the artwork."; }, { ...offer, aspects: { Set: "Neo Destiny" } as any }],
        ["a wrong set and no single card in the catalog", undefined, undefined, { ...offer, aspects: { Set: "Neo Destiny" } as any }],
    ];
    for (const [why, record, change, listed] of open) assert.equal((await review(record, change, listed)).eligibleForComparison, false, why);
    // Dark Gengar 6/105, December 24: four sellers wrote Team Rocket, a set that ends at 82, and the reader named the tiny symbol after them.
    for (const symbol of ["A small star symbol below the artwork.", "Small Team Rocket symbol visible after the collector number."]) {
        const wrong = await review(only, photo => { observed(photo, "expansion-symbol").evidence = symbol; }, { ...offer, title: "Pichu 12/111 Team Rocket Holo", aspects: { Set: "Team Rocket" } as any });
        assert.equal(wrong.eligibleForComparison, true, `${symbol} ${wrong.warnings.join(" | ")}`);
        assert.ok(wrong.resolvedIdentity?.find(item => item.field === "set")?.sellerCorrections.length, "the strong grader has to read the number itself");
    }
});

test("a copy whose first grade misses the searched condition still waits for its delivery cost", async () => {
    const local = { ...input, searchId: "0a3e726a-0323-442a-bd36-e57d5bed6016", criteria: parseCardSearch({ ...criteria, condition: "lightly-played" }) };
    let shipping: number | null = null;
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...analysisCache(), save: saveReviewContext, readSaved: readReviewContext,
        details: async () => ({ ...details, shipping }) });
    await reviewer({ ...local, mode: "initial" });
    assert.equal((await reviewer({ ...local, mode: "deep" })).awaitingDelivery, true);
    shipping = 4;
    const settled = await reviewer({ ...local, mode: "deep" });
    assert.equal(settled.eligibleForComparison, false, "the first grade still says the wrong condition");
    assert.equal(anyCondition(settled).eligibleForComparison, true, "nothing else keeps it from the stronger AI");
});

test("a delivery cost that puts the total outside the price range, or a listing that ended, is never comparable", async () => {
    for (const [index, [bounds, change]] of ([[{ minPrice: 30 }, {}], [{ maxPrice: 28 }, {}], [{}, { availability: "UNAVAILABLE" }], [{}, { availability: "UNKNOWN" }]] as const).entries()) {
        const local = { ...input, searchId: `0a3e726a-0323-442a-bd36-e57d5bed602${index}`, criteria: parseCardSearch({ ...criteria, ...bounds }) };
        let live: Partial<ListingDetails> = { shipping: null };
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), ...analysisCache(), save: saveReviewContext, readSaved: readReviewContext,
            details: async () => ({ ...details, ...live }) });
        await reviewer({ ...local, mode: "initial" });
        assert.equal((await reviewer({ ...local, mode: "deep" })).awaitingDelivery, true);
        live = { shipping: 4, ...change };
        assert.equal((await reviewer({ ...local, mode: "deep" })).eligibleForComparison, false, JSON.stringify({ ...bounds, ...change }));
    }
});

test("a title that says Non-1st Edition makes no 1st Edition claim", async () => {
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), details: async () => ({ ...details, title: "Machamp 8/102 Non-1st Edition", aspects: {} }), read: async () => ({ observations: [], issues: [], unreadableFields: [] }) });
    const report = await reviewer({ ...input, mode: "initial" });
    assert.deepEqual(report.observations.filter(item => item.field === "edition" && item.source === "title"), []);
});

test("a starter deck Machamp is a 1st Edition by its stamp, whatever its copyright years say", async () => {
    // "1st ed machamp", December 25: about 150 of 188 checked copies stayed open, and the search ended with two picks.
    const run = async ({ card = { name: "Machamp", number: "8/102" }, stamp = "present", years = "\u00a91995, 96, 98 Nintendo, Creatures, GAMEFREAK. \u00a91999 Wizards", title = "Machamp 8/102 1st Edition", set = undefined as string | undefined, read = undefined as string | undefined } = {}) => {
        const mark = (feature: string, value: string, evidence: string) => ({ feature, value, photoIndices: [1], evidence });
        const target = parseCardSearch({ ...card, set: "Base Set", finish: "holo", edition: "first-edition", condition: "any" });
        const reader = createListingReviewer({ ...base, ...receiptStore(), details: async () => ({ ...details, title, aspects: set ? { Set: set } : {} }), read: async () => ({
            observations: Object.entries({ ...card, language: "English", finish: "holo" }).map(([field, value]) => ({ field, value, source: "photo", photoIndex: 1, evidence: "Photo shows " + value })).concat(read ? [{ field: "set", value: read, source: "title", photoIndex: null, evidence: read } as any] : []),
            issues: [], unreadableFields: ["year", "set", "edition", "grader", "grade"],
            printingAssessment: { release: "original-base-set", edition: null, confidence: "high", observations: [mark("anniversary-mark", "absent", "No Pikachu logo"), mark("expansion-symbol", "absent", "Blank"),
                mark("copyright-line", "present", years), mark("edition-stamp", stamp, "The stamp area below the artwork"), mark("artwork-shadow", "present", "Shadow at the right and lower edges"),
                mark("front-layout", "present", "Base Set layout"), mark("variant-stamp", "absent", "No other stamp")] } }) as any });
        const report = await reader({ ...input, criteria: target, mode: "initial" });
        return report.identityTriage === "rejected" ? "ruled out" : report.printingStatus;
    };
    for (const change of [{}, { stamp: "unreadable" }, { years: "\u00a91995, 96, 98, 99 Nintendo. \u00a91999 Wizards" }, { years: "\u00a91995, 96, 98 Nintendo. \u00a91999-2000 Wizards" }, { title: "Machamp Deck Exclusives 8/102 1st Edition", set: "Deck Exclusives", read: "Deck Exclusives" }])
        assert.equal(await run(change), "supported", JSON.stringify(change));
    // Any other card with a stamp and Unlimited years contradicts itself.
    assert.equal(await run({ card: { name: "Magneton", number: "9/102" }, title: "Magneton 9/102 1st Edition" }), "unresolved");
});

test("a 1st Edition stamp missed in the small first photo is settled by the full photos when the title says 1st Edition", async () => {
    const target = parseCardSearch({ name: "Dark Raichu", number: "83/82", set: "Team Rocket", finish: "holo", edition: "first-edition", condition: "any" });
    const seen = (stamp: "present" | "absent") => {
        const photo = (field: string, value: string) => ({ field, value, source: "photo", photoIndex: 1, evidence: "Photo shows " + value });
        const mark = (feature: string, value: string, evidence: string) => ({ feature, value, photoIndices: [1], evidence });
        return { observations: [...Object.entries({ name: "Dark Raichu", number: "83/82", language: "English", set: "Team Rocket", finish: "holo",
            edition: stamp === "present" ? "first-edition" : "unlimited" }).map(([field, value]) => photo(field, value))], issues: [], unreadableFields: ["year", "grader", "grade"],
        printingAssessment: { release: "other", edition: null, confidence: "high", observations: [mark("anniversary-mark", "absent", "No Pikachu logo"), mark("expansion-symbol", "present", "Team Rocket R symbol"),
            mark("copyright-line", "present", "1999-2000 Wizards"), mark("edition-stamp", stamp, "Stamp area below the artwork: " + stamp), mark("front-layout", "present", "Complete card front"), mark("variant-stamp", "absent", "No extra stamp")] } };
    };
    const look = async (title: string, full: "present" | "absent", first: "present" | "absent" = "absent") => {
        const store = receiptStore(), calls: string[] = [];
        const reviewer = createListingReviewer({ ...base, ...store, details: async () => ({ ...details, title, aspects: {} }), read: async (request: any) => {
            calls.push(request.schemaName);
            return request.schemaName === "listing_full_assessment_v2" ? fullOutput(seen(full) as any) : seen(first);
        } });
        const initial = await reviewer({ ...input, criteria: target });
        return { initial, deep: await reviewer({ ...input, criteria: target, mode: "deep" }), calls: calls.length };
    };
    for (const title of ["Dark Raichu 83/82 1st Edition Team Rocket Holo", "Dark Raichu 83/82 1st Ed. Holo", "First Edition Dark Raichu 83/82"]) {
        const found = await look(title, "present");
        assert.equal(found.initial.identityTriage, "plausible", title);
        assert.equal(found.initial.eligibleForComparison, false, title);
        assert.equal(found.deep.identityTriage, "plausible", title);
        assert.equal(found.deep.resolvedIdentity?.find(item => item.field === "edition")?.value, "first-edition", title);
        assert.equal(found.deep.eligibleForComparison, true, title);
        // The title only earns the closer look. The full photos can still show an Unlimited card.
        const unlimited = await look(title, "absent");
        assert.equal(unlimited.deep.identityTriage, "rejected", title);
        assert.equal(unlimited.deep.eligibleForComparison, false, title);
    }
    for (const title of ["Dark Raichu 83/82 Team Rocket Holo", "Dark Raichu 83/82 not 1st Edition", "Dark Raichu 83/82 1st Edition?", "Dark Raichu 83/82 Unlimited"]) {
        const plain = await look(title, "present");
        assert.equal(plain.initial.identityTriage, "rejected", title);
        assert.equal(plain.calls, 1, title);
    }
});

test("an Unlimited Base Set card misread as an early print in the small first photo is settled by the full photos", async () => {
    // Hitmonchan 7/102, December 21: the first look quoted a 99 that isn't printed on two Unlimited copies.
    const target = parseCardSearch({ name: "Hitmonchan", number: "7/102", set: "Base Set", finish: "holo", edition: "unlimited", condition: "any" });
    const early = "\u00a91995, 96, 98, 99 Nintendo, Creatures, GAMEFREAK. \u00a91999 Wizards.", late = early.replace(", 99 ", " ");
    const seen = (line: string) => {
        const photo = (field: string, value: string, evidence = "Photo shows " + value) => ({ field, value, source: "photo", photoIndex: 1, evidence });
        const mark = (feature: string, value: string, evidence: string) => ({ feature, value, photoIndices: [1], evidence });
        const edition = line === early ? "shadowless" : "unlimited";
        return { observations: [...Object.entries({ name: "Hitmonchan", number: "7/102", language: "English", set: "Base Set", finish: "holo" }).map(([field, value]) => photo(field, value)),
            photo("edition", edition, "No stamp; no frame shadow")], issues: [], unreadableFields: ["year", "grader", "grade"],
        printingAssessment: { release: "original-base-set", edition, confidence: "high", observations: [mark("anniversary-mark", "absent", "No Pikachu logo"), mark("expansion-symbol", "absent", "No symbol"),
            mark("copyright-line", "present", line), mark("edition-stamp", "absent", "No 1 / EDITION stamp"), mark("artwork-shadow", line === early ? "absent" : "present", "Right and lower edges of the frame"),
            mark("front-layout", "present", "Complete card front"), mark("variant-stamp", "absent", "No extra stamp")] } };
    };
    const look = async (title: string, full: string) => {
        const reviewer = createListingReviewer({ ...base, ...receiptStore(), details: async () => ({ ...details, title, aspects: {} }),
            read: async (request: any) => request.schemaName === "listing_full_assessment_v2" ? fullOutput(seen(full) as any) : seen(early) });
        const initial = await reviewer({ ...input, criteria: target });
        return { initial, deep: await reviewer({ ...input, criteria: target, mode: "deep" }) };
    };
    const found = await look("Hitmonchan 7/102 Base Set Rare Holo", late);
    assert.equal(found.initial.identityTriage, "plausible");
    assert.equal(found.deep.eligibleForComparison, true);
    const shadowless = await look("Hitmonchan 7/102 Base Set Rare Holo", early);
    assert.equal(shadowless.deep.identityTriage, "rejected", "the full photos can still show an early print");
    assert.equal(shadowless.deep.eligibleForComparison, false);
    assert.equal((await look("Hitmonchan 7/102 Shadowless Holo", early)).initial.identityTriage, "rejected", "the title agrees with the reading");
});

// Pichu 12/111 Neo Genesis, December 23: eight English holos were removed by these readings.
const pichu = parseCardSearch({ name: "Pichu", number: "12/111", set: "Neo Genesis", finish: "holo", edition: "any", condition: "any" });
type Mark = [value: string, evidence: string];
function pichuReading({ finish = "holo", foil = "Foil visible in illustration", set = "Neo Genesis", issues = [] as string[], confidence = "high",
    logo = ["absent", "No Pikachu anniversary logo"] as Mark, symbol = ["present", "Neo Genesis symbol beside collector number"] as Mark,
    edition = ["absent", "No 1 / EDITION stamp"] as Mark, stamp = ["absent", "No added event or promotional stamp"] as Mark | null } = {}) {
    const photo = (field: string, value: string, evidence = "Photo shows " + value) => ({ field, value, source: "photo", photoIndex: 1, evidence });
    const mark = (feature: string, [value, evidence]: Mark) => ({ feature, value, photoIndices: [1], evidence });
    return { observations: [photo("name", "Pichu"), photo("number", "12/111"), photo("language", "English"), photo("finish", finish, foil),
        { field: "set", value: set, source: "title", photoIndex: null, evidence: set }], issues, unreadableFields: ["year", "grader", "grade"],
    printingAssessment: { release: logo[0] === "present" ? "celebrations" : "other", edition: null, confidence, observations: [mark("anniversary-mark", logo), mark("expansion-symbol", symbol),
        mark("copyright-line", ["present", "1995-2000 Nintendo, Creatures, GAMEFREAK"]), mark("edition-stamp", edition), mark("front-layout", ["present", "Complete card front"]), ...(stamp ? [mark("variant-stamp", stamp)] : [])] } };
}
async function readPichu(first: ReturnType<typeof pichuReading>, full: ReturnType<typeof pichuReading>, title = "Pichu 12/111 Neo Genesis Holo Rare", images?: string[]) {
    const reviewer = createListingReviewer({ ...base, ...receiptStore(), details: async () => ({ ...details, title, aspects: {}, ...(images && { images }) }),
        read: async (request: any) => request.schemaName === "listing_full_assessment_v2" ? fullOutput(full as any) : first });
    return { initial: await reviewer({ ...input, criteria: pichu }), deep: await reviewer({ ...input, criteria: pichu, mode: "deep" }) };
}

test("a mistaken flag, logo, stamp, foil or series note doesn't remove the right card", async () => {
    const plain = pichuReading({ stamp: null });
    for (const [name, first, full, title] of [
        ["ordinary", plain, pichuReading()],
        ["a logo beside the set's own symbol", pichuReading({ stamp: null, issues: ["special-printing"], logo: ["present", "Yellow Pikachu logo with red 30 on cheek"] }), pichuReading()],
        ["a logo on a card not called a reprint", { ...pichuReading({ stamp: null, issues: ["special-printing"], logo: ["present", "Yellow Pikachu logo with red 25 on lower border"], symbol: ["present", "Set symbol visible beside collector number"] }), printingAssessment: { ...pichuReading({ stamp: null, logo: ["present", "Yellow Pikachu logo with red 25 on lower border"], symbol: ["present", "Set symbol visible beside collector number"] }).printingAssessment, release: "other" } }, pichuReading()],
        ["a special printing flag with nothing seen", pichuReading({ stamp: null, issues: ["special-printing"] }), pichuReading()],
        ["the 1st Edition stamp flagged as special", plain, pichuReading({ issues: ["special-printing"], edition: ["present", "Black 1 EDITION stamp below the artwork"], symbol: ["absent", "Rarity star only"] })],
        ["creases noted as a stamp", plain, pichuReading({ issues: ["special-printing"], stamp: ["present", "Numerous deep fold creases and crumpling visibly cross the card front."] })],
        ["a price sticker noted as a stamp", plain, pichuReading({ issues: ["special-printing"], stamp: ["present", "Turquoise stamp-like sticker marked MP- over the card front"] })],
        ["a condition mark noted as a stamp", plain, pichuReading({ issues: ["special-printing"], stamp: ["present", "Blue “MP-” stamp at the upper right"] })],
        ["foil only in the illustration", plain, pichuReading({ finish: "non-holo", foil: "Foil is visible within the illustration; surrounding card face is non-foil" })],
        ["the series in place of the set", plain, pichuReading({ set: "Neo" }), "Pichu Holo Neo 12/111"],
    ] as const) {
        const { initial, deep } = await readPichu(first, full, title);
        assert.equal(initial.identityTriage, "plausible", name);
        assert.equal(deep.identityTriage, "plausible", name);
        assert.notEqual(deep.verdict, "conflicting-evidence", name);
        // Without a catalog here, only the seller's words name the set, and "Neo" leaves it open.
        assert.equal(deep.eligibleForComparison, name !== "the series in place of the set", name);
    }
});

test("a stock photo flag removes a copy only when the listing has few photos", async () => {
    const flagged = pichuReading({ issues: ["stock-photo"] }), images = (count: number) => Array.from({ length: count }, (_, i) => `https://i.ebayimg.com/images/g/pichu${i}/s-l1600.jpg`);
    assert.equal((await readPichu(pichuReading({ stamp: null }), flagged, undefined, images(5))).deep.identityTriage, "plausible");
    assert.equal((await readPichu(pichuReading({ stamp: null }), flagged, undefined, images(2))).deep.identityTriage, "rejected");
});

test("a seen logo or added stamp, another number and a plain non-holo reading still count against a copy", async () => {
    const plain = pichuReading({ stamp: null });
    assert.equal((await readPichu(pichuReading({ stamp: null, logo: ["present", "Pikachu 25 anniversary logo"], symbol: ["absent", "No symbol"] }), pichuReading())).initial.identityTriage, "rejected");
    assert.equal((await readPichu(plain, pichuReading({ logo: ["present", "Pikachu 25 anniversary logo"] }))).deep.identityTriage, "rejected", "the full photos show the logo");
    for (const stamp of ["Prerelease stamp on the artwork", "League promo stamp with a scratch through it", "Prerelease stamp, partly under a sticker on the sleeve", "Red star stamp on the artwork"])
        assert.equal((await readPichu(plain, pichuReading({ stamp: ["present", stamp] }))).deep.identityTriage, "rejected", stamp);
    assert.equal((await readPichu(plain, pichuReading({ finish: "non-holo", foil: "No foil visible in the illustration" }))).deep.identityTriage, "rejected");
});
