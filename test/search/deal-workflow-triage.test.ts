import { clearStampArea } from "./printing-fixture.ts";
import assert from "node:assert/strict";
import test from "node:test";
import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";
import { dealCriteriaKey, dealEvidenceKey, supportedQuality } from "../../shared/deals.ts";
import { runDealWorkflow, type WorkflowServices, type WorkflowEvents } from "../../server/search/deal-workflow.ts";
import type { ReviewEntry } from "../../shared/search-pipeline.ts";

const at = "2026-11-27T18:00:00.000Z", zip = "60601";
const broad: CardSearchRequest = { name: "Shining Magikarp", condition: "any", grader: "raw", finish: "any", edition: "any", minPrice: null, maxPrice: null };
const neo: CatalogChoice = { catalogId: "neo3-66", name: "Shining Magikarp", number: "66/64", set: "Neo Revelation", year: 2001,
    finishes: ["holo"], sourceUrl: "https://api.tcgdex.net/v2/en/cards/neo3-66" };
const celebrations: CatalogChoice = { ...neo, catalogId: "cel25c-66", set: "Celebrations: Classic Collection", year: 2021 };
const target = (card: CatalogChoice): CardSearchRequest => ({ ...broad, name: card.name, set: card.set, number: card.number, finish: "holo" });

function harness(observed: CatalogChoice[], triaged: (CatalogChoice | undefined)[] = observed) {
    const rows: SearchListing[] = observed.map((_card, index) => ({
        id: `v1|12000000000${index + 1}|0`, title: "Seller's card description", url: `https://www.ebay.com/itm/12000000000${index + 1}`,
        image: "https://i.ebayimg.com/images/g/front/s-l1600.jpg", images: ["https://i.ebayimg.com/images/g/front/s-l1600.jpg", "https://i.ebayimg.com/images/g/back/s-l1600.jpg"],
        sourceFingerprint: String(index + 1).repeat(64), checkedAt: at, detailStatus: "refreshed", price: 100 + index, shipping: 0, total: 100 + index,
        seller: { username: `seller${index}`, feedbackPercentage: 99.8, feedbackScore: 500 }, condition: "Ungraded", match: "candidate", reasons: [],
    }));
    const data: CardSearchResponse = { searchId: "a23e726a-0323-442a-bd36-e57d5bed6015", query: broad.name, checkedAt: at, shippingDestination: zip,
        mode: "discovery", searched: rows.length, totalFound: rows.length, detailChecks: rows.length, identityCandidateIds: rows.map(row => row.id), excluded: 0,
        verified: [], candidates: rows, best: null, notice: "Offline fixture" };
    const latest: Record<string, ReviewEntry> = {}, fullReads = new Map<string, number>(), savedFull = new Map<string, ListingReview>();
    const assessmentTargets: CardSearchRequest[] = [], compared: string[][] = [];
    const report = (row: SearchListing, card: CatalogChoice | undefined, criteria: CardSearchRequest, full: boolean): ListingReview => {
        const conflict = full && card && Boolean(criteria.set && criteria.set !== card.set || criteria.number && criteria.number !== card.number);
        return { listingId: row.id, sourceFingerprint: row.sourceFingerprint, checkedAt: at, mode: full ? "deep" : "initial",
            identityAnalysis: full ? "full-photo-assessment" : "standard", identityTriage: conflict ? "rejected" : "plausible",
            identityStatus: conflict ? "conflicting" : full && card ? "confirmed" : "unresolved", verdict: conflict ? "conflicting-evidence" : full ? "likely-match" : "unclear",
            analysisOutcome: "assessed", reviewStage: full ? "condition" : "identity", conditionStatus: full ? "complete" : "not-reviewed",
            reviewStatus: full && !conflict ? "complete" : "insufficient-evidence", printingAssessment: clearStampArea(), printingStatus: conflict ? "conflicting" : full ? "not-required" : "unresolved",
            identifiedCard: card, resolvedCriteria: card ? { ...criteria, name: card.name, set: card.set, number: card.number, finish: "holo" } : undefined,
            unresolvedFields: full && card ? [] : ["set"], needsFullReview: !full, eligibleForComparison: full && !conflict,
            summary: "Synthetic photo assessment", observations: [], warnings: [], remainingQuestions: [], limitations: "Offline fixture",
            photos: row.images!.map((url, index) => ({ url, index: index + 1 })), reviewedPhotoCount: 2, availablePhotoCount: 2,
            photoCoverage: { attempted: 2, failed: 0, omitted: 0, duplicates: 0 },
            ...(full && { conditionAssessment: { condition: "near-mint", grade: 8, cgcGrade: 8.5, confidence: "high", summary: "Minor edge touch.",
                coverage: { front: true, back: true, surface: true }, findings: [
                    { area: "edges", severity: "minor", detail: "Minor edge touch.", photoIndices: [2] },
                    { area: "front", severity: "none-visible", detail: "Front visible.", photoIndices: [1] },
                    { area: "back", severity: "minor", detail: "Minor edge touch on back.", photoIndices: [2] }] } }),
            refreshedTerms: { price: row.price, shipping: row.shipping, total: row.total, checkedAt: at, shippingDestination: zip, availability: "ACTIVE" },
        };
    };
    const events: WorkflowEvents = { phase() {}, started() {}, resolved() {}, reviewed(id, entry) { latest[id] = entry; } };
    const services: WorkflowServices = {
        review: async (row, criteria, mode) => {
            const index = rows.findIndex(candidate => candidate.id === row.id);
            if (mode === "initial" && !savedFull.has(row.id)) return report(row, triaged[index], criteria, false);
            if (mode !== "initial") {
                assessmentTargets.push({ ...criteria });
                if (!savedFull.has(row.id)) fullReads.set(row.id, (fullReads.get(row.id) ?? 0) + 1);
            }
            const result = report(row, observed[index], criteria, true);
            savedFull.set(row.id, result);
            return result;
        },
        refresh: async row => ({ listingId: row.id, sourceFingerprint: row.sourceFingerprint!, offerAvailable: true, reasons: [], refreshedTerms: latest[row.id]!.result!.refreshedTerms! }),
        compare: async (criteria, ids) => {
            compared.push(ids);
            const first = latest[ids[0]!]!.result!;
            return { status: "complete", searchId: data.searchId, criteriaKey: dealCriteriaKey(criteria), shippingDestination: zip, checkedAt: at, basis: "current-offer-comparison",
                recommendations: [{ listingId: first.listingId, label: "best-overall", reason: "Supported condition for the delivered price.", sourceFingerprint: first.sourceFingerprint!, total: first.refreshedTerms!.total! }],
                evaluatedListingIds: ids, excludedListingIds: [], evidence: ids.map(listingId => ({ listingId, key: dealEvidenceKey(latest[listingId]!.result!) })), marketComparisons: [], notice: "Offline fixture" };
        },
    };
    return { data, rows, services, events, report, fullReads, assessmentTargets, compared, latest };
}

test("a corrected printing remains identified when missing back evidence prevents comparison", async () => {
    const f = harness([neo], [celebrations]), read = f.services.review;
    f.services.review = async (...args) => {
        const r = await read(...args);
        if (r.conditionAssessment) r.conditionAssessment.findings = r.conditionAssessment.findings.filter(f => f.area !== "back");
        return r;
    };
    const result = await runDealWorkflow(f.data, broad, f.services, f.events, new AbortController().signal);
    assert.equal(result.criteria.set, neo.set);
    assert.equal(result.reviews[f.rows[0]!.id]?.result?.identifiedCard?.catalogId, neo.catalogId);
    assert.equal(result.status, "no-eligible");
    assert.equal(f.compared.length, 0);
});

test("a plausible catalog guess cannot become the target before full photos correct its printing", async () => {
    const f = harness([neo], [celebrations]);
    const result = await runDealWorkflow(f.data, broad, f.services, f.events, new AbortController().signal);
    assert.equal(result.status, "complete");
    assert.equal(result.criteria.set, neo.set);
    assert.equal(f.assessmentTargets[0]?.set, undefined, "The closer reading must keep the original broad request, not the first-photo guess");
    assert.equal(f.fullReads.get(f.rows[0]!.id), 1);
    assert.equal(f.compared.length, 1);
});

test("one provisional group can become two definitive printings and must pause for selection", async () => {
    const f = harness([neo, celebrations], [neo, neo]);
    const first = await runDealWorkflow(f.data, broad, f.services, f.events, new AbortController().signal);
    assert.equal(first.status, "needs-selection");
    assert.deepEqual(new Set(first.groups.map(group => group.card.set)), new Set([neo.set, celebrations.set]));
    assert.equal(f.compared.length, 0);
    const selected = first.groups.find(group => group.card.set === neo.set)!;
    const second = await runDealWorkflow(f.data, broad, f.services, f.events, new AbortController().signal, { selected, seed: first.reviews });
    assert.equal(second.status, "complete");
    assert.deepEqual(second.evaluation?.evaluatedListingIds, [f.rows[0]!.id]);
    assert.equal([...f.fullReads.values()].reduce((sum, count) => sum + count, 0), 2, "Selecting a full-photo printing must reuse its saved assessment");
});

test("a broad plausible listing without catalog metadata receives full assessment and resolves automatically", async () => {
    const f = harness([neo], [undefined]);
    const result = await runDealWorkflow(f.data, broad, f.services, f.events, new AbortController().signal);
    assert.equal(result.status, "complete");
    assert.equal(result.criteria.number, neo.number);
    assert.equal(f.fullReads.get(f.rows[0]!.id), 1);
});

test("printing selection skips copies triage placed in another printing and known wrong cards", async () => {
    const f = harness([neo, neo, celebrations], [neo, celebrations, celebrations]);
    const original = f.services.review;
    f.services.review = async (row, criteria, mode, signal) => {
        const report = await original(row, criteria, mode, signal);
        if (row.id === f.rows[2]!.id && mode === "initial") return { ...report,
            identityTriage: "rejected", identityStatus: "conflicting", verdict: "conflicting-evidence" };
        return report;
    };
    const first = await runDealWorkflow(f.data, broad, f.services, f.events, new AbortController().signal);
    assert.equal(first.status, "needs-selection");
    const selected = first.groups.find(group => group.card.set === neo.set)!;
    const second = await runDealWorkflow(f.data, broad, f.services, f.events, new AbortController().signal,
        { selected, seed: first.reviews });
    assert.equal(second.status, "complete");
    // Andrew's December 18 decision: a copy the first glance placed in another
    // printing does not get a full assessment once the user picks a printing.
    assert.deepEqual(second.evaluation?.evaluatedListingIds, [f.rows[0]!.id]);
    assert.equal(f.fullReads.has(f.rows[1]!.id), false);
    assert.equal(f.fullReads.has(f.rows[2]!.id), false);
});

test("an accepted legacy single-grade assessment advances through the current full stage once", async () => {
    const f = harness([neo]);
    const legacy = f.report(f.rows[0]!, neo, target(neo), true);
    legacy.identityAnalysis = "full-photo-reasoning";
    delete legacy.conditionAssessment!.cgcGrade;
    const result = await runDealWorkflow(f.data, target(neo), f.services, f.events, new AbortController().signal, { seed: { [legacy.listingId]: { result: legacy } } });
    assert.equal(result.status, "complete");
    assert.equal(f.fullReads.get(legacy.listingId), 1, "A legacy deep+complete record does not satisfy the current combined assessment");
    assert.equal(result.reviews[legacy.listingId]?.result?.conditionAssessment?.cgcGrade, 8.5);
    assert.equal(f.compared.length, 1);
});

test("current full assessments require valid separate CGC estimates; legacy evidence remains readable", () => {
    const f = harness([neo]), current = f.report(f.rows[0]!, neo, target(neo), true);
    assert.notEqual(supportedQuality(current, target(neo)), null);
    for (const cgcGrade of [undefined, null, 8.25, 0, 10.5]) {
        const changed = { ...current, conditionAssessment: { ...current.conditionAssessment!, cgcGrade } };
        assert.equal(supportedQuality(changed, target(neo)), null);
    }
    const legacy = { ...current, identityAnalysis: "full-photo-reasoning" as const, conditionAssessment: { ...current.conditionAssessment!, cgcGrade: undefined } };
    assert.notEqual(supportedQuality(legacy, target(neo)), null);
});
