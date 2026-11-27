import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import type { ConditionAssessment } from "../../shared/listing-review.ts";
import { validateConditionAssessment } from "../../server/search/listing-condition.ts";
import { listingSourceFingerprint } from "../../server/search/listing-source.ts";
import { createListingReviewer as createRealListingReviewer, createOfferRefresher as createRealOfferRefresher, selectReviewPhotos } from "../../server/search/listing-review.ts";
import { originalPrinting } from "./printing-fixture.ts";
import { publicListingAnalysisBody } from "../../server/ai/text.ts";
import { cacheScope } from "../../server/storage/repositories.ts";
import type { ReviewContext } from "../../server/search/review-context.ts";

const urls = Array.from({ length: 30 }, (_, n) => `https://i.ebayimg.com/images/g/photo${n}/s-l1600.jpg`);
// Older fixtures contain both kinds of observations; expose only the matching
// stage's fields to the new independent transports.
const createListingReviewer: typeof createRealListingReviewer = (overrides = {}) => createRealListingReviewer({ save: async (_search, _criteria, review) => review, ...overrides,
    ...(overrides.read && { read: async (body, signal) => {
        const output = await overrides.read!(body, signal);
        if (output && typeof output === "object" && "observations" in output && "conditionAssessment" in output) {
            const { conditionAssessment, ...identity } = output;
            return JSON.parse(body.prompt).analysisStage === "condition" ? { conditionAssessment, identityConcerns: [] } : identity;
        }
        return output;
    } }) });
const createOfferRefresher: typeof createRealOfferRefresher = (overrides = {}) => createRealOfferRefresher({ readSaved: async () => null, save: async (_search, _criteria, review) => review, ...overrides });
const details: ListingDetails = { id: "v1|120000000002|0", title: "1999 Mewtwo 10/102 Base Set Unlimited Holo", url: "https://www.ebay.com/itm/120000000002",
    images: urls.slice(0, 3), price: 25, shipping: 4, shippingDestination: null, buyingOption: "FIXED_PRICE", bids: 0, endTime: null,
    seller: { username: "fixture", feedbackPercentage: 99.9, feedbackScore: 100 }, condition: "Ungraded", cardCondition: null, conditionNotes: [], availability: "ACTIVE",
    aspects: { "Card Name": "Mewtwo", "Card Number": "10/102", Set: "Base Set", "Year Manufactured": "1999" } };
const input = { listingId: details.id, searchId: "a23e726a-0323-442a-bd36-e57d5bed6015", criteria: { name: "Mewtwo", number: "10/102", set: "Base Set", year: 1999, finish: "holo", edition: "unlimited", condition: "near-mint" } };
const assessment = (): ConditionAssessment => ({ condition: "near-mint", grade: 8, summary: "Clean front with slight whitening on the back edge.", confidence: "high",
    coverage: { front: true, back: true, surface: true }, findings: [
        { area: "front", detail: "Front is fully visible.", photoIndices: [1], severity: "none-visible" },
        { area: "back", detail: "Back is fully visible with slight whitening.", photoIndices: [2], severity: "minor" },
        { area: "surface", detail: "Clear angled surface view shows no obvious scratches.", photoIndices: [3], severity: "none-visible" },
    ] });
const reading = () => ({ observations: [
    { field: "name", value: "Mewtwo", source: "photo", photoIndex: 1, evidence: "Readable Mewtwo name" },
    { field: "number", value: "10/102", source: "photo", photoIndex: 1, evidence: "Printed 10/102" },
    { field: "language", value: "English", source: "photo", photoIndex: 1, evidence: "Attack text reads Psychic" },
    { field: "finish", value: "holo", source: "title", photoIndex: null, evidence: "Holo" },
    { field: "edition", value: "unlimited", source: "title", photoIndex: null, evidence: "Unlimited" },
], issues: [], unreadableFields: ["set", "year", "grader", "grade"], conditionAssessment: assessment(), printingAssessment: originalPrinting() });

test("condition grades need cited actual-copy front/back evidence and mint requires clear surface", () => {
    assert.equal(validateConditionAssessment(assessment(), 3).grade, 8);
    for (const changed of [
        { ...assessment(), coverage: { front: true, back: false, surface: true } },
        { ...assessment(), findings: assessment().findings.filter(item => item.area !== "back") },
        { ...assessment(), findings: [{ ...assessment().findings[0]!, photoIndices: [9] }] },
        { ...assessment(), grade: 8.5 },
        { ...assessment(), condition: "mint", grade: 9, coverage: { front: true, back: true, surface: false } },
        { ...assessment(), condition: "mint", grade: 10 },
        { ...assessment(), grade: 9, findings: assessment().findings.map(item => item.area === "back" ? { ...item, severity: "moderate" } : item) },
        { ...assessment(), grade: 8, findings: assessment().findings.map(item => item.area === "back" ? { ...item, severity: "major" } : item) },
    ]) assert.equal(validateConditionAssessment(changed, 3).grade, null);
    for (const issue of ["stock-photo", "multiple-cards"]) {
        const result = validateConditionAssessment(assessment(), 3, [issue]);
        assert.equal(result.grade, null); assert.equal(result.condition, null);
    }
    assert.equal(validateConditionAssessment(null, 3).grade, null);
});

test("identity, source and byte changes invalidate shared analysis while private terms stay separate", () => {
    const fingerprint = listingSourceFingerprint(details);
    assert.equal(listingSourceFingerprint({ ...details, price: 999, shipping: 8, shippingDestination: "12345" }), fingerprint);
    assert.equal(listingSourceFingerprint({ ...details, aspects: Object.fromEntries(Object.entries(details.aspects).reverse()) }), fingerprint);
    for (const changed of [{ ...details, id: "v1|120000000003|0" }, { ...details, title: details.title + " worn" },
        { ...details, conditionNotes: ["Small crease"] }, { ...details, images: [urls[4]!] }]) assert.notEqual(listingSourceFingerprint(changed), fingerprint);
    const jpeg = `data:image/jpeg;base64,${Buffer.from([255, 216, 255, 0]).toString("base64")}`;
    const request = { prompt: JSON.stringify({ listingId: details.id, sourceFingerprint: fingerprint, listingTitle: details.title,
        itemSpecifics: details.aspects, sellerCondition: "Ungraded", conditionNotes: [], photoOrder: [1], analysisMode: "initial", analysisStage: "identity" }),
        instructions: "public test prompt v1", schemaName: "listing_identity_reading_v1", schema: {}, images: [jpeg] };
    const body = publicListingAnalysisBody(request);
    assert.equal((body.input as any[])[0].content[1].image_url, jpeg, "the exact seller bytes reach the high-detail model input unchanged");
    assert.equal((body.input as any[])[0].content[1].detail, "high");
    const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
    for (const changed of [{ ...request, images: [jpeg.replace("/9j/AA==", "/9j/AQ==")] }, { ...request, instructions: "public test prompt v2" }])
        assert.notEqual(hash(publicListingAnalysisBody(changed)), hash(body));
    for (const key of ["criteria", "shippingDestination", "searchId", "budget", "chat"])
        assert.throws(() => publicListingAnalysisBody({ ...request, prompt: JSON.stringify({ ...JSON.parse(request.prompt), [key]: "private" }) }));
    const conditionRequest = { ...request, schemaName: "listing_condition_assessment_v1", prompt: JSON.stringify({ ...JSON.parse(request.prompt), analysisStage: "condition", analysisMode: "deep",
        identityEvidence: { name: "Mewtwo", number: "10/102", set: "Base Set", release: "original-base-set", edition: "unlimited" } }) };
    assert.notEqual(hash(publicListingAnalysisBody(conditionRequest)), hash(body), "identity and condition never share an analysis result");
    assert.throws(() => publicListingAnalysisBody({ ...conditionRequest, prompt: JSON.stringify({ ...JSON.parse(conditionRequest.prompt),
        identityEvidence: { ...JSON.parse(conditionRequest.prompt).identityEvidence, privateQuery: "secret" } }) }));
    assert.equal(cacheScope(`public-listing-analysis:v1:${hash(body)}`, "ownerA"), "public");
    assert.equal(cacheScope("public-listing-analysis:v1:unvalidated", "ownerA"), "owner:ownerA");
    assert.equal(cacheScope("card-listing-photo-review:v1:old", "ownerB"), "owner:ownerB");
});

test("initial sampling covers gallery ends, deep sampling is bounded, and duplicates retain best supplied resolution", () => {
    const initial = selectReviewPhotos(urls, "initial");
    assert.equal(initial.length, 6); assert.equal(initial[0], urls[0]); assert.equal(initial[1], urls[1]); assert.equal(initial.at(-1), urls.at(-1));
    const deep = selectReviewPhotos(urls, "deep");
    assert.equal(deep.length, 30); assert.equal(deep.at(-1), urls.at(-1));
    assert.deepEqual(selectReviewPhotos([urls[0]!.replace("1600", "225"), urls[0]!, "http://localhost/image"], "initial"), [urls[0]]);
});

test("a supported condition answers a seller gap and deeper mode reports actual coverage", async () => {
    let calls = 0;
    const reviewer = createListingReviewer({ ready: async () => {}, details: async () => details,
        images: async values => values.map(url => ({ url, dataUrl: "fixture" })), read: async body => {
            calls++; const prompt = JSON.parse(body.prompt);
            assert.equal(prompt.analysisMode, prompt.analysisStage === "identity" ? "initial" : "deep"); assert.equal(prompt.listingId, details.id);
            assert.equal(Object.hasOwn(prompt, "criteria"), false); assert.equal(Object.hasOwn(prompt, "searchId"), false);
            return reading();
        } });
    const result = await reviewer({ ...input, mode: "deep" });
    assert.equal(calls, 2); assert.equal(result.mode, "deep"); assert.equal(result.reviewStatus, "complete");
    assert.equal(result.reviewStage, "condition"); assert.equal(result.identityStatus, "confirmed"); assert.equal(result.conditionStatus, "complete");
    assert.equal(result.conditionAssessment?.grade, 8); assert.equal(result.availablePhotoCount, 3);
    assert.equal(result.eligibleForComparison, true);
    assert.equal(result.remainingQuestions?.includes("The card condition is not confirmed by the seller."), false);
    assert.equal(result.sourceFingerprint, listingSourceFingerprint(details));
    await assert.rejects(reviewer({ ...input, mode: "unknown" })); assert.equal(calls, 2);
});

test("missing condition evidence never produces a complete assessment or fabricated number", async () => {
    const reviewer = createListingReviewer({ ready: async () => {}, details: async () => details,
        images: async values => values.map(url => ({ url, dataUrl: "fixture" })), read: async () => ({ ...reading(), conditionAssessment: { ...assessment(), grade: null, coverage: { front: true, back: false, surface: false } } }) });
    const result = await reviewer({ ...input, mode: "deep" });
    assert.equal(result.verdict, "likely-match"); assert.equal(result.reviewStatus, "insufficient-evidence");
    assert.equal(result.conditionAssessment?.grade, null);
});

test("a useful full condition assessment without a number stays visible but cannot become a recommendation", async () => {
    const reviewer = createListingReviewer({ ready: async () => {}, details: async () => details,
        images: async values => values.map(url => ({ url, dataUrl: "fixture" })),
        read: async () => ({ ...reading(), conditionAssessment: { ...assessment(), grade: null, confidence: "medium" } }) });
    const result = await reviewer({ ...input, mode: "deep" });
    assert.equal(result.reviewStatus, "insufficient-evidence"); assert.equal(result.conditionAssessment?.grade, null);
    assert.equal(result.eligibleForComparison, false); assert.equal(result.needsFullReview, false);
});

test("AI-observed wear cannot pass a Near mint filter just because the seller claimed Near mint", async () => {
    const reviewer = createListingReviewer({ ready: async () => {}, details: async () => ({ ...details, cardCondition: "Near mint or better" }),
        images: async values => values.map(url => ({ url, dataUrl: "fixture" })),
        read: async () => ({ ...reading(), conditionAssessment: { ...assessment(), condition: "moderately-played", grade: 5 } }) });
    const result = await reviewer({ ...input, mode: "deep" });
    assert.equal(result.verdict, "likely-match"); assert.equal(result.eligibleForComparison, false);
    assert.ok(result.remainingQuestions?.includes("The visible condition does not meet your selected condition."));
    const any = await reviewer({ ...input, mode: "deep", criteria: { ...input.criteria, condition: "any" } });
    assert.equal(any.eligibleForComparison, true);
});

test("final offer refresh uses current terms, rejects mismatches and never invokes AI", async () => {
    let current = details, calls = 0;
    const refresh = createOfferRefresher({ details: async id => { calls++; assert.equal(id, details.id); return current; } });
    const result = await refresh(input);
    assert.equal(result.offerAvailable, true); assert.equal(result.refreshedTerms.total, 29);
    current = { ...details, availability: "UNAVAILABLE" };
    assert.equal((await refresh(input)).offerAvailable, false);
    current = { ...details, shipping: null };
    assert.equal((await refresh(input)).offerAvailable, false);
    current = { ...details, price: 100 };
    assert.equal((await refresh({ ...input, criteria: { ...input.criteria, maxPrice: 40 } })).offerAvailable, false);
    current = { ...details, seller: { ...details.seller!, feedbackPercentage: 90 } };
    const lowFeedback = await refresh(input);
    assert.equal(lowFeedback.offerAvailable, false);
    assert.equal(lowFeedback.sourceFingerprint, result.sourceFingerprint, "seller feedback is checked independently of photo evidence");
    current = { ...details, id: "v1|120000000003|0" };
    await assert.rejects(refresh(input), /did not match/);
    await assert.rejects(refresh({ ...input, mode: "deep" })); assert.equal(calls, 6);
});

test("a visible Celebrations logo hard-rejects a seller-mislabeled original, even with Any edition", async () => {
    let saved: ReviewContext | null = null;
    const output = reading();
    output.printingAssessment.release = "celebrations";
    output.printingAssessment.observations = output.printingAssessment.observations.map(item => item.feature === "anniversary-mark"
        ? { ...item, value: "present", evidence: "A Pikachu 25th anniversary logo is visible on the front." } : item);
    const reviewer = createListingReviewer({ ready: async () => {}, details: async () => details,
        images: async values => values.map(url => ({ url, dataUrl: "fixture" })), read: async () => output,
        save: async (_search, criteria, review) => { saved = { criteria, review }; return review; } });
    const result = await reviewer({ ...input, criteria: { ...input.criteria, edition: "any" } });
    assert.equal(result.analysisOutcome, "assessed"); assert.equal(result.verdict, "conflicting-evidence");
    assert.equal(result.printingStatus, "conflicting"); assert.equal(result.eligibleForComparison, false);
    assert.equal(result.needsFullReview, false); assert.ok(saved, "real incompatible evidence replaces a prior receipt");
});

test("technical deep failures retain the last usable server report; substantive new evidence replaces it", async () => {
    let output: unknown = reading(), saved: ReviewContext | null = null, saves = 0;
    const reviewer = createListingReviewer({ ready: async () => {}, details: async () => details,
        images: async values => values.map(url => ({ url, dataUrl: "fixture" })), read: async () => output,
        save: async (_search, criteria, review) => {
            if (saved?.review.reviewStage === "condition" && review.reviewStage === "identity" && review.verdict !== "conflicting-evidence") return saved.review;
            saves++; saved = { criteria, review }; return review;
        } });
    const initial = await reviewer({ ...input, mode: "deep" });
    assert.equal(initial.eligibleForComparison, true);
    output = { ...reading(), conditionAssessment: { arbitrary: true } };
    const failed = await reviewer({ ...input, mode: "deep" });
    assert.equal(failed.analysisOutcome, "invalid-response"); assert.equal(saves, 2);
    assert.equal((saved as unknown as ReviewContext).review, initial);
    output = { ...reading(), observations: reading().observations.map(item => item.field === "name" ? { ...item, value: "Charizard" } : item) };
    const conflict = await reviewer({ ...input, mode: "deep" });
    assert.equal(conflict.analysisOutcome, "assessed"); assert.equal(conflict.verdict, "conflicting-evidence");
    assert.equal(saves, 3); assert.equal((saved as unknown as ReviewContext).review, conflict);
});

test("full review exposes every distinct supplied photo and counts actual loader successes", async () => {
    let sent = 0, requested = 0;
    const gallery = [...urls, urls[0]!.replace("1600.jpg", "225.webp?set_id=1")];
    const reviewer = createListingReviewer({ ready: async () => {}, details: async () => ({ ...details, images: gallery }),
        images: async values => { requested = values.length; return values.filter((_, index) => index !== 7).map(url => ({ url, dataUrl: "fixture" })); },
        read: async body => { sent = body.images.length; return reading(); } });
    const result = await reviewer({ ...input, mode: "deep" });
    assert.equal(requested, 30); assert.equal(sent, 29);
    assert.equal(result.availablePhotoCount, 30); assert.equal(result.reviewedPhotoCount, 29);
    assert.equal(result.photos.length, 29);
    assert.equal(result.reviewStatus, "insufficient-evidence"); assert.equal(result.eligibleForComparison, false);
    assert.deepEqual(result.photoCoverage, { attempted: 30, failed: 1, omitted: 0, duplicates: 1 });
});

test("byte-identical seller views count once and do not prevent a fully covered final review", async () => {
    const reviewer = createListingReviewer({ ready: async () => {}, details: async () => ({ ...details, images: urls.slice(0, 4) }),
        images: async values => Object.assign(values.slice(0, 3).map(url => ({ url, dataUrl: "fixture" })), {
            audit: { attempted: 4, failed: 0, omitted: 0, duplicates: [{ url: values[3]!, duplicateOf: values[0]! }] },
        }), read: async () => reading() });
    const result = await reviewer({ ...input, mode: "deep" });
    assert.equal(result.availablePhotoCount, 3); assert.equal(result.reviewedPhotoCount, 3);
    assert.equal(result.reviewStatus, "complete"); assert.equal(result.eligibleForComparison, true);
    assert.deepEqual(result.photoCoverage, { attempted: 4, failed: 0, omitted: 0, duplicates: 1 });
});

test("mint 9 permits a very minor visible flaw with complete area evidence; absent detail never becomes a 10", () => {
    const mint = { ...assessment(), condition: "mint" as const, grade: 9, findings: [...assessment().findings,
        ...["corners", "edges", "centering"].map(area => ({ area, detail: "Clearly visible and clean.", photoIndices: [1, 2], severity: "none-visible" }))] };
    assert.equal(validateConditionAssessment(mint, 3).grade, 9);
    assert.equal(validateConditionAssessment({ ...mint, grade: 10 }, 3).grade, null);
    assert.equal(validateConditionAssessment({ ...mint, findings: mint.findings.filter(item => item.area !== "centering") }, 3).grade, null);
    assert.equal(validateConditionAssessment({ ...assessment(), condition: "damaged", grade: 8 }, 3).grade, null);
});

test("final refresh keeps solved metadata gaps solved and saves fresh trusted terms without retaining stale eligibility", async () => {
    let saved: ReviewContext | null = null;
    const reviewer = createListingReviewer({ ready: async () => {}, details: async () => details,
        images: async values => values.map(url => ({ url, dataUrl: "fixture" })), read: async () => reading(),
        save: async (_search, criteria, review) => { saved = { criteria, review }; return review; } });
    await reviewer({ ...input, mode: "deep" });
    let current = { ...details, price: 28 };
    const refresh = createOfferRefresher({ details: async () => current, readSaved: async () => saved,
        save: async (_search, criteria, review) => { saved = { criteria, review }; return review; } });
    const fresh = await refresh(input);
    assert.equal(fresh.refreshedTerms.total, 32);
    assert.deepEqual(fresh.reasons, []);
    assert.equal((saved as unknown as ReviewContext).review.refreshedTerms?.total, 32);
    assert.equal((saved as unknown as ReviewContext).review.eligibleForComparison, true);
    current = { ...current, seller: { ...current.seller!, feedbackPercentage: 90 } };
    assert.equal((await refresh(input)).offerAvailable, false);
    assert.equal((saved as unknown as ReviewContext).review.eligibleForComparison, false);
    current = { ...details, price: 28, images: [urls[5]!] };
    await refresh(input);
    assert.equal((saved as unknown as ReviewContext).review.eligibleForComparison, false);
    assert.match((saved as unknown as ReviewContext).review.remainingQuestions!.join(" "), /evidence changed/);
});
