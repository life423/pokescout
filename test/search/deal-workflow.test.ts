import { clearStampArea } from "./printing-fixture.ts";
import assert from "node:assert/strict";
import { SearchRequestFailure } from "../../shared/search-failure.ts";
import test from "node:test";
import { runDealWorkflow, prioritizeRawListings, RAW_FIRST_LOOK_WORKERS, RAW_REVIEW_WORKERS, type WorkflowEvents, type WorkflowServices } from "../../server/search/deal-workflow.ts";
import { applyListingSnapshot, groupIdentifiedPrintings } from "../../shared/search-pipeline.ts";
import { rankOffers, type ReviewEntry } from "../../shared/search-pipeline.ts";
import { createSearchPlanner } from "../../server/search/plan.ts";
import { createSearchRuns } from "../../server/search/search-run.ts";
import type { SearchRunEvent } from "../../shared/search-pipeline.ts";
import type { ListingReviewRequest } from "../../shared/listing-review.ts";
import { setTimeout as delay } from "node:timers/promises";
import { createSearchInterpreter } from "../../server/search/interpret.ts";
import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";
import { CONDITION_OUTSIDE_SEARCH, type ConditionAssessment, type ListingReview } from "../../shared/listing-review.ts";
import { withCautiousGrade, withStrongGrade, STRONG_GRADE_WORKERS } from "../../server/search/strong-grade.ts";
import { prospect, rival, settled, type GradeStep } from "../../server/search/grade-need.ts";
import { normalizeSavedCondition } from "../../server/search/review-context.ts";
import { dealCriteriaKey, dealEvidenceKey, type DealEvaluation } from "../../shared/deals.ts";
import { rankSlabs } from "../../server/search/graded/rank.ts";
import { parseCardSearch, runCardSearch, searchByCardNumber, type SearchItem } from "../../server/search/card-search.ts";
import { runGradedSelection } from "../../server/search/graded/run.ts";
import { planGradedWork } from "../../shared/graded-queue.ts";
import { DELIVERY_LOOKUP_CAP } from "../../server/ebay/search-budget.ts";
import { createAiSpendingGuard, SearchCostLimitError } from "../../server/ai/spending.ts";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const at = "2026-11-27T18:00:00.000Z", zip = "60601";
const card = (changes: Partial<CatalogChoice> = {}): CatalogChoice => ({ catalogId: "neo3-66", name: "Shining Magikarp", number: "66/64",
    set: "Neo Revelation", year: 2001, finishes: ["holo"], sourceUrl: "https://api.tcgdex.net/v2/en/cards/neo3-66", ...changes });
const broad: CardSearchRequest = { name: "Shining Magikarp", condition: "any", grader: "raw", finish: "any", edition: "any", maxPrice: null, minPrice: null };
const exact = (value: CatalogChoice): CardSearchRequest => ({ ...broad, name: value.name, number: value.number, set: value.set, finish: value.finishes[0] });
function listing(index: number): SearchListing {
    return { id: `v1|12000000000${index}|0`, title: "Seller card title", url: `https://www.ebay.com/itm/12000000000${index}`,
        image: "https://i.ebayimg.com/images/g/offline/s-l1600.jpg", images: ["https://i.ebayimg.com/images/g/offline/s-l1600.jpg", "https://i.ebayimg.com/images/g/offlineBack/s-l1600.jpg"],
        sourceFingerprint: String(index).repeat(64), price: 100 + index, shipping: 0, total: 100 + index, seller: { username: "fixture", feedbackPercentage: 99, feedbackScore: 100 },
        condition: "Near mint or better", checkedAt: at, detailStatus: "refreshed", match: "candidate", reasons: [] };
}
function identity(row: SearchListing, identified: CatalogChoice, criteria: CardSearchRequest, deep = false): ListingReview {
    return { listingId: row.id, checkedAt: at, sourceFingerprint: row.sourceFingerprint, verdict: "likely-match", identityStatus: "confirmed", analysisOutcome: "assessed",
        mode: deep ? "deep" : "initial", reviewStage: deep ? "condition" : "identity", conditionStatus: deep ? "complete" : "not-reviewed",
        identityAnalysis: deep ? "full-photo-assessment" : "standard",
        reviewStatus: "complete", printingAssessment: clearStampArea(), printingStatus: "not-required", summary: "Synthetic workflow evidence", observations: [], warnings: [], remainingQuestions: [], unresolvedFields: [],
        photos: row.images!.map((url, index) => ({ url, index: index + 1 })), limitations: "Offline fixture", reviewedPhotoCount: 2, availablePhotoCount: 2,
        photoCoverage: { attempted: 2, failed: 0, omitted: 0, duplicates: 0 }, identifiedCard: identified,
        resolvedCriteria: { ...criteria, name: identified.name, set: identified.set, number: identified.number, finish: identified.finishes[0] }, eligibleForComparison: deep && row.total != null,
        ...(deep && row.total == null && { awaitingDelivery: true }),
        ...(deep && { conditionAssessment: { condition: "near-mint" as const, grade: 8, cgcGrade: 8.5, summary: "Minor wear in the fixture", confidence: "high" as const,
            coverage: { front: true, back: true, surface: true }, findings: [{ area: "surface" as const, severity: "minor" as const, detail: "Minor wear", photoIndices: [1] }] } }),
        refreshedTerms: { price: row.price, shipping: row.shipping, total: row.total, shippingDestination: zip, checkedAt: at, availability: "ACTIVE" } };
}
function harness(cards: CatalogChoice[] = [card()], changes: Partial<CardSearchResponse> = {}) {
    const rows = cards.map((_value, index) => listing(index + 1));
    const data: CardSearchResponse = { searchId: "a23e726a-0323-442a-bd36-e57d5bed6015", query: "Shining Magikarp", checkedAt: at, shippingDestination: zip,
        mode: "discovery", searched: rows.length, totalFound: rows.length, detailChecks: rows.length, identityCandidateIds: rows.map(row => row.id),
        excluded: 0, verified: [], candidates: rows, best: null, notice: "Offline workflow fixture", ...changes };
    const completed: Record<string, ReviewEntry> = {}, phases: string[] = [], calls: { stage: string; id?: string; criteria: CardSearchRequest }[] = [];
    const readings = new Map<string, ListingReview>();
    let actualIdentityReadings = 0;
    const events: WorkflowEvents = { phase: phase => { phases.push(phase); }, started() {}, resolved() {}, reviewed: (id, entry) => { completed[id] = entry; } };
    const services: WorkflowServices = {
        review: async (row, criteria, mode) => {
            calls.push({ stage: mode, id: row.id, criteria: structuredClone(criteria) });
            const identified = cards[rows.findIndex(item => item.id === row.id)]!;
            if (mode === "initial") {
                if (!readings.has(row.id)) { readings.set(row.id, identity(row, identified, criteria)); actualIdentityReadings++; }
                return { ...readings.get(row.id)!, resolvedCriteria: { ...criteria, ...exact(identified) } };
            }
            const assessed = identity(row, identified, criteria, true);
            if (criteria.set && criteria.set !== identified.set) {
                assessed.identityStatus = "conflicting"; assessed.verdict = "conflicting-evidence";
                assessed.identityTriage = "rejected"; assessed.eligibleForComparison = false;
            }
            readings.set(row.id, assessed);
            return assessed;
        },
        refresh: async (row, criteria) => {
            calls.push({ stage: "refresh", id: row.id, criteria });
            return { listingId: row.id, sourceFingerprint: row.sourceFingerprint!, offerAvailable: true, reasons: [], refreshedTerms: completed[row.id]!.result!.refreshedTerms! };
        },
        compare: async (criteria, ids) => {
            calls.push({ stage: "compare", criteria });
            const first = completed[ids[0]!]!.result!;
            return { status: "complete", searchId: data.searchId, criteriaKey: dealCriteriaKey(criteria), shippingDestination: data.shippingDestination, checkedAt: at, basis: "current-offer-comparison",
                recommendations: [{ listingId: first.listingId, label: "best-overall", reason: "Supported condition for its current delivered price.", sourceFingerprint: first.sourceFingerprint!, total: first.refreshedTerms!.total! }],
                evaluatedListingIds: ids, excludedListingIds: [], evidence: ids.map(listingId => ({ listingId, key: dealEvidenceKey(completed[listingId]!.result!) })), marketComparisons: [], notice: "Fixture comparison" };
        },
    };
    return { data, rows, services, events, completed, phases, calls, actualIdentityReadings: () => actualIdentityReadings };
}

function gradedFixture(totals: (number | null)[], printing = card(), grader: CardSearchRequest["grader"] = "PSA", grade = "9") {
    const target: CardSearchRequest = { ...exact(printing), grader, grade, edition: "unlimited" };
    const f = harness(totals.map(() => card()), { mode: "comparison", detailChecks: 0 });
    const visited: string[] = [], quotes: string[] = [];
    const specs = f.rows.map((row, i) => {
        const total = totals[i]!;
        return { ...row, price: total, total, shipping: total === null ? null : 0,
            gradedQuote: total === null ? "unavailable" : "available", detailStatus: "refreshed" } as SearchListing;
    });
    f.data.candidates = f.rows.map(row => ({ ...row, detailStatus: "summary", sourceFingerprint: undefined }));
    const quote = async (row: SearchListing) => {
        quotes.push(row.id);
        return specs.find(q => q.id === row.id)!;
    };
    const clock = { now: Date.parse(at) };
    const hooks: { fallback?: () => Promise<SearchListing[]>; check?: (row: SearchListing) => Promise<{ plausible: boolean; reason?: string }> } = {};
    // The server queue runs under the saved search's criteria.
    f.services.graded = (data, emit, signal) => runGradedSelection(data, target, {
        ...f.services, now: () => clock.now, quote, ...hooks,
    }, emit, signal);
    const readings = new Map<string, ListingReview>();
    f.services.review = async (row, criteria, mode) => {
        assert.equal(mode, "initial");
        visited.push(row.id);
        const result = identity(row, printing, criteria, true);
        delete result.conditionAssessment;
        const graded: ListingReview = { ...result, conditionStatus: "not-required", slabLabel: { grade, grader: grader as "BGS" | "PSA", edition: "unlimited", finish: "holo", photoIndex: 1 },
            resolvedIdentity: (["grader", "grade"] as const).map(field => ({ field, source: "photo", value: criteria[field]!,
                photoIndices: [1], evidence: "Test grading label", sellerCorrections: [] })) };
        readings.set(row.id, graded);
        return graded;
    };
    f.services.refresh = async row => ({ listingId: row.id, sourceFingerprint: row.sourceFingerprint!,
        offerAvailable: true, reasons: [], refreshedTerms: readings.get(row.id)!.refreshedTerms! });
    const compare = f.services.compare;
    f.services.compare = async (criteria, ids, signal) => {
        const result = await compare(criteria, ids, signal);
        return { ...result!, recommendations: rankSlabs(ids.map(id => f.completed[id]!.result!)) };
    };
    return { ...f, visited, quotes, target, specs, clock, hooks, ids: specs.map(item => item.id) };
}

test("progressive quotes match the all-quotes cutoff and exhaustive picks on shuffled inventories", () => {
    let seed = 5917;
    const sample = (n: number) => Math.floor((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32 * n);
    for (let trial = 0; trial < 200; trial++) {
        const mixedEditions = trial % 3 !== 0, mixedFinishes = trial % 3 === 2;
        const rows = Array.from({ length: 24 }, (_, i) => {
            const price = 90 + sample(10), shipping = sample(6);
            const quote: SearchListing = { ...listing(i + 1), price, shipping, total: price + shipping,
                gradedQuote: sample(8) === 0 ? "unavailable" : "available" };
            const review = identity(quote, card(), broad, true);
            review.slabLabel = { grade: "9", grader: "PSA", photoIndex: 1,
                edition: (["unlimited", "shadowless", "first-edition"] as const)[sample(mixedEditions ? 3 : 1)]!,
                finish: mixedFinishes && sample(3) === 0 ? "non-holo" : "holo" };
            review.refreshedTerms!.authenticityGuarantee = sample(3) === 0;
            return { quote, review, matches: quote.gradedQuote === "available" && sample(4) !== 0 };
        });
        // Reference behavior with all shipping quotes known. Read through
        // the last required price (including ties), or exhaust missing slots.
        const exhaustive = rankSlabs(rows.filter(row => row.matches).map(row => row.review));
        const limit = exhaustive[2]?.total ?? Infinity;
        const expected = rows.filter(({ quote }) => quote.gradedQuote === "available" && quote.total! <= limit);
        const pending = new Map<string, SearchListing>(rows.map(({ quote }) => [quote.id, {
            ...quote, price: sample(5) ? quote.price : null, total: 999, shipping: 900, gradedQuote: undefined,
        }]));
        const accepted: ListingReview[] = [], visited: string[] = [];
        for (;;) {
            const work = planGradedWork({ pending: [...pending.values()], accepted, now: Date.parse(at), maxAge: 300_000 });
            const batch = [...work.reviews.map(row => ({ row, kind: "review" })), ...work.quotes.map(row => ({ row, kind: "quote" }))];
            if (!batch.length) break;
            assert.ok(batch.length <= 4);
            for (const { row: item, kind } of batch) {
                const row = rows.find(entry => entry.quote.id === item.id)!;
                if (kind === "quote") {
                    assert.equal(item.gradedQuote, undefined);
                    pending.set(item.id, row.quote);
                } else {
                    assert.ok(pending.delete(item.id));
                    visited.push(item.id);
                    if (row.matches) accepted.push(row.review);
                }
            }
        }
        assert.deepEqual(visited.sort(), expected.map(row => row.quote.id).sort(), `label cutoff, trial ${trial}`);
        assert.deepEqual(rankSlabs(accepted).map(p => p.listingId), exhaustive.map(p => p.listingId), `ranking, trial ${trial}`);
    }
});

test("graded price order waits for late pages, includes shipping and skips expensive and unquoted copies", async () => {
    const f = gradedFixture([425, 449, 420, null, 400]);
    Object.assign(f.specs[1]!, { price: 390, shipping: 59 });
    const first = { ...f.data, candidates: f.data.candidates.slice(0, 2), identityCandidateIds: f.ids.slice(0, 2) };
    async function* incoming() { yield f.data; yield f.data; }
    const result = await runDealWorkflow(first, f.target, f.services, f.events, new AbortController().signal, { incoming: incoming() });
    assert.equal(result.status, "complete", result.note);
    assert.deepEqual(f.quotes, f.ids);
    assert.deepEqual(f.visited, [f.ids[4], f.ids[2], f.ids[0]]);
    assert.deepEqual(result.evaluation?.recommendations.map(p => [p.total, p.alternative]), [[400, undefined], [420, "next"], [425, "third"]]);
});

test("graded seller feedback is settled at the shipping quote before photo review", async () => {
    const f = gradedFixture([100, 110, 120]);
    for (const row of f.data.candidates) row.seller = { username: "fixture", feedbackPercentage: 0, feedbackScore: 2 };
    f.specs[1]!.seller = { username: "fixture", feedbackPercentage: 94, feedbackScore: 200 };
    f.specs[2]!.seller = null;
    const outcome = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.deepEqual(f.visited, [f.ids[0]]);
    assert.equal(outcome.evaluation?.recommendations[0]?.total, 100);
});

test("wrong grades, a withdrawn copy and a higher refreshed shipping fee advance the price queue through ties", async () => {
    const f = gradedFixture([100, 120, 140, 150, 160, 160, 170]);
    const read = f.services.review, refresh = f.services.refresh;
    f.services.review = async (...args) => {
        const result = await read(...args);
        if (result.listingId === f.ids[0]) result.slabLabel!.grade = "8";
        return result;
    };
    f.services.refresh = async (...args) => {
        const result = await refresh(...args);
        if (result.listingId === f.ids[1]) result.offerAvailable = false;
        if (result.listingId === f.ids[2]) result.refreshedTerms = { ...result.refreshedTerms, shipping: 30, total: 170 };
        if (result.listingId === f.ids[5]) result.refreshedTerms.authenticityGuarantee = true;
        return result;
    };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.deepEqual(f.visited, f.ids.slice(0, 6));
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.listingId), [f.ids[3], f.ids[5], f.ids[4]]);
});

test("a last-minute comparison rejection refills the top three without re-reading the first label", async () => {
    const f = gradedFixture([400, 420, 425, 450]);
    const compare = f.services.compare;
    f.services.compare = (criteria, ids, signal) => compare(criteria, ids.filter(id => id !== f.ids[1]), signal);
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.deepEqual(f.visited, f.ids);
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [400, 425, 450]);
});

test("a copy whose title says the case is cracked costs nothing and the next good one takes its place", async () => {
    const f = gradedFixture([400, 410, 420, 430]);
    f.data.candidates[0]!.title = "Charizard PSA 9 cracked slab";
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [410, 420, 430]);
    assert.ok(!f.visited.includes(f.ids[0]!));
});

test("bad cases only mean fewer picks", async () => {
    const f = gradedFixture([400, 410, 420]);
    f.data.candidates[0]!.title = "Charizard PSA 9 cracked slab";
    f.data.candidates[1]!.title = "Charizard PSA 9 case has heavy scratches";
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [420]);
    assert.deepEqual(f.visited, f.ids.slice(2));
});

test("only a fresh item price can skip a quote, even when the summary includes expensive delivery", async () => {
    const f = gradedFixture([400, 420, 410, 710, 750]);
    for (const [i, row] of f.data.candidates.entries()) Object.assign(row, { price: [400, 420, 410, 710, null][i],
        shipping: i === 2 ? 35 : 0, total: i === 2 ? 445 : f.specs[i]!.total });
    const previews: number[][] = [];
    f.events.preview = e => { if (e) previews.push(e.recommendations.map(p => p.total)); };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [400, 410, 420]);
    assert.ok(f.quotes.includes(f.ids[4]!), "unknown summary item prices must be quoted");
    assert.ok(!f.quotes.includes(f.ids[3]!));
    assert.deepEqual(f.visited, [f.ids[0], f.ids[2], f.ids[1]]);
    assert.deepEqual(previews, [[400], [400, 410], [400, 410, 420]]);
});

test("an interrupted graded comparison retains the last three checked offers for the partial view", async () => {
    const f = gradedFixture([400, 420, 425]);
    f.services.compare = async () => { throw new Error("Connection interrupted"); };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.equal(result.status, "partial");
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [400, 420, 425]);
});

test("a graded search has no time limit: minutes later it still reopens for a price that fell, then finishes", async () => {
    const f = gradedFixture([400, 420, 430, 450]);
    const compare = f.services.compare;
    let count = 0;
    f.services.compare = async (...args) => {
        if (++count === 1) {
            f.clock.now += 360_000;
            f.specs[3] = { ...f.specs[3]!, price: 390, total: 390, checkedAt: new Date(f.clock.now).toISOString() };
        }
        return compare(...args);
    };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.equal(count, 2);
    assert.deepEqual(f.quotes, [...f.ids, f.ids[3]]);
    assert.equal(result.status, "complete", result.note);
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [390, 400, 420]);
});

test("graded quotes leave an eBay call to recheck each pick in hand", async () => {
    // Item prices look close, so every copy needs a quote, but delivery puts all except the first far above it.
    const f = gradedFixture([400, ...Array(14).fill(500)]);
    const held: number[] = [];
    f.services.graded = (data, emit, signal) => runGradedSelection(data, f.target, {
        ...f.services, now: () => f.clock.now, quote: async (row, _criteria, _signal, calls) => {
            held.push(calls); f.quotes.push(row.id);
            return f.specs.find(q => q.id === row.id)!;
        },
    }, emit, signal);
    f.data.candidates.forEach((row, i) => { row.price = 400 + i; });
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.equal(result.evaluation?.recommendations.length, 3);
    assert.equal(held[0], 0, "nothing is held back before there is a pick");
    assert.ok(held.at(-1)! >= 1 && held.every(calls => calls <= 3), held.join());
});

test("an edited winner receives one fresh review and a second edit cannot loop", async () => {
    for (const editTwice of [false, true]) {
        const f = gradedFixture([400, 420, 425]);
        const compare = f.services.compare;
        let calls = 0;
        f.services.compare = async (criteria, ids, signal) => {
            if (!ids.includes(f.ids[0]!) || ++calls > (editTwice ? 2 : 1)) return compare(criteria, ids, signal);
            const winner = f.specs[0]!;
            const decision = (await compare(criteria, ids.filter(id => id !== winner.id), signal))!;
            f.specs[0] = { ...winner, title: "Edited title " + calls, sourceFingerprint: String(calls + 4).repeat(64),
                checkedAt: new Date(f.clock.now + calls).toISOString() };
            decision.gradedOffers = [{ listingId: winner.id, sourceFingerprint: f.specs[0].sourceFingerprint!,
                refreshedTerms: f.completed[winner.id]!.result!.refreshedTerms!, offerAvailable: false, reasons: [] }];
            return decision;
        };
        const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
        assert.equal(f.visited.filter(id => id === f.ids[0]).length, 2);
        assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), editTwice ? [420, 425] : [400, 420, 425]);
        assert.equal(result.status, editTwice ? "partial" : "complete");
    }
});

test("Any edition stops after three matching offers and their price ties without pursuing expensive variants", async () => {
    const f = gradedFixture([400, 425, 425, 425, 1756.13, 11019.98]);
    f.target.edition = "any";
    f.data.candidates = f.specs.map(row => ({ ...row, detailStatus: "summary", gradedQuote: undefined }));
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.deepEqual(f.quotes, f.ids.slice(0, 4));
    assert.deepEqual(f.visited, f.ids.slice(0, 4));
    assert.deepEqual(result.evaluation?.recommendations.map(p => [p.total, p.alternative]),
        [[400, undefined], [425, "tie-second"], [425, "tie-second"]]);
});

test("Any edition skips other printings between the best deal and the next two equivalent offers", async () => {
    const f = gradedFixture([400, 405, 410, 420, 425]);
    f.target.edition = "any";
    const read = f.services.review;
    f.services.review = async (...args) => {
        const result = await read(...args);
        if (result.listingId === f.ids[1]) result.slabLabel!.edition = "shadowless";
        if (result.listingId === f.ids[2]) result.slabLabel!.edition = "first-edition";
        return result;
    };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.deepEqual(f.visited, f.ids);
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [400, 420, 425]);
    const displayed = rankOffers(f.data, result.reviews, f.target, true, result.evaluation);
    assert.deepEqual(displayed.recommendations.map(p => p.listing.total), [400, 420, 425]);
    assert.ok(!displayed.rows.some(row => row.id === f.ids[1] || row.id === f.ids[2]));
});

test("an explicit Shadowless search still returns its own top three", async () => {
    const f = gradedFixture([1756.13, 1800, 1950]);
    f.target.edition = "shadowless";
    const read = f.services.review;
    f.services.review = async (...args) => {
        const review = await read(...args);
        review.slabLabel!.edition = "shadowless";
        return review;
    };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [1756.13, 1800, 1950]);
});

test("a price increase during ranking reopens the queue without repeating photo checks", async () => {
    const f = gradedFixture([400, 420, 425, 440, 460]);
    const compare = f.services.compare;
    f.services.compare = async (...args) => {
        const evaluation = (await compare(...args))!;
        const latest = args[1].map(id => structuredClone(f.completed[id]!.result!));
        const old = latest.find(r => r.listingId === f.ids[0])!;
        Object.assign(old.refreshedTerms!, { shipping: 50, total: 450 });
        evaluation.gradedOffers = [{ listingId: old.listingId, sourceFingerprint: old.sourceFingerprint!,
            refreshedTerms: old.refreshedTerms!, offerAvailable: true, reasons: [] }];
        evaluation.evidence = latest.map(review => ({ listingId: review.listingId, key: dealEvidenceKey(review) }));
        evaluation.recommendations = rankSlabs(latest);
        return evaluation;
    };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.equal(result.status, "complete", result.note);
    assert.deepEqual(f.visited, f.ids.slice(0, 4));
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [420, 425, 440]);
});

test("real name-only Shining interpretation advances through automatic identity, condition and one supported comparison", async () => {
    let interpreted = 0;
    const planner = createSearchPlanner({ interpret: createSearchInterpreter({ interpret: async () => {
        interpreted++; return { name: "Shining Magikarp", set: null, number: null, year: null, finish: null, edition: null, grader: null, grade: null, condition: null, unsupported: [] };
    } }), catalog: async () => ({ status: "skipped", candidates: [], truncated: false }) });
    const prepared = await planner({ input: "shining magikarp", overrides: { condition: "any", maxPrice: "" } });
    const f = harness();
    const outcome = await runDealWorkflow(f.data, prepared.criteria, f.services, f.events, new AbortController().signal);
    assert.equal(interpreted, 1); assert.equal(outcome.status, "complete");
    assert.equal(outcome.criteria.set, "Neo Revelation"); assert.equal(outcome.criteria.number, "66/64");
    assert.equal(outcome.criteria.maxPrice, null);
    assert.deepEqual(f.phases, ["reviewing", "assessing", "refreshing", "comparing"]);
    assert.equal(f.actualIdentityReadings(), 1, "Re-scoping a selected printing must reuse the identity service's accepted observation");
    assert.equal(f.calls.filter(call => call.stage === "compare").length, 1);
    assert.equal(rankOffers(f.data, outcome.reviews, outcome.criteria, true, outcome.evaluation).recommendations.length, 1);
});

test("multiple printings pause further condition work; selection preserves early assessments and compares only the chosen printing", async () => {
    const f = harness([card(), card({ catalogId: "cel25c-66", set: "Celebrations: Classic Collection", year: 2021 })]);
    const first = await runDealWorkflow(f.data, broad, f.services, f.events, new AbortController().signal);
    assert.equal(first.status, "needs-selection"); assert.equal(first.groups.length, 2);
    assert.equal(f.phases[0], "reviewing");
    assert.equal(f.calls.filter(call => call.stage === "compare").length, 0);
    const selected = first.groups.find(group => group.card.set === "Neo Revelation")!;
    const outcome = await runDealWorkflow(f.data, broad, f.services, f.events, new AbortController().signal, { selected, seed: first.reviews });
    assert.equal(outcome.status, "complete"); assert.equal(outcome.criteria.set, "Neo Revelation");
    assert.equal(f.actualIdentityReadings(), 2);
    // The copy the first glance placed in Celebrations gets no full assessment.
    assert.deepEqual(f.calls.filter(call => call.stage === "deep").map(call => call.id), selected.listingIds);
    assert.equal(f.calls.filter(call => call.stage === "screen").length, 0, "Phase 2 is one full assessment request");
    assert.deepEqual(outcome.evaluation?.evaluatedListingIds, selected.listingIds);
});

test("an exact Blastoise target does not add a second identity pass or version choice", async () => {
    const blastoise = card({ catalogId: "base1-2", name: "Blastoise", set: "Base Set", number: "2/102", year: 1999 });
    const f = harness([blastoise]);
    const outcome = await runDealWorkflow(f.data, { ...exact(blastoise), edition: "unlimited" }, f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "complete"); assert.equal(outcome.groups.length, 0);
    assert.equal(f.calls.filter(call => call.stage === "initial").length, 1);
    assert.deepEqual(f.phases, ["reviewing", "assessing", "refreshing", "comparing"]);
});

test("an existing Ampharos catalog selection continues the selected number and finish", async () => {
    const ampharos = card({ catalogId: "ecard2-H1", name: "Ampharos", set: "Aquapolis", number: "H01/H32", year: 2003 });
    const f = harness([ampharos]);
    const outcome = await runDealWorkflow(f.data, exact(ampharos), f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "complete");
    assert.ok(f.calls.every(call => call.criteria.number === "H01/H32" && call.criteria.set === "Aquapolis" && call.criteria.finish === "holo"));
});

test("a failed condition stage retains identity and retry resumes without another image reading", async () => {
    const f = harness();
    const review = f.services.review;
    let fail = true;
    f.services.review = async (...args) => { if (fail && args[2] === "deep") throw Error("Condition provider unavailable"); return review(...args); };
    const stopped = await runDealWorkflow(f.data, broad, f.services, f.events, new AbortController().signal);
    assert.equal(stopped.status, "partial"); assert.match(stopped.note, /1 listing is still to check/);
    assert.equal(Object.keys(stopped.reviews).length, 1); assert.equal(stopped.reviews[f.rows[0]!.id]?.result?.identityStatus, "confirmed");
    assert.equal(f.calls.filter(call => call.stage === "compare").length, 0);
    fail = false;
    const resumed = await runDealWorkflow(f.data, stopped.criteria, f.services, f.events, new AbortController().signal, { seed: stopped.reviews });
    assert.equal(resumed.status, "complete"); assert.equal(f.actualIdentityReadings(), 1);
});

test("cancellation retains emitted completed reviews and never begins condition or comparison", async () => {
    const f = harness(), controller = new AbortController();
    const record = f.events.reviewed;
    f.events.reviewed = (...args) => { record(...args); controller.abort(); };
    await assert.rejects(runDealWorkflow(f.data, broad, f.services, f.events, controller.signal), { name: "AbortError" });
    assert.equal(Object.keys(f.completed).length, 1);
    assert.ok(f.calls.every(call => call.stage === "initial"));
    assert.deepEqual(f.phases, ["reviewing"]);
});

test("only server-planned identity candidates can start AI work", async () => {
    const f = harness([card(), card()]);
    f.data.identityCandidateIds = [f.rows[1]!.id];
    const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "complete");
    assert.ok(f.calls.filter(call => call.id).every(call => call.id === f.rows[1]!.id));
});

test("no listings and unresolved photos finish without fabricating a deal or comparison call", async () => {
    const empty = harness([]);
    assert.equal((await runDealWorkflow(empty.data, broad, empty.services, empty.events, new AbortController().signal)).status, "no-listings");
    assert.equal(empty.calls.length, 0);
    const f = harness();
    f.services.review = async row => ({ ...identity(row, card(), broad), identityStatus: "unresolved", verdict: "unclear", identifiedCard: undefined, resolvedCriteria: undefined });
    assert.equal((await runDealWorkflow(f.data, broad, f.services, f.events, new AbortController().signal)).status, "no-eligible");
    assert.equal(f.calls.filter(call => call.stage === "compare").length, 0);
});

test("plausible triage advances to closer assessment and a wrong card found there cannot enter comparison", async () => {
    const f = harness([card(), card()]), review = f.services.review;
    f.services.review = async (...args) => {
        const result = await review(...args);
        if (args[2] === "initial") return { ...result, identityTriage: "plausible", identityStatus: "unresolved", verdict: "unclear", unresolvedFields: ["finish"], printingStatus: "unresolved",
            observations: [{ field: "finish", value: "non-holo", source: "item-specifics", photoIndex: null, evidence: "Seller says non-holo", relation: "conflicts" }] };
        return args[0].id === f.rows[0]!.id ? { ...result, identityStatus: "conflicting", verdict: "conflicting-evidence", eligibleForComparison: false,
            conditionConcerns: [{ kind: "different-release", photoIndices: [2], evidence: "Anniversary mark visible in the closer seller photo." }] } : result;
    };
    const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "complete");
    assert.deepEqual(outcome.evaluation?.evaluatedListingIds, [f.rows[1]!.id]);
    assert.equal(outcome.reviews[f.rows[0]!.id]!.result!.identityStatus, "conflicting");
    assert.equal(f.calls.filter(call => call.stage === "deep").length, 2);
});

test("a broad plausible triage without a catalog card gets closer identification before printing selection", async () => {
    const f = harness(), review = f.services.review;
    f.services.review = async (...args) => {
        const result = await review(...args);
        return args[2] === "initial" && !args[1].set ? { ...result, identityTriage: "plausible", identityStatus: "unresolved", verdict: "unclear",
            identifiedCard: undefined, resolvedCriteria: undefined, unresolvedFields: ["number"] } : result;
    };
    const outcome = await runDealWorkflow(f.data, broad, f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "complete");
    assert.equal(outcome.criteria.number, "66/64");
    assert.equal(outcome.criteria.set, "Neo Revelation");
    assert.equal(f.calls.filter(call => call.stage === "compare").length, 1);
});

test("expired or changed-evidence listings are removed before the single final comparison", async () => {
    const f = harness([card(), card()]);
    const refresh = f.services.refresh;
    f.services.refresh = async (...args) => ({ ...await refresh(...args), ...(args[0].id === f.rows[0]!.id ? { sourceFingerprint: "new-evidence", offerAvailable: false } : {}) });
    const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "complete"); assert.deepEqual(outcome.evaluation?.evaluatedListingIds, [f.rows[1]!.id]);
    assert.equal(f.calls.filter(call => call.stage === "compare").length, 1);
});

test("fresh prices outside the budget cannot enter comparison or produce completed deals", async () => {
    const f = harness([card(), card()]);
    const refresh = f.services.refresh;
    f.services.refresh = async (...args) => {
        const value = await refresh(...args);
        return args[0].id === f.rows[0]!.id ? { ...value, refreshedTerms: { ...value.refreshedTerms, price: 1000, total: 1000 } } : value;
    };
    const outcome = await runDealWorkflow(f.data, { ...exact(card()), maxPrice: 200 }, f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "complete"); assert.deepEqual(outcome.evaluation?.evaluatedListingIds, [f.rows[1]!.id]);
    assert.equal(rankOffers(f.data, outcome.reviews, outcome.criteria, true, outcome.evaluation).recommendations.length, 1);
});

test("an unsupported comparison response cannot be reported as completed", async () => {
    const f = harness();
    const compare = f.services.compare;
    f.services.compare = async (...args) => ({ ...await compare(...args) as DealEvaluation, criteriaKey: "different-card" });
    const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "partial");
    assert.equal(outcome.evaluation, null);
    assert.equal(outcome.reviews[f.rows[0]!.id]!.result!.conditionStatus, "complete");
    assert.equal(rankOffers(f.data, outcome.reviews, outcome.criteria, true, outcome.evaluation).recommendations.length, 0);
});

test("equivalent printed fractions group as one printing rather than duplicate choices", () => {
    const f = harness([card(), card({ number: "066/064" })]);
    const reviews = Object.fromEntries(f.rows.map((row, index) => [row.id, { result: identity(row, index ? card({ number: "066/064" }) : card(), broad) }]));
    assert.equal(groupIdentifiedPrintings(reviews, broad).length, 1);
});

test("unknown delivery, wrong destination, invalid totals and changed budgets never start an empty comparison", async () => {
    const cases = [
        { shipping: null, total: null },
        { shippingDestination: "10001" },
        { price: 300, total: 300 },
        { price: 20, total: 20 },
        { price: 100, shipping: 10, total: 100 },
        { availability: "OUT_OF_STOCK" as const },
    ];
    for (const changedTerms of cases) {
        const f = harness(), refresh = f.services.refresh;
        f.services.refresh = async (...args) => {
            const value = await refresh(...args);
            return { ...value, refreshedTerms: { ...value.refreshedTerms, ...changedTerms } };
        };
        const outcome = await runDealWorkflow(f.data, { ...exact(card()), minPrice: 50, maxPrice: 200 }, f.services, f.events, new AbortController().signal);
        assert.equal(outcome.status, "no-eligible", JSON.stringify(changedTerms));
        assert.equal(outcome.evaluation, null);
        assert.ok(!f.phases.includes("comparing"));
        assert.equal(f.calls.filter(call => call.stage === "compare").length, 0);
        assert.equal(outcome.reviews[f.rows[0]!.id]!.result!.conditionStatus, "complete");
    }
});

test("a supported assessment survives one failed optional gallery photo", async () => {
    const f = harness(), review = f.services.review;
    f.services.review = async (...args) => {
        const value = await review(...args);
        return args[2] !== "initial" ? { ...value, availablePhotoCount: 3, photoCoverage: { attempted: 3, failed: 1, omitted: 0, duplicates: 0 } } : value;
    };
    const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "complete");
    assert.equal(f.calls.filter(call => call.stage === "compare").length, 1);
});

test("a comparison must reference exactly its saved evidence and only submitted finalists", async () => {
    const changes = [
        (value: DealEvaluation): DealEvaluation => ({ ...value, recommendations: value.recommendations.map(pick => ({ ...pick, total: pick.total + 1 })) }),
        (value: DealEvaluation): DealEvaluation => ({ ...value, evidence: value.evidence.map(snapshot => ({ ...snapshot, key: "stale" })) }),
        (value: DealEvaluation): DealEvaluation => ({ ...value, evaluatedListingIds: [...value.evaluatedListingIds, "not-submitted"], evidence: [...value.evidence, value.evidence[0]!] }),
        (value: DealEvaluation): DealEvaluation => ({ ...value, evaluatedListingIds: [...value.evaluatedListingIds, ...value.evaluatedListingIds], evidence: [...value.evidence, ...value.evidence] }),
    ];
    for (const change of changes) {
        const f = harness(), compare = f.services.compare;
        f.services.compare = async (...args) => change((await compare(...args))!);
        const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
        assert.equal(outcome.status, "partial");
        assert.equal(outcome.evaluation, null);
        assert.equal(outcome.reviews[f.rows[0]!.id]!.result!.conditionStatus, "complete");
    }
});

test("canonical card-number grouping preserves meaningful prefixes, denominators and releases", () => {
    const cards = [card({ number: "H01/H32" }), card({ number: "h1/h032" }), card({ number: "1/32" }),
        card({ number: "H1/H64" }), card({ number: "H01/H32", set: "Celebrations: Classic Collection" })];
    const f = harness(cards);
    const reviews = Object.fromEntries(f.rows.map((row, index) => [row.id, { result: identity(row, cards[index]!, broad) }]));
    const groups = groupIdentifiedPrintings(reviews, broad);
    assert.equal(groups.length, 4);
    assert.deepEqual(groups[0]!.listingIds, f.rows.slice(0, 2).map(row => row.id));
    assert.equal(groups[0]!.criteria.number, "H01/H32", "Canonical keys must not replace the printed display number");
});

test("copies whose finish is open join each finish-specific group of the same printing", () => {
    const cards = [card({ finishes: ["any"] as any }), card({ finishes: ["any"] as any }), card({ finishes: ["reverse-holo"] as any }),
        card({ finishes: ["non-holo"] as any }), card({ number: "H01/H32", finishes: ["any"] as any })];
    const f = harness(cards);
    const reviews = Object.fromEntries(f.rows.map((row, index) => [row.id, { result: identity(row, cards[index]!, broad) }]));
    const groups = groupIdentifiedPrintings(reviews, broad);
    assert.deepEqual(groups.map(group => [group.criteria.number, group.criteria.finish, group.listingIds.length]).sort(),
        [[card().number, "non-holo", 3], [card().number, "reverse-holo", 3], ["H01/H32", "any", 1]]);
});

/** Services with a strong grader that gives each copy the condition and grade listed for it. */
function regraded(f: ReturnType<typeof harness>, grades: (readonly [ConditionAssessment["condition"], number] | null)[], criteria: CardSearchRequest) {
    const asked: string[] = [];
    f.services.regrade = async row => {
        asked.push(row.id);
        const answer = grades[f.rows.findIndex(item => item.id === row.id)], review = f.completed[row.id]!.result!;
        return answer ? withStrongGrade(review, criteria, { ...review.conditionAssessment!, condition: answer[0], grade: answer[1], cgcGrade: answer[1] + 0.5, coverage: { front: true, back: true, surface: true }, findings:
            (["front", "back", "corners", "edges", "surface"] as const).map(area => ({ area, severity: area === "corners" && answer[1] < 7 ? "moderate" as const : "none-visible" as const, detail: "Seen", photoIndices: [area === "back" ? 2 : 1] })) }, [1, 2]) : null;
    };
    return asked;
}

test("an ungraded search shows its best graded copy while it runs, and the page accepts it", async () => {
    // Three searches on December 25 had a graded copy after 37 seconds and showed nothing until 190 to 246.
    const f = harness(Array.from({ length: 6 }, () => card())), criteria = exact(card());
    f.rows.forEach((row, i) => { row.price = row.total = [20, 30, 40, 40.5, 90, 95][i]!; });
    const grades = [["damaged", 2], ["moderately-played", 4], ["near-mint", 8], ["near-mint", 9], ["mint", 10], null] as const;
    regraded(f, [...grades], criteria);
    const shown: (string | null)[] = [], phases: string[] = [];
    f.events.phase = phase => { phases.push(phase); };
    f.events.preview = evaluation => {
        const pick = evaluation?.recommendations[0];
        shown.push(pick?.listingId ?? null);
        // What the page does with it.
        const { recommendations } = rankOffers(f.data, f.completed, criteria, false, evaluation);
        assert.deepEqual(recommendations.map(row => [row.listing.id, row.label]), pick ? [[pick.listingId, "best-overall"]] : []);
        assert.ok(!phases.includes("comparing"));
    };
    await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal, { workers: 1 });
    assert.ok(!shown.includes(f.rows[0]!.id), "a damaged copy is never the best so far");
    assert.equal(shown[0], f.rows[1]!.id);
    assert.equal(shown.at(-1), f.rows[3]!.id, "$40.50 for a 9 beats $40 for an 8 and $90 for a 10");
    assert.equal(new Set(shown).size, shown.length, "each only once");
    // A copy that is gone at its price check gives up its place.
    const g = harness(Array.from({ length: 2 }, () => card())), refresh = g.services.refresh, seen: (string | null)[] = [];
    g.rows.forEach((row, i) => { row.price = row.total = 30 + i; });
    regraded(g, [["near-mint", 8], ["near-mint", 8]], criteria);
    g.services.refresh = async (row, wanted, signal) => ({ ...await refresh(row, wanted, signal), ...(row.id === g.rows[0]!.id && { offerAvailable: false }) });
    g.events.preview = evaluation => { seen.push(evaluation?.recommendations[0]?.listingId ?? null); };
    await runDealWorkflow(g.data, criteria, g.services, g.events, new AbortController().signal, { workers: 1 });
    assert.deepEqual(seen, g.rows.map(row => row.id));
});

test("a copy whose seller's words keep it out of the search costs no photo check, even when few picks are found", async () => {
    // Feraligatr 5/111, December 25: a Near Mint search paid for strong grades of "DMG" and "HP Damaged" copies while it was short of picks.
    const f = harness(Array.from({ length: 4 }, () => card())), criteria: CardSearchRequest = { ...exact(card()), condition: "near-mint" };
    f.rows.forEach((row, i) => { row.price = row.total = 20 + 10 * i; row.title += ["", " DMG", " HP", " MP"][i]!; });
    const asked = regraded(f, f.rows.map(() => ["near-mint", 8]), criteria);
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal, { workers: 1 });
    assert.equal(outcome.status, "complete");
    assert.deepEqual(asked, [f.rows[0]!.id]);
    assert.deepEqual(f.calls.filter(call => call.id && call.id !== f.rows[0]!.id), [], "nor one called played, which is never shown as near mint");
    const all = harness(Array.from({ length: 2 }, () => card())), any = exact(card());
    all.rows.forEach((row, i) => { row.price = row.total = 20 + 10 * i; }); all.rows[1]!.title += " DMG";
    assert.equal(regraded(all, [["near-mint", 8], ["damaged", 2]], any).length, 0);
    await runDealWorkflow(all.data, any, all.services, all.events, new AbortController().signal, { workers: 1 });
    assert.ok(all.calls.some(call => call.id === all.rows[1]!.id && call.stage === "deep"), "any condition takes damaged copies too");
});

test("grading stops once cheaper graded copies already match the best a dearer one could be", async () => {
    const f = harness(Array.from({ length: 60 }, () => card())), criteria = exact(card());
    f.rows.forEach((row, i) => { row.price = row.total = 100 + 3 * i; });
    const asked = regraded(f, f.rows.map(() => ["lightly-played", 6]), criteria);
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal, { workers: 1 });
    assert.equal(outcome.status, "complete");
    assert.deepEqual(asked, f.rows.slice(0, asked.length).map(row => row.id), "the cheapest first");
    // The fifth costs $112. A dearer copy could be near mint and worth up to half as much again, and no more.
    const last = f.rows[asked.length - 1]!.total!;
    assert.ok(last > 112 * 1.25 && last < 112 * 1.6, `stopped after $${last}`);
    assert.deepEqual([...outcome.evaluation!.evaluatedListingIds].sort(), [...asked].sort(), "only graded copies are compared");
    assert.ok(f.calls.filter(call => call.stage === "deep").length <= asked.length + 3, "the others get no full check");
});

test("a clean copy is graded however many cheap worn ones there are", async () => {
    const f = harness(Array.from({ length: 60 }, () => card())), criteria = exact(card());
    f.rows.forEach((row, i) => { row.price = row.total = 50 + 2 * i; });
    for (const [i, total] of [[50, 225], [51, 340], [52, 360], [53, 400]] as const) { f.rows[i]!.title += " NM"; f.rows[i]!.price = f.rows[i]!.total = total; }
    const asked = regraded(f, f.rows.map((_, i) => i >= 50 && i < 54 ? ["near-mint", 8] : ["moderately-played", 4]), criteria);
    // The full checks saw the wear on the others, so they can't be worth more than a lightly played copy.
    const review = f.services.review;
    f.services.review = async (...args) => {
        const value = await review(...args), i = f.rows.findIndex(row => row.id === args[0].id);
        return args[2] === "deep" && !(i >= 50 && i < 54) ? { ...value, conditionAssessment: { ...value.conditionAssessment!, condition: "moderately-played", grade: 4, cgcGrade: 4.5 } } : value;
    };
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal, { workers: 1 });
    const clean = f.rows.slice(50, 54).map(row => row.id);
    assert.deepEqual(clean.filter(id => asked.includes(id)), clean.slice(0, 1), "one that costs less and is as clean settles the dearer ones");
    assert.ok(outcome.evaluation!.evaluatedListingIds.includes(clean[0]!));
    assert.ok(asked.includes(f.rows[0]!.id), "the cheapest copy is graded too");
    assert.ok(asked.length < 25, `${asked.length} grades`);
});

test("a search with its best copy fills up the picks without checking the whole list first", async () => {
    // Hydreigon 119/191 in saved searches: the cheapest copy was near mint, yet all 262 got a full check before a second pick was graded.
    const f = harness(Array.from({ length: 200 }, () => card())), criteria = exact(card());
    f.rows.forEach((row, i) => { row.price = row.total = 10 + i / 10; row.title += " NM"; });
    const asked = regraded(f, f.rows.map(() => ["near-mint", 8]), criteria), review = f.services.review, grade = f.services.regrade!;
    f.services.review = async (...args) => { await delay(1); return review(...args); };
    f.services.regrade = async (...args) => { await delay(3); return grade(...args); };
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal, { workers: 8 });
    assert.equal(outcome.status, "complete");
    assert.ok(asked.includes(f.rows[0]!.id));
    assert.ok(outcome.evaluation!.evaluatedListingIds.length >= 5, "five can still be shown");
    const deep = f.calls.filter(call => call.stage === "deep").length;
    assert.ok(deep < 60, `${deep} full checks`);
});

test("a Near Mint search grades the cheapest copies first, whatever their titles say, and never one sold as worn", async () => {
    const f = harness(Array.from({ length: 80 }, () => card())), criteria = { ...exact(card()), condition: "near-mint" as const };
    // Forty plain cheap copies, ten sold as worn, then thirty dearer ones sold as near mint.
    f.rows.forEach((row, i) => { row.price = row.total = 10 + i; row.title += i >= 50 ? " NM" : i >= 40 ? " MP" : ""; });
    const asked = regraded(f, f.rows.map((_, i) => i >= 50 ? ["near-mint", 8] : ["moderately-played", 4]), criteria);
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal, { workers: 1 });
    assert.deepEqual(asked, [...f.rows.slice(0, 40), ...f.rows.slice(50, 55)].map(row => row.id), "nor a dearer near mint one");
    assert.deepEqual([...outcome.evaluation!.evaluatedListingIds].sort(), f.rows.slice(50, 55).map(row => row.id).sort());
});

test("a copy sold as creased or with named damage is never graded in a search that can't show it", async () => {
    const f = harness(Array.from({ length: 12 }, () => card())), criteria = { ...exact(card()), condition: "lightly-played-or-better" as const };
    f.rows.forEach((row, i) => { row.price = row.total = 100 + i; if (i < 6) row.title += " creased"; });
    f.rows[0]!.title = "Card with tape on back";
    const asked = regraded(f, f.rows.map(() => ["near-mint", 8]), criteria);
    await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
    assert.deepEqual(asked.filter(id => f.rows.slice(0, 6).some(row => row.id === id)), []);
    assert.ok(asked.length >= 5);
});

test("a search that spends its money on grades still compares the copies it graded", async () => {
    const f = harness(Array.from({ length: 30 }, () => card())), criteria = exact(card());
    regraded(f, f.rows.map(() => ["moderately-played", 4]), criteria);
    const grade = f.services.regrade!;
    let left = 7;
    f.services.regrade = async (...args) => { if (left-- <= 0) throw new SearchRequestFailure("The photo review budget has been reached.", "limit"); return grade(...args); };
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "limited");
    assert.equal(outcome.evaluation!.evaluatedListingIds.length, 7);
});

test("a search always finishes, however its grades turn out and however many run at once", async () => {
    let seed = 7;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647, pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
    for (let round = 0; round < 60; round++) {
        const f = harness(Array.from({ length: 5 + Math.floor(random() * 70) }, () => card()));
        const criteria = { ...exact(card()), condition: pick(["any", "near-mint", "moderately-played", "exclude-damaged", "lightly-played-or-better", "damaged"] as const) };
        f.rows.forEach(row => { row.price = row.total = 10 + Math.floor(random() * 200); row.title += pick(["", "", " NM", " LP", " MP", " HP", " damaged"]); });
        const asked = regraded(f, f.rows.map(() => pick([null, ["near-mint", 8], ["lightly-played", 6], ["moderately-played", 4], ["heavily-played", 3], ["damaged", 2]] as const)), criteria);
        const grade = f.services.regrade!, review = f.services.review;
        f.services.regrade = async (...args) => { await delay(random() * 4); return grade(...args); };
        f.services.review = async (...args) => { await delay(random() * 3); return review(...args); };
        const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, AbortSignal.timeout(20_000), { workers: pick([1, 4, 96]) });
        assert.ok(["complete", "no-eligible"].includes(outcome.status), `${round}: ${outcome.status} ${outcome.note}`);
        assert.equal(new Set(asked).size, asked.length, "no copy is graded twice");
        // Nothing left ungraded could have changed the picks.
        const rows = f.rows.filter(row => !asked.includes(row.id));
        const rivals = f.rows.flatMap(row => { const value = outcome.reviews[row.id]?.result; return value?.strongGrade ? [rival(row, value, row.total! * 100, criteria)] : []; });
        if (!rows.length) continue;
        const missedOut = rows.filter(row => { const copy = prospect(row, row.total! * 100, criteria); return !settled(copy, rivals); });
        assert.deepEqual(missedOut.map(row => row.title), [], `${round} ${criteria.condition}`);
    }
});

test("a first grade outside the searched condition can't hide a clean copy, and the strong grade decides", async () => {
    const f = harness([card(), card(), card()]), criteria = { ...exact(card()), condition: "near-mint" as const }, review = f.services.review;
    f.services.review = async (...args) => {
        const value = await review(...args);
        return args[2] === "deep" && args[0].id === f.rows[0]!.id ? normalizeSavedCondition(criteria, { ...value, conditionAssessment: { ...value.conditionAssessment!, condition: "lightly-played", grade: 6, cgcGrade: 6.5 } }) : value;
    };
    regraded(f, [["near-mint", 8], ["lightly-played", 5], null], criteria);
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
    assert.deepEqual(outcome.evaluation!.evaluatedListingIds, [f.rows[0]!.id]);
    assert.equal(outcome.reviews[f.rows[0]!.id]!.result!.eligibleForComparison, true);
    assert.equal(outcome.reviews[f.rows[1]!.id]!.result!.eligibleForComparison, false);
});

test("a search keeps the order its strong grades ran in and what was known at each start", async () => {
    const f = harness(Array.from({ length: 6 }, () => card())), criteria = exact(card()), steps = new Map<string, GradeStep>();
    f.rows.forEach((row, i) => { row.price = row.total = 20 + 10 * i; });
    const asked = regraded(f, [["moderately-played", 4], ["near-mint", 8], null, ["damaged", 2], ["near-mint", 9], ["near-mint", 9]], criteria);
    await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal, { workers: 1, gradeSteps: steps });
    const started = [...steps].filter(([, step]) => step.start !== undefined).sort(([, a], [, b]) => a.start! - b.start!);
    assert.deepEqual(started.map(([id]) => id), asked);
    for (const [id, step] of started) {
        const i = f.rows.findIndex(row => row.id === id);
        assert.ok(step.ready <= step.start! && step.start! <= step.end!);
        assert.equal(step.cents, 2000 + 1000 * i);
        assert.equal(step.clean, true, "read before the strong grade replaced the first");
        assert.ok(step.most! >= step.likely! && step.likely! > 0);
        if (i < 4) assert.equal(step.level, [1, 3, undefined, null][i], `copy ${i}, and a damaged one displaces nothing`);
    }
    for (const [, step] of steps) if (step.start === undefined) assert.equal(step.level, undefined);
    // The search does the same without anywhere to keep them, and a stopped one keeps what it had.
    const g = harness(Array.from({ length: 6 }, () => card())), stop = new AbortController(), kept = new Map<string, GradeStep>();
    regraded(g, g.rows.map(() => ["near-mint", 8]), criteria);
    g.services.regrade = async () => { stop.abort(); return null; };
    await assert.rejects(runDealWorkflow(g.data, criteria, g.services, g.events, stop.signal, { workers: 1, gradeSteps: kept }));
    const [stopped] = [...kept.values()].filter(step => step.start !== undefined);
    assert.ok(stopped!.end! >= stopped!.start!);
    assert.equal(stopped!.level, undefined, "no grade came back");
});

test("a search keeps why each copy was left alone and how its delivery lookup went, without changing what it grades", async () => {
    const play = async (steps?: Map<string, GradeStep>) => {
        const f = harness(Array.from({ length: 60 }, () => card())), criteria = exact(card());
        f.rows.forEach((row, i) => { row.price = row.total = 100 + 3 * i; });
        f.rows[2]!.title += " DMG";
        const lookups = undelivered(f, 5, f.rows.slice(0, 2)), recover = f.services.recover!;
        f.services.recover = async (...args) => args[0] === f.rows[1]!.id ? { ...await recover(...args)!, price: 500 } as any : recover(...args);
        const asked = regraded(f, f.rows.map(() => ["lightly-played", 6]), criteria);
        await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal, { workers: 1, gradeSteps: steps });
        return { ids: f.rows.map(row => row.id), asked, lookups, calls: f.calls.length };
    };
    const steps = new Map<string, GradeStep>(), kept = await play(steps);
    assert.deepEqual(await play(), kept);
    const left = kept.ids.filter(id => !kept.asked.includes(id) && !kept.lookups.includes(id)).slice(5).map(id => steps.get(id)!.skip);
    assert.deepEqual([...new Set(left.map(skip => skip?.why))], ["beaten"]);
    assert.ok(left.some(skip => skip!.stage === "look"));
    for (const id of kept.asked) assert.equal(steps.get(id)!.skip, undefined);
    assert.ok(kept.lookups.length);
    for (const id of kept.lookups) {
        const { ready, start, end, result } = steps.get(id)!.delivery!;
        assert.ok(ready <= start! && start! <= end!);
        assert.equal(result, id === kept.ids[1] ? "price-changed" : "quoted");
    }
});

test("the first grades stand in only when no strong grade comes back", async () => {
    const f = harness([card(), card()]), criteria = exact(card());
    regraded(f, [null, null], criteria);
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
    assert.equal(outcome.evaluation!.evaluatedListingIds.length, 2);
});

test("a raw review budget stop finishes with the copies already checked", async () => {
    const f = harness([card(), card(), card()]), original = f.services.review;
    f.services.review = async (...args) => {
        if (args[0].id === f.rows[2]!.id) throw new SearchRequestFailure("Review budget reached", "limit");
        return original(...args);
    };
    const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal, { workers: 1 });
    assert.equal(outcome.status, "limited");
    assert.ok(outcome.evaluation?.recommendations.length, "completed copies still reach comparison");
    assert.ok(!outcome.evaluation?.evaluatedListingIds.includes(f.rows[2]!.id));
});

test("a search reaching its real raw budget still compares completed copies", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "raw-workflow-budget-"));
    const previous = process.env.POKESCOUT_AI_TIER;
    process.env.POKESCOUT_AI_TIER = "fast";
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await guard.configure({ paused: false, perSearchCapUsd: null });
        const f = harness(Array.from({ length: 20 }, () => card()));
        f.rows.forEach(row => { row.price = row.total = 100; });
        const context = { searchId: f.data.searchId, rawSearch: true }, originalReview = f.services.review, originalCompare = f.services.compare;
        f.services.review = async (...args) => {
            try {
                const held = await guard.reserve({ model: "gpt-6-luna", max_output_tokens: 7_000 }, context, "review");
                await guard.settle(held, { service_tier: "priority", usage: { input_tokens: 0, output_tokens: 7_000 } });
                return await originalReview(...args);
            } catch (error) {
                if (error instanceof SearchCostLimitError) throw new SearchRequestFailure("Review budget reached", "limit");
                throw error;
            }
        };
        f.services.compare = async (...args) => {
            const held = await guard.reserve({ model: "gpt-6-luna", max_output_tokens: 1000 }, context, "compare");
            await guard.settle(held, { service_tier: "priority", usage: { input_tokens: 0, output_tokens: 1000 } });
            return originalCompare(...args);
        };
        const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal, { workers: 1 });
        assert.equal(outcome.status, "limited");
        assert.ok(outcome.evaluation?.recommendations.length, "already completed reviews become picks");
        assert.ok((await guard.summary(context.searchId)).committedUsd <= 0.25);
    } finally {
        if (previous === undefined) delete process.env.POKESCOUT_AI_TIER; else process.env.POKESCOUT_AI_TIER = previous;
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test("all 200 eligible identities reach condition and comparison without stage quotas", async () => {
    const f = harness(Array.from({ length: 200 }, () => card()));
    f.rows.forEach(row => { row.price = row.total = 100; });
    const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "complete");
    assert.equal(f.calls.filter(call => call.stage === "initial").length, 200);
    assert.equal(f.calls.filter(call => call.stage === "deep").length, 200, "One full assessment per listing");
    assert.equal(f.calls.filter(call => call.stage === "screen").length, 0);
    assert.equal(outcome.evaluation?.evaluatedListingIds.length, 200);
    assert.equal(f.calls.filter(call => call.stage === "compare").length, 1);
});

test("a failed full assessment keeps identity and resume sends one full assessment without a new identity reading", async () => {
    const f = harness(), review = f.services.review;
    let fullFails = true, fullAttempts = 0;
    f.services.review = async (...args) => {
        if (args[2] === "deep") fullAttempts++;
        if (args[2] === "deep" && fullFails) throw Error("Full condition temporarily unavailable");
        return review(...args);
    };
    const stopped = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.equal(stopped.status, "partial");
    assert.equal(stopped.reviews[f.rows[0]!.id]!.result?.identityStatus ?? "confirmed", "confirmed");
    assert.equal(f.calls.filter(call => call.stage === "compare").length, 0);
    fullFails = false;
    const resumed = await runDealWorkflow(f.data, stopped.criteria, f.services, f.events, new AbortController().signal, { seed: stopped.reviews });
    assert.equal(resumed.status, "complete");
    assert.equal(f.actualIdentityReadings(), 1);
    assert.equal(f.calls.filter(call => call.stage === "screen").length, 0);
    assert.equal(fullAttempts, 2, "one failed attempt, one successful retry");
});

test("a full assessment outside the requested condition is excluded while the other copy is compared", async () => {
    const f = harness([card(), card()]), review = f.services.review;
    f.services.review = async (...args) => {
        const value = await review(...args);
        if (args[2] !== "deep" || args[0].id !== f.rows[0]!.id) return value;
        return { ...value, eligibleForComparison: false, conditionAssessment: { ...value.conditionAssessment!, condition: "moderately-played" as const, grade: 4, cgcGrade: 4 } };
    };
    const outcome = await runDealWorkflow(f.data, { ...exact(card()), condition: "near-mint" }, f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "complete");
    assert.deepEqual(f.calls.filter(call => call.stage === "deep").map(call => call.id).sort(), f.rows.map(row => row.id).sort());
    assert.deepEqual(outcome.evaluation!.evaluatedListingIds, [f.rows[1]!.id]);
});

test("an unusable per-card assessment excludes that listing without stopping other cards or buying a repair", async () => {
    for (const failure of ["invalid-response", "no-usable-photos"] as const) {
        const f = harness([card(), card()]), review = f.services.review;
        f.services.review = async (...args) => {
            const value = await review(...args);
            if (args[0].id === f.rows[0]!.id && args[2] !== "initial") return { ...value, analysisOutcome: failure, reviewStatus: "insufficient-evidence", conditionStatus: "failed",
                eligibleForComparison: false, conditionAssessment: undefined };
            return value;
        };
        const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
        assert.equal(outcome.status, "partial", failure);
        assert.deepEqual(outcome.evaluation?.evaluatedListingIds, [f.rows[1]!.id]);
        assert.equal(outcome.reviews[f.rows[0]!.id]!.result!.analysisOutcome, failure);
        assert.equal(outcome.reviews[f.rows[0]!.id]!.result!.conditionStatus, "failed");
        assert.equal(f.calls.filter(call => call.stage === "compare").length, 1);
        assert.equal(f.calls.filter(call => call.id === f.rows[0]!.id && call.stage !== "initial").length, 1);
        assert.equal(rankOffers(f.data, outcome.reviews, outcome.criteria, true, outcome.evaluation).recommendations.length, 1);
    }
});

test("progressive listing snapshots fill summaries and count each refreshed listing once", () => {
    const f = harness();
    const summary = { ...f.rows[0]!, detailStatus: "summary" as const, sourceFingerprint: undefined, images: [], image: null, total: null, shipping: null };
    const discovered = { ...f.data, candidates: [summary], detailChecks: 0, detailAttempts: 0 };
    const refreshed = applyListingSnapshot(discovered, f.rows[0]!);
    assert.equal(refreshed.detailChecks, 1);
    assert.equal(refreshed.detailAttempts, 1);
    assert.deepEqual(refreshed.candidates[0]!.images, f.rows[0]!.images);
    assert.equal(refreshed.candidates[0]!.sourceFingerprint, f.rows[0]!.sourceFingerprint);
    const repeated = applyListingSnapshot(refreshed, f.rows[0]!);
    assert.equal(repeated.detailChecks, 1, "condition/rescope does not count the same details again");
    const unknown = applyListingSnapshot(refreshed, listing(99));
    assert.equal(unknown, refreshed, "a response cannot inject another listing into the search");
    const later = { ...f.rows[0]!, sourceFingerprint: "new-photo-evidence", checkedAt: "2026-11-27T19:00:00.000Z" };
    const changed = applyListingSnapshot(refreshed, later);
    assert.equal(applyListingSnapshot(changed, f.rows[0]!).candidates[0]!.sourceFingerprint, "new-photo-evidence");
});

test("reused failed assessments keep comparison coverage partial without a replacement grade", async () => {
    const f = harness([card(), card()]), review = f.services.review;
    f.services.review = async (...args) => {
        const value = await review(...args);
        if (args[0].id !== f.rows[0]!.id) return value;
        return { ...value, mode: "deep", reviewStage: "condition", analysisOutcome: "invalid-response", identityStatus: "unresolved",
            identityTriage: undefined, verdict: "unclear", reviewStatus: "insufficient-evidence", conditionStatus: "failed",
            eligibleForComparison: false, conditionAssessment: undefined };
    };
    const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "partial");
    assert.match(outcome.note, /^1 listing had no usable photo check and was left out\./);
    assert.deepEqual(outcome.evaluation?.evaluatedListingIds, [f.rows[1]!.id]);
    assert.deepEqual(f.calls.filter(call => call.id === f.rows[0]!.id).map(call => call.stage), ["initial"]);
});

test("an exact Mint search ends with the excluded photo count and offers a retry only when downloads can change the result", async () => {
    for (const scenario of [
        { outcome: "invalid-response", failed: 0, retry: false },
        { outcome: "no-usable-photos", failed: 0, retry: false },
        { outcome: "no-usable-photos", failed: 1, retry: true },
        { outcome: "invalid-response", failed: 1, retry: true },
    ] as const) {
        const f = harness([card(), card()]), review = f.services.review;
        f.services.review = async (...args) => {
            const value = await review(...args);
            if (args[0].id !== f.rows[0]!.id || args[2] !== "deep") return value;
            return { ...value, analysisOutcome: scenario.outcome, conditionAssessment: undefined,
                conditionStatus: "failed", reviewStatus: "insufficient-evidence", eligibleForComparison: false,
                photoCoverage: { attempted: 1, failed: scenario.failed, omitted: 0, duplicates: 0 } };
        };
        const outcome = await runDealWorkflow(f.data, { ...exact(card()), condition: "mint" }, f.services, f.events, new AbortController().signal);
        assert.equal(outcome.status, scenario.retry ? "partial" : "no-eligible");
        assert.match(outcome.note, /1 listing/);
        assert.equal(outcome.note.includes("Finish checking"), scenario.retry);
        assert.equal(outcome.evaluation?.recommendations.length ?? 0, 0);
    }
});

test("a stopped summary-based search resumes accepted identity without another photo request", async () => {
    const f = harness();
    const complete = identity(f.rows[0]!, card(), exact(card()));
    complete.listingSnapshot = f.rows[0]!;
    const summaries = { ...f.data, candidates: [{ ...f.rows[0]!, detailStatus: "summary" as const, sourceFingerprint: undefined, price: null, shipping: null, total: null, images: [] }], detailChecks: 0 };
    const outcome = await runDealWorkflow(summaries, exact(card()), f.services, f.events, new AbortController().signal, { seed: { [f.rows[0]!.id]: { result: complete } } });
    assert.equal(outcome.status, "complete");
    assert.equal(f.calls.filter(call => call.stage === "initial").length, 0);
    assert.ok(f.calls.some(call => call.stage === "deep"), "condition still runs automatically");
});


test("one failed listing does not prevent other completed copies reaching comparison", async () => {
    for (const stage of ["initial", "deep", "refresh"]) {
        const f = harness([card(), card(), card(), card(), card(), card()]);
        const review = f.services.review, refresh = f.services.refresh;
        f.services.review = async (...args) => {
            if (args[0].id === f.rows[0]!.id && args[2] === stage) throw new Error("One unavailable listing");
            return review(...args);
        };
        f.services.refresh = async (...args) => {
            if (args[0].id === f.rows[0]!.id && stage === "refresh") throw new Error("One unavailable listing");
            return refresh(...args);
        };
        const result = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
        assert.equal(result.status, "partial", stage);
        assert.equal(result.evaluation?.evaluatedListingIds.length, 5, stage);
        assert.ok(!result.evaluation?.evaluatedListingIds.includes(f.rows[0]!.id));
        assert.match(result.reviews[f.rows[0]!.id]!.error!, /unavailable/);
    }
});

test("condition assessment overlaps identification while raw workers remain bounded", async () => {
    const count = RAW_FIRST_LOOK_WORKERS * 2;
    const f = harness(Array.from({ length: count }, () => card()));
    f.rows.forEach(row => { row.price = row.total = 100; });
    const firstPage = f.rows.slice(0, RAW_FIRST_LOOK_WORKERS + 4);
    const first = { ...f.data, candidates: firstPage, identityCandidateIds: firstPage.map(r => r.id) };
    const original = f.services.review;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    let active = 0, peak = 0, assessing = 0, assessPeak = 0, conditionStarted = false;
    f.services.review = async (...args) => {
        const deep = args[2] === "deep";
        active++; peak = Math.max(peak, active);
        if (deep) assessPeak = Math.max(assessPeak, ++assessing);
        try {
            if (args[2] === "initial" && args[0].id !== f.rows[0]!.id) await waiting;
            if (deep) { conditionStarted = true; release(); await new Promise(resolve => setTimeout(resolve, 5)); }
            return await original(...args);
        } finally { active--; if (deep) assessing--; }
    };
    async function* incoming() { await waiting; assert.ok(conditionStarted); yield f.data; }
    const result = await runDealWorkflow(first, exact(card()), f.services, f.events, AbortSignal.timeout(5000), { incoming: incoming(), workers: 96 });
    assert.equal(result.status, "complete");
    assert.equal(peak, RAW_FIRST_LOOK_WORKERS); assert.ok(conditionStarted);
    assert.equal(assessPeak, RAW_REVIEW_WORKERS, "full checks carry large photos, so fewer of them overlap");
    assert.equal(f.calls.filter(call => call.stage === "initial").length, count);
    assert.equal(f.calls.filter(call => call.stage === "deep").length, count);
    assert.equal(result.evaluation?.evaluatedListingIds.length, count);
});

test("raw photo deadline cannot mark a finished review queue partial during final price checks or ranking", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const phase of ["refreshing", "comparing"]) {
        const f = harness([card(), card()]);
        let timedOut: boolean | undefined;
        const original = f.events.phase;
        f.events.phase = (name, count) => {
            original(name, count);
            if (name === phase) t.mock.timers.tick(76_000);
        };
        const result = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal,
            { audit: (_slots, _skipped, expired) => { timedOut = expired; } });
        assert.equal(result.evaluation?.evaluatedListingIds.length, 2);
        assert.ok(f.phases.includes(phase));
        assert.equal(result.status, "complete", phase);
        assert.equal(timedOut, false, phase);
    }
});

test("tied delivered totals leave the same copy assessed at the deadline after a reversed page", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const reverse of [false, true]) {
        const f = harness([card(), card()]);
        const id = f.rows[0]!.id;
        for (const row of f.rows) row.total = row.price = 20;
        if (reverse) {
            f.data.candidates = [...f.rows].reverse();
            f.data.identityCandidateIds = f.data.candidates.map(r => r.id);
        }
        const review = f.services.review;
        f.services.review = async (...args) => {
            if (args[2] === "deep") t.mock.timers.tick(75_001);
            return review(...args);
        };
        const result = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal,
            { workers: 1, reviewTimeMs: 75_000 });
        assert.deepEqual(result.evaluation?.evaluatedListingIds, [id]);
    }
});

test("a later page can reach condition review under an extended test window only while admission remains open", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const reviewTimeMs of [75_000, 180_000]) {
        const f = harness([card(), card(), card()]);
        const [first, later, last] = f.rows as [SearchListing, SearchListing, SearchListing];
        const initial = { ...f.data, candidates: [first], identityCandidateIds: [first.id] };
        let release!: () => void;
        const ready = new Promise<void>(resolve => { release = resolve; });
        const original = f.events.reviewed;
        f.events.reviewed = (id, entry, count) => {
            original(id, entry, count);
            if (id === first.id && entry.result?.reviewStage === "condition") release();
        };
        async function* incoming() {
            await ready;
            t.mock.timers.tick(90_000);
            yield f.data;
        }
        const result = await runDealWorkflow(initial, exact(card()), f.services, f.events, new AbortController().signal,
            { workers: 1, reviewTimeMs, incoming: incoming() });
        const expected = reviewTimeMs === 75_000 ? [first.id] : [first.id, later.id, last.id];
        assert.deepEqual(f.calls.filter(c => c.stage === "deep").map(c => c.id), expected);
        assert.deepEqual(result.evaluation?.evaluatedListingIds, expected);
        assert.equal(result.status, reviewTimeMs === 75_000 ? "partial" : "complete");
    }
});

test("a progressing Mint Alakazam search finishes the exact printing even when the only qualifying copy is late", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const alakazam = card({ name: "Alakazam", catalogId: "base1-1", set: "Base Set", number: "001/102", year: 1999 });
    const target: CardSearchRequest = { ...exact(alakazam), condition: "mint" };
    for (const hasMint of [true, false]) {
        const f = harness(Array(8).fill(alakazam), { query: "Alakazam 1/102 Base Set holo", shippingDestination: "10001" });
        const lastId = f.rows.at(-1)!.id;
        const review = f.services.review;
        f.services.review = async (row, criteria, mode, signal) => {
            t.mock.timers.tick(12_000);
            const report = await review(row, criteria, mode, signal);
            report.refreshedTerms!.shippingDestination = "10001";
            if (hasMint && row.id === lastId && report.conditionAssessment) {
                Object.assign(report.conditionAssessment, { condition: "mint", grade: 9, cgcGrade: 9 });
            }
            return report;
        };
        const result = await runDealWorkflow(f.data, target, f.services, f.events, new AbortController().signal, { workers: 1 });
        assert.equal(result.status, hasMint ? "complete" : "no-eligible", result.note);
        assert.equal(f.calls.filter(c => c.stage === "deep").length, f.rows.length);
        assert.deepEqual(result.evaluation?.recommendations.map(pick => pick.listingId) ?? [], hasMint ? [lastId] : []);
        if (!hasMint) assert.match(result.note, /did not meet your condition/i);
    }
});

test("slow photo checks never end a search early, whatever condition was asked for", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const condition of ["any", "near-mint"] as const) {
        const f = harness([card(), card(), card()]);
        const review = f.services.review;
        f.services.review = async (row, criteria, mode, signal) => {
            t.mock.timers.tick(150_000);
            return review(row, criteria, mode, signal);
        };
        const result = await runDealWorkflow(f.data, { ...exact(card()), condition }, f.services, f.events,
            new AbortController().signal, { workers: 1 });
        assert.equal(result.status, "complete", condition + ": " + result.note);
        assert.equal(f.calls.filter(call => call.stage === "deep").length, 3, condition);
        assert.equal(result.evaluation?.evaluatedListingIds.length, 3, condition);
    }
});

test("a progressing exact condition search still stops when its original review budget is spent", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = harness([card(), card(), card(), card()]);
    const review = f.services.review;
    f.services.review = async (row, criteria, mode, signal) => {
        t.mock.timers.tick(20_000);
        if (mode === "deep" && row.id === f.rows[2]!.id) throw new SearchRequestFailure("Review budget reached", "limit");
        return review(row, criteria, mode, signal);
    };
    const result = await runDealWorkflow(f.data, { ...exact(card()), condition: "mint" }, f.services, f.events,
        new AbortController().signal, { workers: 1 });
    assert.equal(result.status, "limited");
    assert.equal(result.evaluation, null);
    assert.equal(f.actualIdentityReadings(), 3);
});

test("a raw review deadline compares completed assessments and starts no new reviews", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = harness(Array.from({ length: 8 }, () => card()));
    const original = f.services.review;
    let calls = 0;
    f.services.review = async (...args) => {
        if (++calls === 3) t.mock.timers.tick(25);
        return original(...args);
    };
    const result = await runDealWorkflow(f.data, exact(card()), f.services, f.events, AbortSignal.timeout(5000),
        { workers: 1, reviewTimeMs: 25 });
    assert.equal(result.status, "partial");
    assert.match(result.note, /time limit/);
    assert.ok(result.evaluation?.recommendations.length, "a fully assessed listing remains eligible");
    assert.ok(result.evaluation!.evaluatedListingIds.every(id => result.reviews[id]?.result?.reviewStage === "condition"));
    assert.equal(calls, 3, "no new review starts once the window closes");
});

test("a raw deadline never turns an initial-only photo check into a pick", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = harness([card(), card()]);
    const original = f.services.review;
    f.services.review = async (...args) => { t.mock.timers.tick(10); return original(...args); };
    const result = await runDealWorkflow(f.data, exact(card()), f.services, f.events, AbortSignal.timeout(5000),
        { workers: 1, reviewTimeMs: 10 });
    assert.equal(result.status, "partial");
    assert.match(result.note, /time limit/);
    assert.equal(result.evaluation, null);
    assert.equal(f.calls.filter(call => call.stage === "compare").length, 0);
});


test("reaching the photo limit drains active work and compares only fully assessed offers", async () => {
    const f = harness(Array.from({ length: 30 }, () => card()));
    const review = f.services.review;
    let attempts = 0;
    f.services.review = async (...args) => {
        if (args[2] === "deep" && ++attempts > 2) throw new SearchRequestFailure("Review limit", "limit");
        return review(...args);
    };
    const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "limited");
    assert.match(outcome.note, /budget/);
    assert.equal(outcome.evaluation?.evaluatedListingIds.length, 2);
    assert.equal(outcome.evaluation?.recommendations.length, 1);
    assert.ok(attempts <= 6);
    assert.equal(f.calls.filter(call => call.stage === "compare").length, 1);
});

test("a comparison that cannot fit in the budget neither invents a pick nor requests a retry", async () => {
    const f = harness();
    f.services.compare = async () => { throw new SearchRequestFailure("Comparison limit", "limit"); };
    const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "limited");
    assert.equal(outcome.evaluation, null);
    assert.equal(outcome.reviews[f.rows[0]!.id]?.result?.conditionStatus, "complete");
});

test("search-wide spending and storage failures stop dispatch rather than becoming isolated listing errors", async () => {
    const f = harness(Array.from({ length: 12 }, () => card()));
    let attempts = 0;
    f.services.review = async () => { attempts++; throw new SearchRequestFailure("Storage is unavailable", "search"); };
    const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "partial"); assert.match(outcome.note, /Storage/);
    assert.ok(attempts <= 4); assert.equal(outcome.evaluation, null);
});

test("a graded search without one exact printing does no photo work at all", async () => {
    const f = harness([card(), card()]);
    const target: CardSearchRequest = { ...broad, grader: "PSA", grade: "9" };
    let queued = 0;
    f.services.graded = async () => { queued++; return { status: "complete", note: "", evaluation: null }; };
    const outcome = await runDealWorkflow(f.data, target, f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "no-eligible");
    assert.match(outcome.note, /exact printing/);
    assert.equal(queued, 0);
    assert.deepEqual(f.calls, []);
});

test("the lead-photo check screens wrong copies before any quote or label read", async () => {
    const f = gradedFixture([100, 110, 120, 130, 140]);
    const screened: string[] = [];
    let fallbackCalls = 0;
    f.hooks.fallback = async () => { fallbackCalls++; return []; };
    f.hooks.check = async row => row.id === f.ids[0] || row.id === f.ids[2]
        ? { plausible: false, reason: "The label shows grade 2. You asked for 9." } : { plausible: true };
    const reviewed = f.events.reviewed;
    f.events.reviewed = (id, entry, completed) => { if (entry.error?.includes("grade 2") && entry.screened) screened.push(id); reviewed(id, entry, completed); };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.equal(result.status, "complete", result.note);
    assert.equal(fallbackCalls, 0, "three verified default picks skip the fallback");
    assert.deepEqual(screened.sort(), [f.ids[0], f.ids[2]].sort());
    assert.ok(!f.quotes.includes(f.ids[0]!) && !f.quotes.includes(f.ids[2]!), "screened copies are never quoted");
    assert.deepEqual(f.visited, [f.ids[1], f.ids[3], f.ids[4]]);
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [110, 130, 140]);
});

test("an ungraded search pays for no photo check of a title that names another card", async () => {
    const f = harness(Array.from({ length: 6 }, () => card()));
    f.rows.forEach((row, i) => { row.title = i < 2 ? "Venusaur Japanese Holo" : "Venusaur Holo"; });
    const reported: string[] = [], reviewed = f.events.reviewed;
    f.events.reviewed = (id, entry, completed) => { if (entry.otherCard) reported.push(id); reviewed(id, entry, completed); };
    const result = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    const skipped = f.rows.slice(0, 2).map(row => row.id);
    assert.equal(result.status, "complete", result.note);
    assert.deepEqual(reported.sort(), skipped.sort(), "the panel hears about each one once");
    assert.ok(!f.calls.some(call => skipped.includes(call.id!)));
    assert.equal(f.calls.filter(call => call.stage === "initial").length, 4);
    assert.ok(result.evaluation?.recommendations.length);
});

test("a graded 1st Edition search checks titles that say so first, and a cheaper silent title still wins", async () => {
    const f = gradedFixture([100, 110, 120, 200, 210]);
    f.target.edition = "first-edition";
    const read = f.services.review;
    f.services.review = async (...args) => { const result = await read(...args); result.slabLabel!.edition = "first-edition"; return result; };
    f.data.candidates.forEach((row, i) => { row.price = [100, 110, 120, 200, 210][i]!; row.title = i > 2 ? "Venusaur 1st Edition PSA 9" : "Venusaur PSA 9"; });
    const checked: string[] = [];
    f.hooks.check = async row => { checked.push(row.id); return { plausible: row.id !== f.ids[0] }; };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.deepEqual(checked, [f.ids[3], f.ids[4], f.ids[0], f.ids[1], f.ids[2]]);
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [110, 120, 200]);
});

test("immediate photo results wait for slow label reads instead of racing above the picks", async () => {
    const f = gradedFixture(Array.from({ length: 30 }, (_, i) => 100 + i * 10));
    // Free shipping: each summary price is the delivered total.
    f.data.candidates.forEach((row, i) => { row.price = 100 + i * 10; });
    const checked: string[] = [];
    f.hooks.check = async row => { checked.push(row.id); return { plausible: true }; };
    const read = f.services.review;
    f.services.review = async (...args) => { await new Promise<void>(resolve => setImmediate(resolve)); return read(...args); };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.equal(result.status, "complete", result.note);
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [100, 110, 120]);
    assert.deepEqual(f.visited.slice().sort(), f.ids.slice(0, 3).sort());
    assert.ok(f.visited.every(id => checked.includes(id)), "the queue still checks every finalist");
    assert.ok(checked.length <= 9, `photo checks stop near the picks (${checked.length} of 30 checked)`);
});

test("a copy with no usable delivery quote is ruled out with its reason, never dropped silently", async () => {
    const f = gradedFixture([100, null, 120, 130]);
    f.specs[1]!.reasons = ["The seller doesn't quote shipping to your address.", ...f.specs[1]!.reasons];
    const ruled: Record<string, string | undefined> = {};
    const reviewed = f.events.reviewed;
    f.events.reviewed = (id, entry, completed) => { ruled[id] = entry.error; reviewed(id, entry, completed); };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.equal(result.status, "complete", result.note);
    assert.match(ruled[f.ids[1]!] ?? "", /shipping to your address/);
    assert.ok(!f.visited.includes(f.ids[1]!), "no label read for a copy that can't be delivered");
});

test("an unreadable copy makes a graded result partial only when it could have changed the picks", async () => {
    for (const [failed, title, partial] of [[1, "", true], [1, "Japanese Blastoise CD Promo PSA 9", false]] as const) {
        const f = gradedFixture([100, 105, 120, 130, 140]);
        f.data.candidates[failed]!.title = title || f.data.candidates[failed]!.title;
        f.data.candidates.forEach((row, i) => { row.price = f.specs[i]!.total; });
        f.hooks.check = async () => ({ plausible: true });
        const read = f.services.review;
        f.services.review = async (row, ...rest) => {
            const review = await read(row, ...rest);
            return row.id !== f.ids[failed] ? review : { ...review, analysisOutcome: "failed", eligibleForComparison: false };
        };
        const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
        assert.equal(result.status, partial ? "partial" : "complete", title || "plain title");
    }
    // A failure priced above the last pick never could have placed.
    const f = gradedFixture([100, 110, 120, 500]);
    f.data.candidates.forEach((row, i) => { row.price = f.specs[i]!.total; });
    const read = f.services.review;
    f.services.review = async (row, ...rest) => {
        const review = await read(row, ...rest);
        return row.id !== f.ids[3] ? review : { ...review, analysisOutcome: "failed", eligibleForComparison: false };
    };
    assert.equal((await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal)).status, "complete");
});

test("label reads run side by side up to the open pick places, with quotes alongside", async () => {
    const f = gradedFixture([100, 110, 120, 130, 140, 150]);
    const read = f.services.review;
    let inFlight = 0, most = 0;
    f.services.review = async (...args) => {
        inFlight++; most = Math.max(most, inFlight);
        await new Promise<void>(resolve => setImmediate(resolve));
        try { return await read(...args); } finally { inFlight--; }
    };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.equal(result.status, "complete", result.note);
    assert.equal(most, 3, "three open places allow three label reads at once");
    assert.deepEqual(f.visited.slice().sort(), f.ids.slice(0, 3).sort(), "never a label beyond the three cheapest matches");
});

test("after two matches, wrong copies widen the label reads back to three at once", async () => {
    const f = gradedFixture([100, 110, 120, 130, 140, 150, 160, 170, 180]);
    const read = f.services.review;
    const wrong = new Set(f.ids.slice(2, 6));
    let inFlight = 0, most = 0, matched = 0;
    f.services.review = async (row, ...rest) => {
        inFlight++;
        if (matched >= 2) most = Math.max(most, inFlight);
        await new Promise<void>(resolve => setImmediate(resolve));
        try {
            const review = await read(row, ...rest);
            if (!wrong.has(row.id)) { matched++; return review; }
            const { slabLabel: _, ...other } = review;
            return { ...other, eligibleForComparison: false, verdict: "conflicting-evidence", summary: "The label shows PSA 2." };
        } finally { inFlight--; }
    };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.equal(result.status, "complete", result.note);
    assert.ok(most >= 2, `one open place still reads more than one copy at a time after wrong copies (most ${most})`);
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.listingId), [f.ids[0], f.ids[1], f.ids[6]], "picks stay the three cheapest matches");
});

test("seller wording that suggests another printing only moves a copy back; its photo still decides", async () => {
    const f = gradedFixture([100, 110, 120, 130]);
    f.data.candidates[0]!.title = "2016 Pokemon XY Evolutions Holo PSA 9";
    f.data.candidates[1]!.title = "Japanese Base Set PSA 9";
    const order: string[] = [];
    f.hooks.check = async row => { order.push(row.id); return { plausible: row.id !== f.ids[0] }; };
    f.target.year = 2001;
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.deepEqual(order.slice(-2).sort(), [f.ids[0], f.ids[1]].sort(), "doubtful titles are checked last");
    assert.ok(f.visited.includes(f.ids[1]!), "a mislabeled copy that passes its photo check stays in the running");
    assert.ok(result.evaluation?.recommendations.some(p => p.listingId === f.ids[1]));
});

test("an unsure label reading that could make the picks gets one second look; a proven wrong copy never does", async () => {
    const f = gradedFixture([100, 110, 120, 130, 140, 150, 160, 170]);
    const read = f.services.review;
    const looks: string[] = [];
    // Copies 0, 2, 3, 4 and 5 read as unsure at first; copy 1 is proven wrong.
    const unsure = new Set([f.ids[0], f.ids[2], f.ids[3], f.ids[4], f.ids[5]]);
    f.services.review = async (row, criteria, mode, signal, secondLook) => {
        const review = await read(row, criteria, mode, signal);
        if (secondLook) { looks.push(row.id); return review; }
        if (row.id !== f.ids[1] && !unsure.has(row.id)) return review;
        const { slabLabel: _, ...rest } = review;
        return { ...rest, eligibleForComparison: false, verdict: "conflicting-evidence",
            ...(row.id === f.ids[1] ? { summary: "The label shows PSA 2." } : { labelUnsure: "printing" as const }) };
    };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.equal(result.status, "complete", result.note);
    assert.ok(!looks.includes(f.ids[1]!), "positive proof is final");
    assert.equal(looks.length, 3, "at most three second looks per search");
    assert.deepEqual(looks.slice().sort(), [f.ids[0], f.ids[2], f.ids[3]].sort(), "the cheapest unsure copies get them");
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [100, 120, 130]);
});

test("a label check that errors or gives no usable answer is asked again once, and a wrong copy still isn't", async () => {
    const f = gradedFixture([100, 110, 120, 130, 140]);
    const read = f.services.review;
    const looks: string[] = [];
    f.services.review = async (row, criteria, mode, signal, secondLook) => {
        if (secondLook) { looks.push(`${row.id}:${secondLook}`); return read(row, criteria, mode, signal); }
        if (row.id === f.ids[0]) throw new Error("The photo download timed out.");
        const review = await read(row, criteria, mode, signal);
        if (row.id !== f.ids[1]) return review;
        const { slabLabel: _, ...rest } = review;
        return { ...rest, eligibleForComparison: false, analysisOutcome: "invalid-response" };
    };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.deepEqual(looks.sort(), [`${f.ids[0]}:label`, `${f.ids[1]}:label`].sort());
    assert.equal(result.status, "complete", result.note);
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [100, 110, 120]);
});

test("second looks stop at the per-search limit even when they stay unsure", async () => {
    const f = gradedFixture([100, 110, 120, 130, 140, 150]);
    const read = f.services.review;
    let looks = 0;
    f.services.review = async (row, criteria, mode, signal, secondLook) => {
        const review = await read(row, criteria, mode, signal);
        if (secondLook) looks++;
        if (row.id === f.ids[5]) return review;
        const { slabLabel: _, ...rest } = review;
        return { ...rest, eligibleForComparison: false, verdict: "conflicting-evidence", labelUnsure: "label" as const };
    };
    const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
    assert.equal(looks, 3);
    assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [150]);
});

test("a copy whose lead photo seemed to show another grade gets a second look, and the first reading stands when that look costs too much", async () => {
    for (const affordable of [true, false]) {
        const f = gradedFixture([100, 110, 120, 130]);
        const read = f.services.review;
        const looks: string[] = [];
        f.services.check = async row => ({ plausible: true, ...(row.id === f.ids[0] && { labelDoubt: true as const }) });
        f.services.review = async (row, criteria, mode, signal, secondLook) => {
            if (secondLook) {
                looks.push(`${row.id}:${secondLook}`);
                if (!affordable) throw new SearchCostLimitError();
            }
            return read(row, criteria, mode, signal);
        };
        const result = await runDealWorkflow(f.data, f.target, f.services, f.events, new AbortController().signal);
        assert.deepEqual(looks, [`${f.ids[0]}:label`]);
        assert.equal(result.status, "complete", result.note);
        assert.deepEqual(result.evaluation?.recommendations.map(p => p.total), [100, 110, 120]);
    }
});

test("Expedition Charizard BGS 8 finds the $2170.53 copy by the set name sellers write, without the card-number fallback", async () => {
    const printing = card({ name: "Charizard", number: "6/165", set: "Expedition Base Set", year: 2002 });
    const f = gradedFixture([2819.30, 3335.96, 2170.53], printing, "BGS", "8");
    const ids = ["v1|407432488851|0", "v1|158313003461|0", "v1|327409316642|0"];
    for (const [i, row] of f.data.candidates.entries()) {
        row.id = f.specs[i]!.id = ids[i]!;
    }
    const winner = f.specs[2]!;
    Object.assign(winner, { price: 2133.20, shipping: 37.33 });
    const captured: [string, string][] = [
        ["v1|287300919145|0", "Pokemon TCG BGS 8 CHARIZARD HOLO R 6/165 EXPEDITION - 2002 ITALIAN ITA"],
        ["v1|327409316642|0", "Pokemon Charizard Holo English 6/165 Expedition PSA BGS 8 Mint"],
        ["v1|407432488851|0", "Charizard 6/165 | Pop 109 | Swirl Holo | Expedition | BGS (PSA) 8.5 | Pokemon"],
        ["v1|158313003461|0", "2002 Expedition Charizard 6/165 (BGS 8.5)"],
        ["v1|960275389267|0", "2002 Expedition Charizard Holo #6/165 – BGS 8.5 NM-MT+ (regrade)"],
        ["v1|840078983422|0", "Charizard #6/165HOLO R ENG 🇬🇧 Expedition 💫NM/ Mint 🧨BGS 8,5💥 Pokémon Card📩"],
    ];
    const queries: string[] = [];
    const criteria = parseCardSearch({ ...f.target, edition: "any" });
    Object.assign(f.target, criteria);
    const signal = new AbortController().signal;
    const browse = {
        searchId: () => f.data.searchId, destination: () => zip, now: () => new Date(at), quoteShipping: () => 0,
        search: async (params: URLSearchParams) => {
            const q = params.get("q")!;
            queries.push(q);
            // eBay requires every word: sellers write "Expedition", rarely "Expedition Base Set".
            const items = q === "Charizard Expedition BGS 8" || q === "Charizard 6/165 BGS 8" ? captured : [];
            return { itemSummaries: items.map(([itemId, title]): SearchItem => ({ itemId, title, buyingOptions: ["FIXED_PRICE"] })) };
        },
    };
    const inventory = await runCardSearch(criteria, browse, signal);
    const screened: string[] = [];
    f.hooks.check = async row => {
        screened.push(row.id);
        return { plausible: row.id === winner.id };
    };
    assert.ok(inventory.identityCandidateIds?.includes(winner.id), "the default search already holds the mixed-title copy");
    f.hooks.fallback = () => searchByCardNumber(criteria, inventory, signal, browse);
    const result = await runDealWorkflow(inventory, criteria, f.services, f.events, signal);
    assert.deepEqual(result.evaluation?.recommendations.map(p => [p.listingId, p.total]), [[winner.id, 2170.53]]);
    assert.deepEqual(queries, ["Charizard Expedition BGS 8", "Charizard 6/165 BGS 8"], "the fallback finds nothing new");
    assert.equal(screened.length, new Set(screened).size, "overlapping listings get one photo check");
});

test("five cheaper good copies do not exclude offers within the 20% band", async () => {
    const f = harness(Array.from({ length: 20 }, () => card()));
    const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "complete");
    const deep = f.calls.filter(call => call.stage === "deep").map(call => call.id);
    const totals = [...f.rows].sort((a, b) => a.total! - b.total!).map(row => row.id);
    const initial = f.calls.filter(call => call.stage === "initial").map(call => call.id);
    assert.equal(initial.length, 20);
    assert.deepEqual(initial.slice(0, 5), totals.slice(0, 5), "the cheapest copies get the first looks");
    assert.equal(deep.length, 20);
    assert.deepEqual(totals.slice(0, 5).filter(id => deep.includes(id)).length, 5, "the cheapest copies are checked first");
});

/** Copies eBay returned without a delivery cost. A lookup adds `delivery` dollars, or finds nothing. */
function undelivered(f: ReturnType<typeof harness>, delivery: number | null = 5, rows = f.rows) {
    const lookups: string[] = [];
    for (const row of rows) row.shipping = row.total = null;
    f.services.recover = async (id, fingerprint) => {
        const row = f.rows.find(item => item.id === id)!;
        assert.equal(fingerprint, row.sourceFingerprint);
        lookups.push(id);
        return delivery == null ? null : { price: row.price, shipping: delivery, total: row.price! + delivery, shippingDestination: zip, checkedAt: at, availability: "ACTIVE" };
    };
    return lookups;
}
test("a copy with no delivery cost is graded from its photos, then compared only with a confirmed in-range total", async () => {
    for (const [delivery, compared] of [[3, true], [null, false], [14, false]] as const) {
        const f = harness(), lookups = undelivered(f, delivery), row = f.rows[0]!;
        const outcome = await runDealWorkflow(f.data, { ...exact(card()), maxPrice: 110 }, f.services, f.events, new AbortController().signal);
        assert.equal(f.calls.some(call => call.stage === "deep"), true);
        assert.deepEqual(lookups, [row.id]);
        assert.equal(f.calls.some(call => call.stage === "compare"), compared);
        assert.deepEqual(outcome.evaluation?.recommendations.map(pick => pick.total) ?? [], compared ? [104] : []);
    }
});

for (const late of [false, true]) test("every copy without a delivery cost gets a photo check, and the cheapest get the lookups" + (late ? ", late pages included" : ""), async () => {
    // Dark Raichu 83/82, December 23: 120 of 291 copies were never looked at.
    const f = harness(Array.from({ length: 60 }, () => card()));
    const lookups = undelivered(f), cheapest = [...f.rows].sort((a, b) => a.price! - b.price!).slice(0, DELIVERY_LOOKUP_CAP).map(row => row.id);
    const first = { ...f.data, candidates: f.rows.slice(0, 40), identityCandidateIds: f.rows.slice(0, 40).map(row => row.id) };
    async function* later() { await new Promise<void>(resolve => setImmediate(resolve)); yield f.data; }
    let compared: string[] = [];
    const compare = f.services.compare;
    f.services.compare = (criteria, ids, signal) => { compared = ids; return compare(criteria, ids, signal); };
    await runDealWorkflow(late ? first : f.data, exact(card()), f.services, f.events, new AbortController().signal,
        { workers: RAW_REVIEW_WORKERS, incoming: late ? later() : undefined });
    assert.equal(new Set(f.calls.filter(call => call.stage === "initial").map(call => call.id)).size, 60);
    assert.deepEqual([...lookups].sort(), [...cheapest].sort());
    assert.deepEqual([...compared].sort(), [...cheapest].sort());
    assert.equal(new Set(lookups).size, lookups.length);
});

test("a copy with no delivery cost that can't become a pick says why instead of vanishing", async () => {
    const f = harness(Array.from({ length: 3 }, () => card())), lookups = undelivered(f);
    const [tooDear, unpriced, fine] = f.rows;
    tooDear!.price = 120;
    unpriced!.price = null;
    const outcome = await runDealWorkflow(f.data, { ...exact(card()), maxPrice: 110 }, f.services, f.events, new AbortController().signal);
    assert.deepEqual([tooDear, unpriced].map(row => outcome.reviews[row!.id]?.error),
        ["The item price alone is above your price range.", "eBay gave no price for this listing."]);
    for (const row of [tooDear, unpriced]) assert.deepEqual([outcome.reviews[row!.id]?.screened, outcome.reviews[row!.id]?.otherCard], [true, undefined]);
    assert.deepEqual(Object.keys(f.completed), [fine!.id], "progress shows only checked copies");
    assert.deepEqual([...new Set(f.calls.filter(call => call.id).map(call => call.id))], [fine!.id], "none of them costs a photo check");
    assert.deepEqual(lookups, [fine!.id]);
});

test("a search never asks for more delivery lookups than its limit, even when none succeeds", async () => {
    const f = harness(Array.from({ length: 30 }, () => card()));
    const lookups = undelivered(f, null);
    await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.equal(lookups.length, DELIVERY_LOOKUP_CAP);
    assert.equal(new Set(lookups).size, lookups.length);
});

test("one lookup in four goes to the copy most likely to be clean, however many cheap worn ones wait", async () => {
    // Scyther 10/64, December 26: cheap worn copies took all fourteen lookups that eBay's limit left, and the clean copies a careful shopper chose got none.
    const f = harness(Array.from({ length: 30 }, () => card())), criteria = exact(card()), clean = f.rows[29]!, review = f.services.review;
    f.rows.forEach((row, i) => { row.price = row.total = 100 + i; });
    clean.price = 210;
    const lookups = undelivered(f);
    f.services.review = async (...args) => {
        const value = await review(...args), grade = args[0].id === clean.id ? 7 : 4;
        return args[2] !== "deep" ? value : { ...value, conditionAssessment: { ...value.conditionAssessment!, condition: grade === 7 ? "near-mint" : "moderately-played", grade, cgcGrade: grade } };
    };
    regraded(f, f.rows.map(row => row === clean ? ["near-mint", 8] : ["moderately-played", 4]), criteria);
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
    assert.ok(lookups.slice(0, 4).includes(clean.id), `lookup ${lookups.indexOf(clean.id)}`);
    assert.ok(outcome.evaluation!.evaluatedListingIds.includes(clean.id));
});

test("dearer copies without a delivery cost are fully checked one for every three that could still beat the fifth pick", async () => {
    // Scyther 10/64, December 26: 210 of these checks were paid for, and at most twenty copies could be looked up.
    const f = harness(Array.from({ length: 90 }, () => card())), criteria = exact(card()), review = f.services.review, cheap = new Set(f.rows.slice(0, 30).map(row => row.id));
    f.rows.forEach((row, i) => { row.price = row.total = i < 30 ? 50 + i / 10 : 150 + i; });
    undelivered(f);
    const checked = new Set<string>();
    f.services.review = async (...args) => {
        const value = await review(...args);
        if (args[2] !== "deep") return value;
        checked.add(args[0].id);
        const clean = args[0].id === f.rows[0]!.id;
        return { ...value, conditionAssessment: { ...value.conditionAssessment!, condition: clean ? "near-mint" : "moderately-played", grade: clean ? 8 : 4, cgcGrade: clean ? 8.5 : 4.5 } };
    };
    regraded(f, f.rows.map((_, i) => i ? null : ["near-mint", 8]), criteria);
    await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
    const dearer = [...checked].filter(id => !cheap.has(id)).length;
    assert.equal(checked.size - dearer, 30);
    assert.ok(dearer > 0 && dearer <= 10, `${dearer} dearer ones`);
});

test("a search for one worn condition reads the seller's box of a copy whose photos look better, before a grade is paid for", async () => {
    // eBay's search page says only "Ungraded", and the one copy that fits was dropped before its listing was read.
    for (const calls of [20, 0]) {
        const f = harness(Array.from({ length: 4 }, () => card())), criteria = { ...exact(card()), condition: "lightly-played" as const }, fits = f.rows[2]!, review = f.services.review;
        f.rows.forEach((row, i) => { row.condition = "Ungraded"; row.price = row.total = 100 + i; });
        const read: string[] = [], boxes = new Map([[fits.id, "Lightly played (Excellent)"]]), gradeSteps = new Map<string, GradeStep>();
        f.services.recover = async (id, _fingerprint, _signal, open) => {
            if (read.length >= calls) return "no-calls";
            read.push(id);
            assert.equal(open, true, "its delivery cost is known");
            const row = f.rows.find(item => item.id === id)!;
            return { price: row.price, shipping: 0, total: row.price, shippingDestination: zip, checkedAt: at, availability: "ACTIVE" };
        };
        f.services.review = async (...args) => {
            const value = await review(...args), box = read.includes(args[0].id) && boxes.get(args[0].id);
            return box && value.conditionAssessment ? { ...value, listingSnapshot: { ...args[0], condition: box, checkedAt: new Date(Date.parse(at) + 60_000).toISOString() }, conditionAssessment: { ...value.conditionAssessment, condition: "lightly-played" } } : value;
        };
        const asked = regraded(f, f.rows.map(row => [calls && row === fits ? "lightly-played" : "near-mint", 8]), criteria);
        const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal, { gradeSteps });
        assert.deepEqual(outcome.evaluation?.recommendations.map(pick => pick.listingId) ?? [], calls ? [fits.id] : []);
        assert.deepEqual([...read].sort(), calls ? f.rows.map(row => row.id).sort() : []);
        if (calls) assert.equal(asked[0], fits.id);
        else assert.ok([...gradeSteps.values()].some(step => step.delivery?.result === "no-calls"), "the record says its box was never read");
    }
});

test("a lookup eBay's limit refuses is recorded as such, and no more are asked for", async () => {
    // Scyther 10/64, December 26: six result pages left calls for fourteen lookups. The last six copies were recorded as gone.
    const f = harness(Array.from({ length: 12 }, () => card())), criteria = exact(card()), lookups = undelivered(f), recover = f.services.recover!, gradeSteps = new Map<string, GradeStep>();
    let calls = 0;
    f.services.recover = async (...args) => ++calls > 5 ? "no-calls" : recover(...args);
    regraded(f, f.rows.map(() => ["moderately-played", 4]), criteria);
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal, { gradeSteps });
    assert.equal(calls, 8, "the four already on their way are the last");
    const results = [...gradeSteps.values()].map(step => step.delivery?.result);
    assert.deepEqual([results.filter(result => result === "quoted").length, results.filter(result => result === "no-calls").length, results.includes("gone")], [5, 3, false]);
    assert.deepEqual([...outcome.evaluation!.evaluatedListingIds].sort(), [...lookups].sort());
});

test("a copy sold as near mint gets its delivery cost and a strong grade, whatever its first grade said", async () => {
    // Nidoking 11/102, December 23: three cheaper near mint copies had first grades of 5 and 6, so none was looked up.
    const f = harness(Array.from({ length: 40 }, () => card())), criteria = { ...exact(card()), condition: "near-mint" as const }, review = f.services.review;
    f.rows.forEach((row, i) => { row.price = row.total = 10 + i; if (i >= 38) row.title += " NM"; });
    const lookups = undelivered(f, 5, f.rows.slice(30)), last = f.rows[39]!;
    f.services.review = async (...args) => {
        const value = await review(...args);
        if (args[2] !== "deep") return value;
        const outside = [...value.warnings, CONDITION_OUTSIDE_SEARCH];
        return { ...value, conditionAssessment: { ...value.conditionAssessment!, condition: "lightly-played", grade: 5, cgcGrade: 5.5 },
            eligibleForComparison: false, warnings: outside, remainingQuestions: outside };
    };
    const asked = regraded(f, f.rows.map((_, i) => i >= 38 ? ["near-mint", 8] : ["lightly-played", 5]), criteria);
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
    assert.ok(f.rows.slice(38).every(row => lookups.includes(row.id)));
    assert.ok(asked.includes(last.id));
    assert.equal(asked.length, 40, "too few near mint ones to leave a plain one out");
    assert.deepEqual([...outcome.evaluation!.evaluatedListingIds].sort(), f.rows.slice(38).map(row => row.id).sort());
});

test("copies with no delivery cost are checked last, and only those that could still change the picks", async () => {
    const f = harness(Array.from({ length: 60 }, () => card())), criteria = exact(card());
    f.rows.forEach((row, i) => { row.price = row.total = 100 + 3 * i + (i >= 30 ? 90 : 0); });
    // One costs less than every other copy, the rest cost more than a near mint one could be worth beside the graded ones.
    const cheap = f.rows[0]!, dear = f.rows.slice(30);
    undelivered(f, 5, [cheap, ...dear]);
    const asked = regraded(f, f.rows.map(() => ["lightly-played", 6]), criteria), review = f.services.review;
    f.services.review = async (...args) => { await delay(1); return review(...args); };
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
    const deep = new Set(f.calls.filter(call => call.stage === "deep").map(call => call.id));
    assert.equal(outcome.status, "complete");
    assert.ok(asked.includes(cheap.id), "the cheapest copy is still graded");
    assert.deepEqual(dear.filter(row => deep.has(row.id)).length, 0, "the dearer ones get no full check");
});

test("delivery lookups stop once the copies already looked up settle the rest", async () => {
    // Suicune 14/64, December 24: all 14 lookups were spent before any of those copies was graded.
    const f = harness(Array.from({ length: 30 }, () => card())), criteria = exact(card());
    f.rows.forEach((row, i) => { row.price = row.total = 100 + 20 * i; });
    const lookups = undelivered(f);
    const asked = regraded(f, f.rows.map(() => ["lightly-played", 6]), criteria), review = f.services.review;
    // One that looked clean would still be looked up: it could be the best clean copy.
    f.services.review = async (...args) => { const value = await review(...args); return args[2] === "deep" ? { ...value, conditionAssessment: { ...value.conditionAssessment!, condition: "moderately-played" } } : value; };
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
    assert.deepEqual([...lookups].sort(), f.rows.slice(0, 8).map(row => row.id).sort(), "the cheapest, until a near mint one couldn't reach the fifth place");
    assert.ok(f.rows.slice(0, 5).every(row => asked.includes(row.id)));
    assert.equal(outcome.evaluation!.recommendations.length > 0, true);
});

test("one refused strong grade doesn't end the others", async () => {
    // Each refusal is for the money one copy needs. The next one may have fewer photos.
    const f = harness(Array.from({ length: 6 }, () => card())), criteria = exact(card());
    f.rows.forEach((row, i) => { row.price = row.total = 20 + i; });
    const asked = regraded(f, f.rows.map(() => ["lightly-played", 6]), criteria), grade = f.services.regrade!, refused = [f.rows[0]!.id, f.rows[2]!.id];
    f.services.regrade = async (...args) => { if (refused.includes(args[0].id)) throw new SearchRequestFailure("The photo review budget has been reached.", "limit"); return grade(...args); };
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal, { workers: 1 });
    assert.deepEqual([...asked].sort(), f.rows.filter(row => !refused.includes(row.id)).map(row => row.id).sort());
    assert.ok(refused.every(id => !outcome.evaluation!.evaluatedListingIds.includes(id)), "a copy without its strong grade is no pick");
});

test("a copy left unopened because of one that is gone at the final check gets opened after all", async () => {
    for (const gone of [false, true]) {
        const f = harness(Array.from({ length: 9 }, () => card())), criteria = exact(card());
        f.rows.forEach((row, i) => { row.price = row.total = [60, 68, 70, 72, 74, 76][i] ?? 110 + i; });
        const dear = f.rows.slice(6), wrong = f.rows[0]!, { review, refresh } = f.services;
        const asked = regraded(f, f.rows.map((_, i) => i === 5 ? null : i < 6 ? ["lightly-played", 6] : ["lightly-played", 6]), criteria);
        f.services.review = async (...args) => {
            if (args[0].id === f.rows[5]!.id && args[2] === "initial") while (asked.length < 5) await delay(1);
            return review(...args);
        };
        f.services.refresh = async (...args) => ({ ...await refresh(...args), ...(gone && args[0].id === wrong.id && { offerAvailable: false, reasons: ["The card number conflicts with this search."] }) });
        const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal, { workers: 1 });
        assert.equal(outcome.evaluation!.evaluatedListingIds.includes(wrong.id), !gone);
        assert.equal(dear.some(row => f.calls.some(call => call.stage === "initial" && call.id === row.id)), gone);
        assert.equal(dear.some(row => outcome.evaluation!.evaluatedListingIds.includes(row.id)), gone);
        assert.equal(new Set(asked).size, asked.length, "no copy is graded twice");
    }
});

test("a copy dropped at the final check no longer settles the dearer ones left alone because of it", async () => {
    // Dark Dragonite 5/82, December 24: a non-holo 22/82 read as the holo got a 7 at $84.13, so the $105 copies were never looked up. Then it was dropped.
    for (const fails of [false, true]) {
        const f = harness(Array.from({ length: 12 }, () => card())), criteria = exact(card());
        f.rows.forEach((row, i) => { row.price = row.total = [60, 68, 70, 72, 74, 84, 86, 88][i] ?? 100 + i; });
        const wrong = f.rows[0]!, lookups = undelivered(f), refresh = f.services.refresh;
        const asked = regraded(f, f.rows.map((_, i) => i === 0 ? ["near-mint", 7] : i < 8 ? ["moderately-played", 4] : ["lightly-played", 6]), criteria);
        const checked: string[] = [];
        f.services.refresh = async (...args) => {
            checked.push(args[0].id);
            if (args[0].id !== wrong.id) return refresh(...args);
            if (fails) throw new Error("This offer could not be read.");
            return { ...await refresh(...args), offerAvailable: false, reasons: ["The card number conflicts with this search."] };
        };
        const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
        const compared = outcome.evaluation!.evaluatedListingIds;
        assert.ok(asked.includes(wrong.id));
        assert.ok(!compared.includes(wrong.id));
        assert.ok(f.rows.slice(8).some(row => compared.includes(row.id)), "a lightly played copy is looked up, graded and compared after all");
        assert.equal(new Set(lookups).size, lookups.length, "no copy is looked up twice");
        assert.ok(lookups.length <= DELIVERY_LOOKUP_CAP);
        assert.equal(new Set(asked).size, asked.length, "or graded twice");
        assert.equal(new Set(checked).size, checked.length, "or checked twice");
    }
});

test("a copy the grader finds to be another card is no pick and settles nothing", async () => {
    // Jolteon 4/64, December 24: an ordinary 20/64 at $21.03 was the best deal and spared the dearer real ones a grade.
    const f = harness(Array.from({ length: 12 }, () => card())), criteria = exact(card());
    f.rows.forEach((row, i) => { row.price = row.total = i ? 60 + i : 21; });
    const asked = regraded(f, f.rows.map((_, i) => i ? ["lightly-played", 6] : ["near-mint", 9]), criteria), grade = f.services.regrade!, wrong = f.rows[0]!;
    f.services.regrade = async (...args) => {
        const review = await grade(...args);
        return args[0].id === wrong.id ? { ...review!, strongGrade: undefined, verdict: "conflicting-evidence", identityStatus: "conflicting", identityTriage: "rejected", eligibleForComparison: false } : review;
    };
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "complete");
    assert.equal(asked.filter(id => id === wrong.id).length, 1, "and is graded once");
    assert.ok(!outcome.evaluation!.evaluatedListingIds.includes(wrong.id));
    assert.ok(outcome.evaluation!.evaluatedListingIds.length >= 5);
});

test("copies whose wear nobody could see don't spare the dearer copies their look", async () => {
    // They can be picks, but five of them are no proof that a clean copy was found.
    const f = harness(Array.from({ length: 20 }, () => card())), criteria = exact(card());
    f.rows.forEach((row, i) => { row.price = row.total = 60 + i; });
    const asked = regraded(f, f.rows.map(() => ["near-mint", 8]), criteria), grade = f.services.regrade!, unsure = new Set(f.rows.slice(0, 5).map(row => row.id));
    f.services.regrade = async (...args) => {
        const review = await grade(...args);
        return unsure.has(args[0].id) ? { ...review!, conditionAssessment: { ...review!.conditionAssessment!, grade: 4, confidence: "low" }, cautiousGrade: true } : review;
    };
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
    assert.ok(f.rows.slice(0, 5).every(row => asked.includes(row.id)));
    assert.ok(outcome.evaluation!.evaluatedListingIds.some(id => !unsure.has(id)), "a well shown copy is graded too");
});

test("a copy fully checked in an earlier search still gets its delivery cost looked up", async () => {
    // Dark Alakazam 1/82, December 24: the repeated search looked up none of its 59 such copies and lost its best deal.
    const f = harness(Array.from({ length: 3 }, () => card())), lookups = undelivered(f), review = f.services.review;
    f.services.review = async (...args) => {
        const result = await review(...args);
        return args[2] === "initial" ? { ...result, identityAnalysis: "full-photo-assessment" } : result;
    };
    const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.deepEqual([...lookups].sort(), f.rows.map(row => row.id).sort());
    assert.equal(outcome.evaluation?.evaluatedListingIds.length, 3);
});

test("every copy without a delivery cost that could be a pick is checked before the few lookups are given out", async () => {
    // Brock's Ninetales 3/132, December 26: a clean copy cost more than most, so it was not among the first sixteen checked and got no lookup.
    const f = harness(Array.from({ length: 40 }, () => card())), criteria = exact(card());
    f.rows.forEach((row, i) => { row.price = row.total = 100 + i; });
    const lookups = undelivered(f), clean = f.rows[35]!.id, review = f.services.review;
    f.services.review = async (...args) => {
        const value = await review(...args), grade = args[0].id === clean ? 8 : 4;
        return args[2] === "deep" ? { ...value, conditionAssessment: { ...value.conditionAssessment!, condition: grade === 8 ? "near-mint" : "moderately-played", grade, cgcGrade: grade + 0.5 } } : value;
    };
    regraded(f, f.rows.map((_, i) => i === 35 ? ["near-mint", 8] : ["moderately-played", 4]), criteria);
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
    assert.ok(lookups.indexOf(clean) >= 0 && lookups.indexOf(clean) < 4, `lookup ${lookups.indexOf(clean)}`);
    assert.ok(lookups.length <= DELIVERY_LOOKUP_CAP);
    assert.ok(outcome.evaluation!.evaluatedListingIds.includes(clean));
});

test("a clean copy without a delivery cost gets its lookup before the money for grades goes to worn ones", async () => {
    // Scyther 10/64, December 26: 38 grades went to cheap worn copies, the money ran out, and the copy a careful shopper chose never got a lookup.
    const f = harness(Array.from({ length: 30 }, () => card())), criteria = exact(card()), clean = f.rows[29]!;
    f.rows.forEach((row, i) => { row.price = row.total = 100 + i; });
    clean.price = 140;
    const lookups = undelivered(f, 5, [clean]), review = f.services.review;
    f.services.review = async (...args) => {
        const value = await review(...args), grade = args[0].id === clean.id ? 8 : 5;
        return args[2] === "deep" ? { ...value, conditionAssessment: { ...value.conditionAssessment!, condition: grade === 8 ? "near-mint" : "moderately-played", grade, cgcGrade: grade + 0.5 } } : value;
    };
    const asked = regraded(f, f.rows.map(row => row === clean ? ["near-mint", 8] : ["moderately-played", 4]), criteria), grade = f.services.regrade!;
    let left = 6;
    f.services.regrade = async (...args) => { if (left-- <= 0) throw new SearchRequestFailure("The photo review budget has been reached.", "limit"); return grade(...args); };
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
    assert.deepEqual(lookups, [clean.id]);
    assert.equal(asked[0], clean.id, "and the first grade");
    assert.ok(outcome.evaluation!.evaluatedListingIds.includes(clean.id));
});

test("a search whose graded copies all pass the final check doesn't go back", async () => {
    // Mewtwo 10/102, December 24: all 25 graded copies counted as dropped, though none was.
    const f = harness(Array.from({ length: 12 }, () => card())), criteria = exact(card());
    regraded(f, f.rows.map(() => ["lightly-played", 6]), criteria);
    const phases: string[] = [], phase = f.events.phase;
    f.events.phase = (...args) => { phases.push(args[0]); phase(...args); };
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "complete");
    assert.equal(phases.filter(name => name === "refreshing").length, 1);
});

test("no delivery is looked up once the money for grades is spent, unless no copy got one", async () => {
    for (const paid of [3, 0]) {
        const f = harness(Array.from({ length: 20 }, () => card())), criteria = exact(card());
        f.rows.forEach((row, i) => { row.price = row.total = 100 + 20 * i; });
        const lookups = undelivered(f);
        regraded(f, f.rows.map(() => ["moderately-played", 4]), criteria);
        const grade = f.services.regrade!;
        let left = paid;
        f.services.regrade = async (...args) => { if (left-- <= 0) throw new SearchRequestFailure("The photo review budget has been reached.", "limit"); return grade(...args); };
        const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
        assert.equal(outcome.status, "limited");
        // Six refusals in a row show that the money is spent. Until then a copy still gets its lookup and its try, and a few lookups are already under way.
        if (paid) assert.ok(lookups.length <= paid + 2 * STRONG_GRADE_WORKERS, `${lookups.length} lookups`);
        else assert.deepEqual([...lookups].sort(), f.calls.filter(call => call.stage === "deep").map(call => call.id).filter((id, i, ids) => ids.indexOf(id) === i).sort(), "every checked copy");
        assert.equal(outcome.evaluation!.evaluatedListingIds.length, paid || lookups.length);
    }
});

test("a photo check refused for money doesn't stop the copies already checked from being graded", async () => {
    const f = harness(Array.from({ length: 10 }, () => card())), criteria = exact(card());
    f.rows.forEach((row, i) => { row.price = row.total = 100 + 20 * i; });
    const lookups = undelivered(f), asked = regraded(f, f.rows.map(() => ["lightly-played", 6]), criteria), review = f.services.review;
    f.services.review = async (...args) => {
        if (lookups.includes(f.rows[3]!.id) && args[0].id === f.rows[3]!.id) throw new SearchRequestFailure("The photo review budget has been reached.", "limit");
        return review(...args);
    };
    const outcome = await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "limited");
    assert.ok(f.rows.slice(0, 3).every(row => asked.includes(row.id)));
    assert.deepEqual([...outcome.evaluation!.evaluatedListingIds].sort(), [...asked].sort());
});

test("a copy that cheaper graded copies have settled spends no lookup", async () => {
    const f = harness(Array.from({ length: 21 }, () => card()));
    f.rows.forEach((row, i) => { row.price = row.total = i === 20 ? 200 : 100 + i; });
    const lookups = undelivered(f, 5, f.rows.slice(-1));
    regraded(f, f.rows.map(() => ["lightly-played", 6]), exact(card()));
    await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.deepEqual(lookups, []);
});

test("the page is told how many copies could no longer change the picks", async () => {
    // Gengar, December 25: 274 copies were left alone, and the page kept calling them "still to check".
    const f = harness(Array.from({ length: 40 }, () => card())), told: [number, number][] = [], criteria = { ...exact(card()), condition: "near-mint" as const };
    f.rows.forEach((row, i) => { row.price = row.total = i < 6 ? 10 + i : 900 + i; if (i < 6) row.title += " NM"; });
    regraded(f, f.rows.map(() => ["near-mint", 8]), criteria);
    const read = f.services.review;
    f.services.review = async (...args) => { if (args[2] === "initial") await delay(5); return read(...args); };
    const outcome = await runDealWorkflow(f.data, criteria, f.services, { ...f.events, skipped: (looks, checks) => { told.push([looks, checks]); } }, new AbortController().signal);
    assert.equal(outcome.status, "complete");
    const opened = new Set(f.calls.filter(call => call.stage === "initial").map(call => call.id)).size;
    assert.ok(told.at(-1)![0] > 0);
    assert.equal(told.at(-1)![0] + opened, 40, "every listing was opened or told of");
});

test("a failed check beside good picks doesn't call the whole search incomplete", async () => {
    const f = harness(Array.from({ length: 4 }, () => card())), read = f.services.review;
    f.services.review = async (...args) => { if (args[0].id === f.rows[3]!.id) throw new Error("The connection dropped."); return read(...args); };
    const outcome = await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    assert.equal(outcome.status, "partial");
    assert.equal(outcome.note, "1 listing had no usable photo check and was left out. These deals compare the rest.");
});

test("choosing a printing keeps its copies that have no delivery cost", async () => {
    const other = card({ catalogId: "neo4-1", name: "Shining Magikarp", number: "1/105", set: "Neo Destiny" });
    const f = harness([card(), other, card()]), lookups = undelivered(f, 5, f.rows.slice(1));
    const first = await runDealWorkflow(f.data, broad, f.services, f.events, new AbortController().signal);
    assert.equal(first.status, "needs-selection");
    assert.deepEqual(lookups, [], "no lookup before the printing is known");
    const selected = first.groups.find(group => group.card.catalogId === "neo3-66")!;
    await runDealWorkflow(f.data, broad, f.services, f.events, new AbortController().signal, { selected, seed: first.reviews });
    assert.deepEqual(lookups, [f.rows[2]!.id]);
});

test("copies of the wrong printing are looked at once and never spend a delivery lookup", async () => {
    const f = harness(Array.from({ length: 30 }, () => card())), lookups = undelivered(f);
    const read = f.services.review;
    f.services.review = async (...args) => ({ ...await read(...args), identityTriage: "rejected" });
    await runDealWorkflow(f.data, exact(card()), f.services, f.events, new AbortController().signal);
    const looks = f.calls.filter(call => call.stage === "initial").map(call => call.id);
    assert.equal(looks.length, 30);
    assert.equal(new Set(looks).size, 30);
    assert.deepEqual(lookups, []);
});

test("a raw 1st Edition search checks every title that says so first, then keeps exploratory slots", () => {
    const target = { ...broad, name: "Eevee", number: "051/64", set: "Jungle", edition: "first-edition" as const };
    const make = (i: number, label: string) => ({ ...listing(i), title: "Eevee 51/64 Jungle " + label });
    const unrestricted = Array.from({ length: 150 }, (_, i) => make(i, i % 2 ? "Unlimited" : ""));
    const other = { ...listing(999), title: "Mystery single" };
    const matching = [make(205, "1st Edition"), make(202, "First-Edition"), make(202, "1st Ed.")];
    matching[2]!.id = "v1|123000000000|0";
    const rows = [...unrestricted, ...matching, other];
    const scheduled = prioritizeRawListings(rows, target);
    assert.deepEqual(scheduled.slice(0, 7), [matching[1], matching[2], matching[0], ...unrestricted.slice(0, 3), other]);
    assert.deepEqual(prioritizeRawListings([...rows].reverse(), target), scheduled);
    assert.deepEqual(scheduled.length, rows.length);
    assert.deepEqual(new Set(scheduled), new Set(rows));
    assert.deepEqual(prioritizeRawListings(unrestricted, target), unrestricted, "no cue keeps the ordinary queue");
    assert.deepEqual(prioritizeRawListings(rows, { ...target, edition: "any" }).slice(0, 3), unrestricted.slice(0, 3));
});

test("raw edition hints ignore contradictory claims, never override price bounds and place a missing delivery cost by its item price", () => {
    const row = (i: number, label: string) => ({ ...listing(i), title: "Gastly Base Set 50/102 " + label });
    for (const edition of ["shadowless", "first-edition"] as const) {
        const criteria = { ...broad, name: "Gastly", number: "50/102", set: "Base Set", edition };
        const cue = edition === "shadowless" ? "Shadowless" : "1st Edition";
        const ambiguous = ["Not " + cue, cue + " Unlimited", "Japanese " + cue,
            edition === "shadowless" ? "1st Edition Shadowless" : "Non-1st Edition",
            edition === "shadowless" ? "1stEdition Shadowless" : "Not 1stEdition"].map((text, i) => row(i, text));
        const exact = row(10, cue);
        const unknown = { ...row(7, cue), shipping: null, total: null };
        const input = [...ambiguous, unknown, exact];
        assert.deepEqual(prioritizeRawListings(input, criteria), [unknown, exact, ...ambiguous]);
        assert.deepEqual(prioritizeRawListings(input, { ...criteria, maxPrice: 108 }), [unknown, ...ambiguous, exact]);
        assert.deepEqual(prioritizeRawListings(input, { ...criteria, maxPrice: 105 }), [...ambiguous, unknown, exact], "over the maximum before delivery");
    }
});

test("a 1st Edition title without a number goes after the numbered ones and before the rest; another card's number doesn't", () => {
    const target = { ...broad, name: "Dark Raichu", number: "83/82", set: "Team Rocket", edition: "first-edition" as const };
    const make = (i: number, title: string) => ({ ...listing(i), title });
    const silent = make(1, "Dark Raichu 83/82 Team Rocket Holo"), questioned = make(2, "Dark Raichu 83/82 1st Edition?");
    const otherCard = make(3, "Dark Raichu and Dark Dragonite 5/82 1st Edition"), otherName = make(4, "Dark Blastoise 1st Edition Team Rocket");
    const reprint = make(5, "Dark Raichu 83/82 1st Edition style Celebrations"), bare = make(6, "Dark Raichu First Edition Team Rocket NM");
    const partial = make(7, "1st Ed. Dark Raichu 083/082 Secret Rare"), exactly = make(8, "Dark Raichu 1st Edition 83/82");
    const scheduled = prioritizeRawListings([silent, questioned, otherCard, otherName, reprint, bare, partial, exactly], target);
    assert.deepEqual(scheduled.slice(0, 3), [partial, exactly, bare]);
    assert.equal(scheduled.length, 8, "nothing is removed");
});

test("an incorrect title alone cannot prevent a photographed Pichu from recovering shipping", async () => {
    const pichu = card({ name: "Pichu", set: "Neo Genesis", number: "12/111", catalogId: "neo1-12" });
    const f = harness([pichu]);
    const row = f.rows[0]!;
    row.title = "Pichu 39/108 Neo Genesis";
    row.total = row.shipping = null;
    const read = f.services.review;
    f.services.review = async (...args) => ({ ...await read(...args), availablePhotoCount: 2 });
    f.services.recover = async () => ({ price: row.price, shipping: 3, total: row.price! + 3, availability: "ACTIVE", shippingDestination: zip, checkedAt: at });
    await runDealWorkflow(f.data, exact(pichu), f.services, f.events, new AbortController().signal);
    assert.ok(f.calls.some(call => call.stage === "deep" && call.id === row.id));
});

test("edition-first discovery pays for broader coverage only when the opening photo sample needs it", { timeout: 15000 }, async t => {
    const squirtle = card({ name: "Squirtle", number: "63/102", set: "Base Set", year: 1999, finishes: ["non-holo"] });
    const target = parseCardSearch({ ...exact(squirtle), edition: "first-edition", condition: "mint-or-near-mint" });
    async function sample(named: number, staged: boolean) {
        const f = harness(Array.from({ length: 36 }, () => squirtle));
        const items = f.rows.map((row, i): SearchItem => {
            row.title = `Squirtle 63/102 Base Set${i < named ? " 1st Edition" : ""}`;
            row.price = row.total = 20;
            return { itemId: row.id, title: row.title, buyingOptions: ["FIXED_PRICE"], price: { value: "20", currency: "USD" } };
        });
        const queries: URLSearchParams[] = [], paid: string[] = [];
        const runs = createSearchRuns({
            workers: 1, admit: async () => {}, record: () => false, replay: () => "off",
            search: async (_criteria, signal, batch, options) => runCardSearch(staged ? target : { ...target, edition: "any" }, {
                now: () => new Date(at), searchId: () => f.data.searchId, destination: () => zip, quoteShipping: () => 0,
                shouldBroaden: options?.shouldBroaden,
                search: async query => {
                    queries.push(query); await delay(3);
                    const rows = query.get("q")!.includes("(1st,first) edition") ? items.slice(0, named) : items;
                    return { total: rows.length, itemSummaries: rows };
                },
            }, signal, batch),
            review: async body => {
                const { listingId, mode } = body as ListingReviewRequest;
                paid.push(`${mode}:${listingId}`); await delay(3);
                const index = f.rows.findIndex(row => row.id === listingId);
                const report = identity(f.rows[index]!, squirtle, target, mode === "deep");
                if (index >= 6) Object.assign(report, { identityTriage: "rejected", printingStatus: "conflicting", verdict: "conflicting-evidence" });
                report.listingSnapshot = f.rows[index];
                f.completed[listingId] = { result: report };
                return report;
            },
            refresh: async (body, signal) => f.services.refresh(f.rows.find(row => row.id === (body as ListingReviewRequest).listingId)!, target, signal!),
            compare: async (body, signal) => f.services.compare(target, (body as { listingIds: string[] }).listingIds, signal!)!,
        });
        const before = performance.now(), events: SearchRunEvent[] = [];
        await runs.start(f.data.searchId, { kind: "new", criteria: target });
        await runs.watch(f.data.searchId, event => events.push(event))!.done;
        const elapsed = Math.round(performance.now() - before), end = events.at(-1);
        assert.ok(end?.type === "outcome" && end.outcome.status === "complete", end?.type === "outcome" ? end.outcome.note : end?.type);
        const checked = end.outcome.evaluation!.evaluatedListingIds;
        assert.equal(new Set(paid).size, paid.length);
        assert.ok(queries.every(query => query.get("offset") === "0"), "the broader query starts from its first page");
        const scanned = events.filter(e => e.type === "batch").at(-1)!.data.searched;
        t.diagnostic(`${named} titles declare edition, ${staged ? "edition-first" : "broad"}: ${scanned} candidates, ${checked.length}/6 matching copies, ${queries.length} Browse calls, ${paid.length} simulated paid photo calls, ${elapsed} ms`);
        return { paid, checked, queries, rows: f.rows };
    }
    const baseline = await sample(5, false);
    const focused = await sample(5, true);
    assert.deepEqual([baseline.paid.length, focused.paid.length, focused.checked.length, focused.queries.length], [42, 10, 5, 1]);
    for (const named of [2, 0]) {
        const broad = await sample(named, true);
        assert.deepEqual([broad.paid.length, broad.queries.length, broad.checked.length], [42, 2, 6]);
        assert.ok(broad.checked.includes(broad.rows[5]!.id), "the photos admit a genuine copy whose title omits the edition");
    }
});

test("a graded search asks once what its slab sells for, never waits for the answer, and still ends with the outcome", async t => {
    const answers = { quick: async () => ({ label: "PSA 9", usual: 465, count: 10, days: 90, prices: [450] }), failing: async () => { throw new Error("offline"); }, late: () => delay(150, null) };
    const warn = t.mock.method(console, "warn", () => {});
    for (const [name, answer] of Object.entries(answers)) {
        const f = gradedFixture([400, 420, 410, 430]);
        let asked = 0;
        const events: SearchRunEvent[] = [], runs = createSearchRuns({
            recordings: null, admit: async () => {}, record: () => false, replay: () => "off", asks: async () => {},
            search: async (_criteria, _signal, batch) => { await batch!(f.data); return f.data; },
            graded: (_id, emit, signal) => f.services.graded!(f.data, event => { if (event.type === "reviewed") f.completed[event.listingId] = event.entry; return emit(event); }, signal),
            compare: async (body, signal) => f.services.compare(f.target, (body as { listingIds: string[] }).listingIds, signal!)!,
            sales: async (_criteria, review) => { asked++; assert.equal(review.slabLabel?.grade, "9"); return answer(); },
        });
        await runs.start(f.data.searchId, { kind: "new", criteria: f.target });
        await runs.watch(f.data.searchId, event => events.push(event))!.done;
        await delay(200);
        assert.equal(asked, 1, name);
        const sales = events.filter(event => event.type === "sales");
        assert.deepEqual(sales.map(event => event.sales?.usual ?? null), name === "quick" ? [465] : name === "failing" ? [null] : [], name);
        assert.equal(events.at(-1)?.type, "outcome", name);
    }
    assert.ok(warn.mock.calls.some(call => call.arguments[0] === "Recent sales not shown"));
});

test("a copy this search already asked eBay about is skipped alone, and the other lookups go on", async () => {
    // A resumed search remembers in its saved count which listings it asked about, but starts with an empty list of its own.
    const f = harness(Array.from({ length: 12 }, () => card())), criteria = exact(card()), lookups = undelivered(f), recover = f.services.recover!, gradeSteps = new Map<string, GradeStep>();
    let calls = 0;
    f.services.recover = async (...args) => ++calls <= 2 ? "asked-before" : recover(...args);
    regraded(f, f.rows.map(() => ["moderately-played", 4]), criteria);
    await runDealWorkflow(f.data, criteria, f.services, f.events, new AbortController().signal, { gradeSteps });
    const results = [...gradeSteps.values()].map(step => step.delivery?.result);
    assert.deepEqual([calls, lookups.length, results.filter(result => result === "quoted").length, results.filter(result => result === "asked-before").length], [12, 10, 10, 2]);
});
