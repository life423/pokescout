import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { SearchPlan } from "../../shared/search-plan.ts";

/** Artwork belongs to the resolved identity, never to subsequently edited fields. */
export function selectedReference(plan: SearchPlan | null, id: string | null, fields: { name: string; number: string; set: string }) {
    const normalize = (value: string | undefined) => (value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    if (!plan || !id || ["name", "number", "set"].some(key => normalize(fields[key as keyof typeof fields]) !== normalize(plan.criteria[key as "name" | "number" | "set"]))) return null;
    return plan.choices.find(card => card.catalogId === id) ?? null;
}

// Bound review work to the server's refreshed detail pool, rather than an
// arbitrary four-listing shortlist. Price comparison can finish earlier.
export const AUTO_REVIEW_LIMIT = 20;
export function reviewCandidates(result: CardSearchResponse, criteria?: { condition?: string; grader?: string }): SearchListing[] {
    const conditionCaution = (reason: string) => criteria?.condition === "any" && criteria.grader === "raw" &&
        reason === "The seller discloses damage; inspect the condition notes and photos.";
    return [...result.verified, ...result.candidates].filter(item => item.image && item.total !== null && Number.isFinite(item.total) && item.total > 0 &&
        !item.reasons.some(reason => !conditionCaution(reason) && /not been refreshed|could not be checked|below 95|special printing|disagree|damage|qualifier/i.test(reason)))
        .sort((a, b) => a.total! - b.total!).slice(0, AUTO_REVIEW_LIMIT);
}

type ReviewComparisonContext = Pick<CardSearchResponse, "shippingDestination" | "priceRange">;
function comparableReviewedTotal(review: ListingReview, context: ReviewComparisonContext): number | null {
    const terms = review.refreshedTerms;
    if (review.verdict !== "likely-match" || review.eligibleForComparison !== true || !terms || terms.availability !== "ACTIVE" ||
        terms.shippingDestination !== context.shippingDestination || terms.price === null || terms.shipping === null || terms.total === null ||
        ![terms.price, terms.shipping, terms.total].every(Number.isFinite) || terms.price <= 0 || terms.shipping < 0 || terms.total <= 0 ||
        Math.round((terms.price + terms.shipping) * 100) !== Math.round(terms.total * 100)) return null;
    const minimum = context.priceRange?.minPrice ?? null, maximum = context.priceRange?.maxPrice ?? null;
    if (minimum !== null && (!Number.isFinite(minimum) || terms.total < minimum) || maximum !== null && (!Number.isFinite(maximum) || terms.total > maximum)) return null;
    return terms.total;
}

/** Review cheapest quoted offers until a supported current total beats the
 * remaining quotes. Unclear/conflicting evidence keeps the search going;
 * cancellation or a provider/budget error stops it without retrying. */
export async function autoReviewListings(items: SearchListing[], review: (item: SearchListing) => Promise<ListingReview>,
    onResult: (item: SearchListing, result: ListingReview, completed: number) => void,
    onStart: (item: SearchListing, completed: number) => void, signal: AbortSignal, context?: ReviewComparisonContext): Promise<number> {
    let completed = 0;
    let bestTotal: number | null = null;
    const queue = [...items].sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity)).slice(0, AUTO_REVIEW_LIMIT);
    for (const item of queue) {
        signal.throwIfAborted();
        if (bestTotal !== null && item.total !== null && Number.isFinite(item.total) && item.total > bestTotal) break;
        onStart(item, completed);
        const result = await review(item);
        signal.throwIfAborted(); completed++; onResult(item, result, completed);
        const total = context && result.listingId === item.id ? comparableReviewedTotal(result, context) : null;
        if (total !== null) bestTotal = bestTotal === null ? total : Math.min(bestTotal, total);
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
