import type { CardSearchRequest, SearchListing } from "./card-search.ts";
import type { ListingReview } from "./listing-review.ts";
import { GRADED_PICK_LIMIT, leadingGradedOffers, type DealEvaluation } from "./deals.ts";
import { cents } from "./money.ts";

export function usesGradedQueue(criteria: CardSearchRequest) {
    return Boolean(criteria.grader && criteria.grader !== "raw" && criteria.set && criteria.number);
}

export type GradedEvent =
    | { type: "fallback"; listings: SearchListing[] }
    | { type: "quote"; listing: SearchListing }
    | { type: "started"; id: string }
    /** Ruled out before a label read, by the lead photo or the delivery quote. */
    | { type: "screened"; id: string; reason: string }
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

/** Label reads and delivery quotes share four workers; photo checks use the rest of the eight AI dispatch slots. */
export const GRADED_WORKERS = 4;
export const PHOTO_CHECK_WORKERS = 8;
/** After this long no new work starts; work in flight finishes, which keeps a search near 2.5 minutes. */
export const GRADED_TIME_BUDGET_MS = 115_000;
/** While label reads or quotes are running, photo checks stop once this many copies
 * (passed and waiting, or still being checked) are lined up ahead of the reads.
 * Label reads take about 16 seconds and photo checks about 2, so without a limit
 * the checks reach copies priced far above the picks the reads go on to find. */
export const PHOTO_LOOKAHEAD = 6;
/** At most this many unsure label readings per search get a second look. */
export const SECOND_LOOK_LIMIT = 3;

export interface GradedWork {
    reviews: SearchListing[];
    quotes: SearchListing[];
    cutoff?: number;
}
const quotedTotal = (row: SearchListing) => cents(row.total!);
export const priceFloor = (row: SearchListing) => row.price && row.price > 0 && Number.isFinite(row.price) ? cents(row.price) : 0;
export function quoteExpired(row: SearchListing, now: number, maxAge: number) {
    const at = Date.parse(row.detailsCheckedAt ?? row.checkedAt);
    return !Number.isFinite(at) || now - at > maxAge || at > now + 30_000;
}

/** The price of the last pick, once every pick place is filled. */
export function gradedCutoff(accepted: ListingReview[]) {
    const last = leadingGradedOffers(accepted)[GRADED_PICK_LIMIT - 1];
    return last ? cents(last.refreshedTerms!.total!) : undefined;
}

/** Choose the next work for the free workers. All comparisons use cents.
 * A summary only bounds the item price; a destination quote can be lower than
 * the shipping shown in Browse. `unsettled` rows (photo check or quote still
 * running) are unknown prices at their summary floor: nothing above that floor
 * may be read before they settle, so the picks match reading every quote first.
 * Label reads never exceed the open pick places plus the wrong copies read so far (at most three), counting reads in flight. */
export function planGradedWork({ pending, accepted, unsettled = [], reviewing = 0, misses = 0, free = GRADED_WORKERS, now, maxAge }: {
    pending: readonly SearchListing[]; accepted: ListingReview[]; unsettled?: readonly SearchListing[];
    /** Label reads so far that found a wrong or unconfirmed copy. */
    misses?: number;
    reviewing?: number; free?: number; now: number; maxAge: number;
}): GradedWork {
    const matches = leadingGradedOffers(accepted);
    const cutoff = gradedCutoff(accepted);
    const quotes: SearchListing[] = [];
    const summaries: { row: SearchListing; floor: number }[] = unsettled.map(row => ({ row, floor: priceFloor(row) }));
    const unquoted: { row: SearchListing; floor: number }[] = [];
    for (const row of pending) {
        const expired = quoteExpired(row, now, maxAge);
        if (expired || !row.gradedQuote) unquoted.push({ row, floor: expired ? 0 : priceFloor(row) });
        else if (row.gradedQuote === "available" && row.total !== null && (cutoff === undefined || quotedTotal(row) <= cutoff)) quotes.push(row);
    }
    summaries.push(...unquoted);
    quotes.sort((a, b) => quotedTotal(a) - quotedTotal(b) || a.id.localeCompare(b.id));
    unquoted.sort((a, b) => a.floor - b.floor || a.row.id.localeCompare(b.row.id));
    const lowestUnknown = Math.min(Infinity, ...summaries.map(item => item.floor));
    // Label reads in flight match the open pick places, plus one more for each read
    // that turned out to be a wrong copy (up to three at once). A card whose listings
    // are mostly wrong copies keeps three reads running instead of one; a card whose
    // reads all match never reads past the places it needs.
    // Once every place is taken only ties at the cutoff still get a turn, one at a time.
    const need = Math.max(1, GRADED_PICK_LIMIT - matches.length);
    const places = (cutoff === undefined ? Math.min(GRADED_PICK_LIMIT, need + misses) : 1) - reviewing;
    const ready = quotes.filter(row => quotedTotal(row) <= lowestUnknown);
    let reviews = ready.slice(0, Math.max(0, Math.min(free, places)));
    if (cutoff !== undefined) reviews = reviews.filter(row => quotedTotal(row) === quotedTotal(reviews[0]!));
    // Quote the cheapest unknown prices that could still matter.
    const slots = free - reviews.length;
    const known = quotes.length >= need ? quotedTotal(quotes[need - 1]!) : Infinity;
    const limit = Math.min(cutoff ?? Infinity, known);
    const next = unquoted.slice(0, Math.max(0, slots)).filter(item => item.floor <= limit).map(item => item.row);
    return { reviews, quotes: next, cutoff };
}
