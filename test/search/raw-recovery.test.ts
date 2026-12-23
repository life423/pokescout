import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { admitSearchReview, loadSearchInventory, restoreRawReviews, saveSearchInventory, saveSearchWorkPlan } from "../../server/search/search-work-plan.ts";
import { createSearchRuns, type SearchRunDependencies } from "../../server/search/search-run.ts";
import { readReviewContext, saveReviewContext } from "../../server/search/review-context.ts";
import { configuredShippingZip } from "../../server/ebay/shipping-destination.ts";
import { dealCriteriaKey, dealEvidenceKey } from "../../shared/deals.ts";
import type { CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { ListingReview, ListingReviewRequest } from "../../shared/listing-review.ts";
import type { SearchRunEvent } from "../../shared/search-pipeline.ts";
import { clearStampArea } from "./printing-fixture.ts";

const criteria = parseCardSearch({ name: "Lugia", grader: "raw" });
const id = "v1|123456789012|0", searchId = "0d6c1a3e-8f7b-4a2c-9e1d-5b4a3c2d1e0f";
const plan = { version: 1, searchId, criteria, identityCandidateIds: [id], identityAdmittedIds: [id], conditionAdmittedIds: [id] } as any;
const data = { verified: [], candidates: [{ id, sourceFingerprint: "source" }] } as any;
const review = { listingId: id, sourceFingerprint: "source", analysisOutcome: "assessed", mode: "deep", reviewStatus: "complete", identityAnalysis: "full-photo-assessment" } as any;

test("recovery reuses a completed matching assessment", async () => {
    const seed = await restoreRawReviews(plan, data, async () => ({ criteria, review }));
    assert.equal(seed[id]?.result, review);
    const withheld = { ...review, reviewStage: "condition", reviewStatus: "insufficient-evidence" };
    assert.deepEqual((await restoreRawReviews(plan, data, async () => ({ criteria, review: withheld })))[id], { result: withheld });
    const prior = { ...review, reviewStage: "identity" };
    assert.deepEqual((await restoreRawReviews(plan, data, async () => ({ criteria, review: prior })))[id], { result: prior, unresolvedStage: "deep" });
    const identityOnly = { ...plan, conditionAdmittedIds: [] };
    assert.deepEqual((await restoreRawReviews(identityOnly, data, async () => null))[id], { unresolvedStage: "initial" });
});

test("recovery isolates missing, changed, or interrupted evidence without admitting a retry", async () => {
    for (const saved of [null, { criteria, review: { ...review, sourceFingerprint: "changed" } },
        { criteria, review: { ...review, reviewStage: "condition", reviewStatus: undefined } },
        { criteria, review: { ...review, mode: "initial" } },
        { criteria: { ...criteria, name: "Mewtwo" }, review }]) {
        const seed = await restoreRawReviews(plan, data, async () => saved as any);
        assert.equal(seed[id]?.unresolvedStage, "deep");
        assert.equal(seed[id]?.result, saved?.review.mode === "initial" ? saved.review : undefined);
    }
    const seed = await restoreRawReviews(plan, { ...data, candidates: [{ id }] }, async () => ({ criteria, review }), async () => null);
    assert.deepEqual(seed[id], { unresolvedStage: "deep" });
});

test("an interrupted Browse append retains the published inventory and never admits unknown rows", async () => {
    const searchId = randomUUID(), second = "v1|123456789013|0";
    const first = { ...data, searchId, identityCandidateIds: [id] };
    await saveSearchWorkPlan(first, criteria);
    await saveSearchInventory(first);
    await admitSearchReview({ searchId, listingId: id, criteria });
    await saveSearchWorkPlan({ ...first, candidates: [...first.candidates, { id: second }], identityCandidateIds: [id, second] }, criteria, true);
    const saved = await loadSearchInventory(searchId);
    assert.deepEqual(saved.data.identityCandidateIds, [id]);
    assert.equal(saved.data.partialReason, "stream-ended-early");
    assert.deepEqual("seed" in saved && saved.seed[id], { unresolvedStage: "initial" });
    await admitSearchReview({ searchId, listingId: second, criteria });
    await assert.rejects(loadSearchInventory(searchId), /inventory for a started photo check is missing/);
});

for (const restart of [false, true]) test(`[critical:find-photo-recovery] disconnected review resumes unstarted work once after ${restart ? "server restart" : "worker stop"}`, { timeout: 15000 }, async () => {
    const searchId = randomUUID(), checkedAt = new Date().toISOString(), shippingDestination = configuredShippingZip();
    const target = parseCardSearch({ name: "Squirtle", number: "63/102", set: "Base Set", year: 1999, edition: "first-edition", condition: "mint-or-near-mint" });
    const rows: SearchListing[] = [1, 2, 3].map(n => ({ id: `v1|${123456789010 + n}|0`, title: `Squirtle 63/102 copy ${n}`, url: `https://www.ebay.com/itm/${123456789010 + n}`,
        price: n, shipping: 0, total: n, checkedAt, image: null, sourceFingerprint: String(n).repeat(64),
        seller: null, condition: "Ungraded", match: "candidate", reasons: [] }));
    const [first, interrupted, last] = rows.map(row => row.id);
    const data: CardSearchResponse = { mode: "comparison", query: "Squirtle", searchId, checkedAt, shippingDestination, totalFound: 3, searched: 3,
        excluded: 0, detailChecks: 0, identityCandidateIds: rows.map(row => row.id), candidates: rows, verified: [], best: null, notice: "" };
    const billed: string[] = [], inFlight = Promise.withResolvers<void>();
    const deps: Partial<SearchRunDependencies> = {
        workers: 1, search: async () => {
            await saveSearchWorkPlan(data, target); await saveSearchInventory(data); return data;
        },
        review: async (body, signal) => {
            const { listingId, mode } = body as ListingReviewRequest;
            const row = rows.find(row => row.id === listingId)!;
            // Simulate the charge at dispatch, before the answer is durably saved.
            billed.push(`${mode}:${listingId}`);
            if (mode === "deep" && listingId === interrupted) {
                inFlight.resolve();
                await new Promise<never>((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }));
            }
            const deep = mode === "deep";
            const report: ListingReview = { listingId, mode, checkedAt, sourceFingerprint: row.sourceFingerprint, analysisOutcome: "assessed",
                reviewStatus: "complete", reviewStage: deep ? "condition" : "identity", identityAnalysis: deep ? "full-photo-assessment" : "standard",
                verdict: "likely-match", identityStatus: "confirmed", identityTriage: "plausible", printingStatus: "supported", unresolvedFields: [],
                conditionStatus: deep ? "complete" : "not-reviewed", eligibleForComparison: deep, printingAssessment: clearStampArea(),
                summary: "Synthetic reading", observations: [], limitations: "", warnings: [], photos: [{ index: 1, url: "front" }, { index: 2, url: "back" }],
                availablePhotoCount: 2, reviewedPhotoCount: 2, photoCoverage: { attempted: 2, failed: 0, omitted: 0, duplicates: 0 },
                refreshedTerms: { availability: "ACTIVE", price: row.price, shipping: 0, total: row.total, checkedAt, shippingDestination },
                ...(deep && { conditionAssessment: { grade: 8, cgcGrade: 8, condition: "near-mint", confidence: "high", summary: "Minor edge wear",
                    coverage: { front: true, back: true, surface: true }, findings: [
                        ...(["front", "back", "surface"] as const).map(area => ({ area, detail: "Clear view", severity: "none-visible" as const, photoIndices: [area === "back" ? 2 : 1] })),
                        { area: "edges", detail: "Minor edge wear", severity: "minor", photoIndices: [2] }] } }) };
            await saveReviewContext(searchId, target, report);
            return (await readReviewContext(searchId, listingId))!.review;
        },
        refresh: async body => {
            const { listingId } = body as ListingReviewRequest;
            const saved = (await readReviewContext(searchId, listingId))!.review;
            return { listingId, refreshedTerms: saved.refreshedTerms!, offerAvailable: true, sourceFingerprint: saved.sourceFingerprint!, reasons: [] };
        },
        compare: async body => {
            const { listingIds } = body as { listingIds: string[] };
            assert.deepEqual(listingIds, [first, last]);
            const receipts = await Promise.all(listingIds.map(async id => (await readReviewContext(searchId, id))!.review));
            return { status: "complete", basis: "current-offer-comparison", checkedAt, searchId, criteriaKey: dealCriteriaKey(target), shippingDestination,
                evaluatedListingIds: listingIds, excludedListingIds: [], marketComparisons: [], notice: "",
                evidence: receipts.map(review => ({ listingId: review.listingId, key: dealEvidenceKey(review) })),
                recommendations: [{ listingId: first!, sourceFingerprint: receipts[0]!.sourceFingerprint!, total: 1, reason: "Fixture pick", label: "best-overall" }] };
        },
    };
    const runs = createSearchRuns(deps);
    await runs.start(searchId, { kind: "new", criteria: target });
    const live: SearchRunEvent[] = [];
    const viewer = runs.watch(searchId, event => live.push(event))!;
    await inFlight.promise;
    viewer.close();
    await runs.start(searchId, { kind: "continue" });
    const reattached = runs.watch(searchId, () => {})!;
    assert.ok(live.some(e => e.type === "reviewed" && e.listingId === first && e.entry.result?.mode === "deep"));
    runs.stop(searchId); await reattached.done;
    const chargedBeforeResume = billed.length;
    const resumed = restart ? createSearchRuns(deps) : runs;
    await Promise.all([resumed.start(searchId, { kind: "continue" }), resumed.start(searchId, { kind: "continue" })]);
    const events: SearchRunEvent[] = [];
    await resumed.watch(searchId, event => events.push(event))!.done;
    assert.deepEqual(billed.slice(chargedBeforeResume), [`initial:${last}`, `deep:${last}`]);
    assert.equal(billed.length, new Set(billed).size, "each simulated charge belongs to a unique listing and stage");
    const pending = events.findIndex(e => e.type === "started" && e.listingId === last);
    assert.ok(pending > events.findIndex(e => e.type === "reviewed" && e.listingId === first));
    const end = events.at(-1);
    assert.ok(end?.type === "outcome");
    assert.equal(end.outcome.reviews[interrupted!]!.unresolvedStage, "deep");
    assert.equal(end.outcome.reviews[interrupted!]!.result?.mode, "initial");
    assert.equal(end.outcome.evaluation?.recommendations[0]?.listingId, first, end.outcome.note);
    assert.equal(end.outcome.canContinue, false);
    assert.ok(resumed.replayable(searchId));
});
