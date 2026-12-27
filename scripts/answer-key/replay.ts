// Replays frozen assessments through the CURRENT pipeline's final comparison
// (createDealEvaluator: eligibility, quote checks, ordering and the
// final checks), with every provider stubbed from the snapshot.
// Import offline-guard.ts before this module.
import { dealCriteriaKey, type DealEvaluation } from "../../shared/deals.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import { createDealEvaluator } from "../../server/search/deal-evaluation.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { withReplayProviders } from "../../server/lib/dev-replay.ts";
import { DESTINATION_TOKEN } from "./config.ts";
import type { CardSnapshot, SnapshotRun } from "./snapshot.ts";

export interface PoolEntry { listingId: string; searchId: string; review: ListingReview; criteria: unknown; details: ListingDetails; finalDetails: ListingDetails }
export interface ReplayResult {
    evaluation: DealEvaluation | null;
    error: string | null;
    pool: PoolEntry[];
}

const UNION_SEARCH_ID = "00000000-0000-4000-8000-000000000000";
const fullAssessment = (review: ListingReview) => review.mode === "deep" && review.reviewStage === "condition" && !!review.conditionAssessment;

/** One entry per listing: its newest full assessment, with the frozen details of that same run. */
export function buildPool(snapshot: CardSnapshot, runs: readonly SnapshotRun[]): PoolEntry[] {
    // Only runs of exactly the audited criteria: the evaluator refuses a review saved under other criteria.
    const target = dealCriteriaKey(snapshot.resolvedPrinting);
    const allowed = new Set(runs.filter(run => dealCriteriaKey(run.criteria) === target).map(run => run.searchId)), pool: PoolEntry[] = [];
    // A stronger-model re-grade saved in a run's recording supersedes the first reading.
    const verified = new Map<string, ListingReview>();
    for (const run of runs) for (const review of run.recordedOutcome?.verifiedReviews ?? []) verified.set(`${run.searchId}|${review.listingId}`, review);
    for (const listing of Object.values(snapshot.listings)) {
        const latest = listing.assessments.filter(row => allowed.has(row.searchId) && dealCriteriaKey(row.criteria) === target && fullAssessment(row.review) && listing.details[row.searchId])
            .sort((a, b) => b.savedAt.localeCompare(a.savedAt))[0];
        if (!latest) continue;
        const details = listing.details[latest.searchId]!;
        const item = listing.details[`getItem:${latest.searchId}`];
        pool.push({ listingId: listing.id, searchId: latest.searchId, criteria: latest.criteria,
            review: verified.get(`${latest.searchId}|${listing.id}`) ?? latest.review, details,
            // The final live read is replaced by the frozen getItem read, or the held result when none was cached.
            finalDetails: item ?? { ...details, fromSearchSummary: false } });
    }
    return pool.sort((a, b) => a.listingId.localeCompare(b.listingId));
}

export async function replay(snapshot: CardSnapshot, runs: readonly SnapshotRun[], searchId = runs.length === 1 ? runs[0]!.searchId : UNION_SEARCH_ID): Promise<ReplayResult> {
    const pool = buildPool(snapshot, runs);
    if (!pool.length) return { evaluation: null, error: null, pool };
    const byId = new Map(pool.map(entry => [entry.listingId, entry]));
    const criteria = parseCardSearch(snapshot.resolvedPrinting);
    const clock = Math.max(...pool.map(entry => Date.parse(entry.details.retrievedAt ?? entry.review.checkedAt ?? "") || 0)) + 60_000;
    const missing = (id: string) => Object.assign(new Error(`No frozen details for ${id}.`), { name: "FrozenDetailsMissing" });
    const evaluate = createDealEvaluator({
        ready: async () => {},
        context: async (_searchId, listingId) => { const entry = byId.get(listingId); return entry ? { criteria: entry.criteria as any, review: entry.review } : null; },
        summary: listingId => byId.get(listingId)?.details ?? null,
        details: async listingId => { throw missing(listingId); },
        finalist: async listingId => { const entry = byId.get(listingId); if (!entry) throw missing(listingId); return entry.finalDetails; },
        // Local runs had no stronger verifier (both models were the same); recorded re-grades are applied in buildPool.
        verifyEnabled: false,
        verify: async () => { throw new Error("Offline replay never re-grades."); },
        market: async () => [],
        prices: async () => null,
        marketDeadline: milliseconds => AbortSignal.timeout(milliseconds),
        destination: () => DESTINATION_TOKEN,
        now: () => new Date(clock),
    });
    try {
        const evaluation = await withReplayProviders(() => evaluate({ searchId, criteria, listingIds: pool.map(entry => entry.listingId) }));
        return { evaluation, error: null, pool };
    } catch (error) {
        return { evaluation: null, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error), pool };
    }
}
