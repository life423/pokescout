import assert from "node:assert/strict";
import { SearchRequestFailure } from "../../shared/search-failure.ts";
import test from "node:test";
import { runDealWorkflow, applyListingSnapshot, groupIdentifiedPrintings, type WorkflowEvents, type WorkflowServices } from "../../client/src/deal-workflow.ts";
import { rankOffers, type ReviewEntry } from "../../client/src/search-workflow.ts";
import { createSearchPlanner } from "../../server/search/plan.ts";
import { createSearchInterpreter } from "../../server/search/interpret.ts";
import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { dealCriteriaKey, dealEvidenceKey, type DealEvaluation } from "../../shared/deals.ts";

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
        reviewStatus: "complete", printingStatus: "not-required", summary: "Synthetic workflow evidence", observations: [], warnings: [], remainingQuestions: [], unresolvedFields: [],
        photos: row.images!.map((url, index) => ({ url, index: index + 1 })), limitations: "Offline fixture", reviewedPhotoCount: 2, availablePhotoCount: 2,
        photoCoverage: { attempted: 2, failed: 0, omitted: 0, duplicates: 0 }, identifiedCard: identified,
        resolvedCriteria: { ...criteria, name: identified.name, set: identified.set, number: identified.number, finish: identified.finishes[0] }, eligibleForComparison: deep,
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
            return { status: "complete", searchId: data.searchId, criteriaKey: dealCriteriaKey(criteria), shippingDestination: zip, checkedAt: at, basis: "current-offer-comparison",
                recommendations: [{ listingId: first.listingId, label: "best-overall", reason: "Supported condition for its current delivered price.", sourceFingerprint: first.sourceFingerprint!, total: first.refreshedTerms!.total! }],
                evaluatedListingIds: ids, excludedListingIds: [], evidence: ids.map(listingId => ({ listingId, key: dealEvidenceKey(completed[listingId]!.result!) })), marketComparisons: [], notice: "Fixture comparison" };
        },
    };
    return { data, rows, services, events, completed, phases, calls, actualIdentityReadings: () => actualIdentityReadings };
}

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
    assert.deepEqual(f.calls.filter(call => call.stage === "deep").map(call => call.id), f.rows.map(row => row.id));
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
    assert.equal(stopped.status, "partial"); assert.match(stopped.note, /retained/);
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

test("all 200 eligible identities reach condition and comparison without stage quotas", async () => {
    const f = harness(Array.from({ length: 200 }, () => card()));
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
        return { ...value, eligibleForComparison: false, conditionAssessment: { ...value.conditionAssessment!, condition: "moderately-played" as const, grade: 4, cgcGrade: 4 },
            conditionScreening: { decision: "outside-requested-condition" as const, reason: "Visible crease", photoIndices: [1], inspectedPhotoIndices: [1, 2] } };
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
    assert.match(outcome.note, /1 listing was excluded/);
    assert.deepEqual(outcome.evaluation?.evaluatedListingIds, [f.rows[1]!.id]);
    assert.deepEqual(f.calls.filter(call => call.id === f.rows[0]!.id).map(call => call.stage), ["initial"]);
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

test("condition assessment overlaps remaining identification and later page arrival within four workers", async () => {
    const f = harness(Array.from({ length: 8 }, () => card()));
    const first = { ...f.data, candidates: f.rows.slice(0, 4), identityCandidateIds: f.rows.slice(0, 4).map(r => r.id) };
    const original = f.services.review;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    let active = 0, peak = 0, conditionStarted = false;
    f.services.review = async (...args) => {
        active++; peak = Math.max(peak, active);
        try {
            if (args[2] === "initial" && args[0].id !== f.rows[0]!.id) await waiting;
            if (args[2] === "deep") { conditionStarted = true; release(); }
            return await original(...args);
        } finally { active--; }
    };
    async function* incoming() { await waiting; assert.ok(conditionStarted); yield f.data; }
    const result = await runDealWorkflow(first, exact(card()), f.services, f.events, AbortSignal.timeout(5000), { incoming: incoming() });
    assert.equal(result.status, "complete");
    assert.ok(peak <= 4); assert.ok(conditionStarted);
    assert.equal(f.calls.filter(call => call.stage === "initial").length, 8);
    assert.equal(f.calls.filter(call => call.stage === "deep").length, 8);
    assert.equal(result.evaluation?.evaluatedListingIds.length, 8);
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
