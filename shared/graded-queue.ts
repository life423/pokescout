import type { CardSearchRequest, SearchListing } from "./card-search.ts";
import type { ListingReview } from "./listing-review.ts";
import { GRADED_PICK_LIMIT, leadingGradedOffers, type DealEvaluation } from "./deals.ts";
import { cents } from "./money.ts";

export function usesGradedQueue(criteria: CardSearchRequest) {
    return Boolean(criteria.grader && criteria.grader !== "raw" && criteria.set && criteria.number);
}

export type GradedEvent =
    | { type: "quote"; listing: SearchListing }
    | { type: "started"; id: string }
    | { type: "review"; review: ListingReview; offerChecked: boolean }
    | { type: "failed"; id: string; message: string }
    | { type: "preview"; evaluation: DealEvaluation | null }
    | { type: "comparing" };
export interface GradedOutcome {
    status: "complete" | "partial" | "limited" | "no-eligible" | "no-listings";
    note: string;
    evaluation: DealEvaluation | null;
}
export type GradedStreamEvent = GradedEvent | { type: "complete"; outcome: GradedOutcome } | { type: "error"; message: string };

export interface GradedPlan {
    kind: "quote" | "review" | "done";
    rows: SearchListing[];
    cutoff?: number;
}
const quotedTotal = (row: SearchListing) => cents(row.total!);
const priceFloor = (row: SearchListing) => row.price && row.price > 0 && Number.isFinite(row.price) ? cents(row.price) : 0;
export function quoteExpired(row: SearchListing, now: number, maxAge: number) {
    const at = Date.parse(row.detailsCheckedAt ?? row.checkedAt);
    return !Number.isFinite(at) || now - at > maxAge || at > now + 30_000;
}

/** All comparisons use cents. A summary can only bound the item price. A
 * destination quote can be lower than the shipping shown in Browse. */
export function planGradedBatch({ pending, accepted, now, maxAge, concurrency = 4 }: {
    pending: readonly SearchListing[]; accepted: ListingReview[]; now: number; maxAge: number; concurrency?: number;
}): GradedPlan {
    const matches = leadingGradedOffers(accepted);
    const last = matches[GRADED_PICK_LIMIT - 1];
    const cutoff = last ? cents(last.refreshedTerms!.total!) : undefined;
    // Keep at most two reviews in flight. Once only one place remains,
    // let the next price settle before scheduling a more expensive label.
    const slots = Math.min(concurrency, 2, Math.max(1, GRADED_PICK_LIMIT - matches.length));
    const quotes: SearchListing[] = [];
    const summaries: { row: SearchListing; floor: number }[] = [];
    for (const row of pending) {
        const expired = quoteExpired(row, now, maxAge);
        if (expired || !row.gradedQuote) summaries.push({ row, floor: expired ? 0 : priceFloor(row) });
        else if (row.gradedQuote === "available" && row.total !== null && (cutoff === undefined || quotedTotal(row) <= cutoff)) quotes.push(row);
    }
    quotes.sort((a, b) => quotedTotal(a) - quotedTotal(b) || a.id.localeCompare(b.id));
    summaries.sort((a, b) => a.floor - b.floor || a.row.id.localeCompare(b.row.id));
    const limit = Math.min(cutoff ?? Infinity, quotes.length >= slots ? quotedTotal(quotes[slots - 1]!) : Infinity);
    // A priced row can go to review as soon as no unseen item could undercut it.
    // Ties still get a turn before the queue closes.
    const ready = quotes.slice(0, concurrency).filter(row => quotedTotal(row) <= (summaries[0]?.floor ?? Infinity));
    if (ready.length) {
        // The next cheaper price can lower the cutoff again. Only batch ties
        // at that price until the remaining slots are settled.
        const rows = cutoff === undefined ? ready.slice(0, slots)
            : ready.filter(row => quotedTotal(row) === quotedTotal(ready[0]!));
        return { kind: "review", rows, cutoff };
    }
    const next = summaries.slice(0, slots).filter(item => item.floor <= limit).map(item => item.row);
    return next.length ? { kind: "quote", rows: next, cutoff } : { kind: "done", rows: [], cutoff };
}
