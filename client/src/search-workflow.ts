import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";

export const AUTO_REVIEW_LIMIT = 4;
export function reviewCandidates(result: CardSearchResponse, criteria?: { condition?: string; grader?: string }): SearchListing[] {
    const conditionCaution = (reason: string) => criteria?.condition === "any" && criteria.grader === "raw" &&
        reason === "The seller discloses damage; inspect the condition notes and photos.";
    return [...result.verified, ...result.candidates].filter(item => item.image && item.total !== null &&
        !item.reasons.some(reason => !conditionCaution(reason) && /not been refreshed|could not be checked|below 95|special printing|disagree|damage|qualifier/i.test(reason)))
        .sort((a, b) => a.total! - b.total!).slice(0, AUTO_REVIEW_LIMIT);
}

/** Sequential requests preserve the search's spending context and stop on failure. */
export async function autoReviewListings(items: SearchListing[], review: (item: SearchListing) => Promise<ListingReview>,
    onResult: (item: SearchListing, result: ListingReview, completed: number) => void,
    onStart: (item: SearchListing, completed: number) => void, signal: AbortSignal): Promise<number> {
    let completed = 0;
    for (const item of items.slice(0, AUTO_REVIEW_LIMIT)) {
        signal.throwIfAborted(); onStart(item, completed);
        const result = await review(item);
        signal.throwIfAborted(); completed++; onResult(item, result, completed);
    }
    return completed;
}

export function rankOffers(result: CardSearchResponse, reviews: Record<string, { result?: ListingReview }>, criteria: CardSearchRequest | null) {
    const bound = (value: unknown) => value == null || value === "" ? null : Number(value);
    const minimum = bound(result.priceRange?.minPrice ?? criteria?.minPrice), maximum = bound(result.priceRange?.maxPrice ?? criteria?.maxPrice);
    const within = (total: number | null) => total !== null && (minimum === null || total >= minimum) && (maximum === null || total <= maximum);
    const rows = [...result.verified, ...result.candidates].map(original => {
        const review = reviews[original.id]?.result;
        const terms = review?.refreshedTerms;
        const destinationMatches = terms?.shippingDestination === result.shippingDestination;
        const total = terms ? destinationMatches ? terms.total : null : original.total;
        return { ...original, ...(terms && { price: terms.price, shipping: destinationMatches ? terms.shipping : null, total, checkedAt: terms.checkedAt }),
            reasons: [...original.reasons, ...(terms && !within(total) && result.priceRange ? ["The refreshed total is unknown or outside your price range."] : [])] };
    }).sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity));
    const available = rows.filter(item => {
        const review = reviews[item.id]?.result;
        return within(item.total) && review?.verdict !== "conflicting-evidence" && (!review?.refreshedTerms || review.refreshedTerms.availability === "ACTIVE");
    });
    const supported = available.filter(item => {
        const review = reviews[item.id]?.result;
        return review ? review.eligibleForComparison === true : item.match === "verified" && result.best !== null;
    });
    const best = supported[0] ?? null;
    return { rows, best, candidate: best ? null : available[0] ?? null };
}
