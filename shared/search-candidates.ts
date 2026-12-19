import type { CardSearchRequest, SearchListing } from "./card-search.ts";
import { usesGradedQueue } from "./graded-queue.ts";

/** Historical admission ceiling, retained so older saved plans remain readable.
 * Current discovery retrieves at most three 200-listing Browse pages. */
export const SEARCH_POOL_SIZE = 2000;
export const MIN_SELLER_FEEDBACK = 95;

/** Missing seller history remains unknown; known sub-floor sellers do not consume AI work. */
export function meetsSellerFeedbackFloor(listing: Pick<SearchListing, "seller">): boolean {
    const feedback = listing.seller?.feedbackPercentage;
    return feedback == null || !Number.isFinite(feedback) || feedback >= MIN_SELLER_FEEDBACK;
}

/** Admission is for detail inspection followed by identity, not proof of a match.
 * Summary photos and quotes can be missing or stale; fresh per-listing preflight
 * applies those requirements before any AI work. Preserve provider relevance. */
export function identityCandidateIds(listings: readonly SearchListing[], relevanceOrder: readonly string[], criteria?: CardSearchRequest): string[] {
    // The graded queue gets fresh seller data with shipping before sending photos.
    const quoteFirst = criteria && usesGradedQueue(criteria);
    const eligible = new Set(listings.filter(listing => /^v1\|\d{9,15}\|0$/.test(listing.id) &&
        (quoteFirst && listing.detailStatus === "summary" || meetsSellerFeedbackFloor(listing))).map(listing => listing.id));
    return [...new Set(relevanceOrder)].filter(id => eligible.has(id)).slice(0, SEARCH_POOL_SIZE);
}
