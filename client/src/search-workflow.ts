import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { ListingReview, ListingOfferRefresh } from "../../shared/listing-review.ts";
import type { SearchPlan } from "../../shared/search-plan.ts";

/** Artwork belongs to the resolved identity, never to subsequently edited fields. */
export function selectedReference(plan: SearchPlan | null, id: string | null, fields: { name: string; number: string; set: string }) {
    const normalize = (value: string | undefined) => (value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    if (!plan || !id || ["name", "number", "set"].some(key => normalize(fields[key as keyof typeof fields]) !== normalize(plan.criteria[key as "name" | "number" | "set"]))) return null;
    return plan.choices.find(card => card.catalogId === id) ?? null;
}

export const AUTO_REVIEW_LIMIT = 40;
export const REVIEW_CONCURRENCY = 4;
export function reviewCandidates(result: CardSearchResponse, criteria?: { condition?: string; grader?: string }): SearchListing[] {
    const conditionCaution = (reason: string) => criteria?.condition === "any" && criteria.grader === "raw" &&
        reason === "The seller discloses damage; inspect the condition notes and photos.";
    const rows = [...result.verified, ...result.candidates].filter(item => (item.images?.length || item.image) && item.total !== null && Number.isFinite(item.total) && item.total > 0 &&
        (!item.detailStatus || item.detailStatus === "refreshed") &&
        !item.reasons.some(reason => !conditionCaution(reason) && /not been refreshed|could not be checked|below 95|special printing|disagree|damage|qualifier/i.test(reason)));
    // Mix lower totals and better-condition claims; claims only select work, never establish condition.
    const price = [...rows].sort((a, b) => a.total! - b.total!);
    const clean = [...rows].sort((a, b) => Number(/mint|clean|pack fresh/i.test(b.title)) - Number(/mint|clean|pack fresh/i.test(a.title)) || b.total! - a.total!);
    const queue: SearchListing[] = [], seen = new Set<string>();
    for (let i = 0; i < rows.length && queue.length < AUTO_REVIEW_LIMIT; i++) {
        for (const item of [price[i], clean[i]]) if (item && !seen.has(item.id) && queue.length < AUTO_REVIEW_LIMIT) { seen.add(item.id); queue.push(item); }
    }
    return queue;
}

export class ListingReviewFailure extends Error {
    constructor(public listingId: string, cause: unknown) { super(cause instanceof Error ? cause.message : "AI review could not finish."); }
}
/** Stop assigning on failure; settle all in-flight work before surfacing the error. */
export async function autoReviewListings(items: SearchListing[], review: (item: SearchListing) => Promise<ListingReview>,
    onResult: (item: SearchListing, result: ListingReview, completed: number) => void,
    onStart: (item: SearchListing, completed: number) => void, signal: AbortSignal, _context?: unknown): Promise<number> {
    let completed = 0, cursor = 0;
    let failure: ListingReviewFailure | null = null;
    const queue = items.slice(0, AUTO_REVIEW_LIMIT);
    async function worker() {
        while (!signal.aborted && !failure && cursor < queue.length) {
            const item = queue[cursor++]!;
            onStart(item, completed);
            try {
                const value = await review(item);
                if (signal.aborted) break;
                if (value.listingId !== item.id) throw new Error("AI returned a different listing.");
                onResult(item, value, ++completed);
            } catch (cause) { failure ??= new ListingReviewFailure(item.id, cause); }
        }
    }
    await Promise.all(Array.from({ length: Math.min(REVIEW_CONCURRENCY, queue.length) }, worker));
    signal.throwIfAborted();
    if (failure) throw failure;
    return completed;
}

export type ReviewEntry = { result?: ListingReview; offerChecked?: boolean };
export function applyOfferRefresh(review: ListingReview, refresh: ListingOfferRefresh): ReviewEntry {
    const sameEvidence = review.listingId === refresh.listingId && Boolean(review.sourceFingerprint) && review.sourceFingerprint === refresh.sourceFingerprint;
    const concerns = !sameEvidence ? ["Seller details changed. Run a new AI review before comparing this offer."] : refresh.reasons;
    return { offerChecked: sameEvidence && refresh.offerAvailable, result: { ...review, refreshedTerms: refresh.refreshedTerms,
        ...(!sameEvidence && { conditionAssessment: undefined, reviewStatus: "insufficient-evidence" as const, photos: [] }),
        eligibleForComparison: review.eligibleForComparison === true && sameEvidence && refresh.offerAvailable,
        warnings: [...review.warnings, ...concerns], remainingQuestions: [...(review.remainingQuestions ?? []), ...concerns] } };
}
const conditionScore = { damaged: 0, "heavily-played": 1, "moderately-played": 2, "lightly-played": 3, "near-mint": 4, mint: 5 };
function quality(review: ListingReview, criteria: CardSearchRequest | null): number | null {
    if (criteria?.grader && criteria.grader !== "raw") return Number(criteria.grade) || null;
    const c = review.conditionAssessment;
    if (!c?.condition || c.grade !== null && (!Number.isInteger(c.grade) || c.grade < 1 || c.grade > 10) || c.confidence === "low" || !c.coverage.front || !c.coverage.back || !c.coverage.surface) return null;
    return conditionScore[c.condition] * 11 + (c.grade ?? 0);
}
/** Missing precision is not evidence of a lower grade within the same condition tier. */
function compareQuality(a: ListingReview, b: ListingReview, criteria: CardSearchRequest | null): number | null {
    if (criteria?.grader && criteria.grader !== "raw") return 0;
    const left = a.conditionAssessment!, right = b.conditionAssessment!;
    const tier = conditionScore[left.condition!] - conditionScore[right.condition!];
    if (tier) return tier;
    return left.grade === null || right.grade === null ? null : left.grade - right.grade;
}
export type Recommendation = { listing: SearchListing; label: "lowest-total" | "cleaner-copy" | "highest-grade" | "reviewed-option" };
export function rankOffers(result: CardSearchResponse, reviews: Record<string, ReviewEntry>, criteria: CardSearchRequest | null, requireFreshOffer = true) {
    const bound = (value: unknown) => value == null || value === "" ? null : Number(value);
    const minimum = bound(result.priceRange?.minPrice ?? criteria?.minPrice), maximum = bound(result.priceRange?.maxPrice ?? criteria?.maxPrice);
    const within = (total: number | null) => total !== null && Number.isFinite(total) && total > 0 && (minimum === null || total >= minimum) && (maximum === null || total <= maximum);
    const rows = [...result.verified, ...result.candidates].map(original => {
        const terms = reviews[original.id]?.result?.refreshedTerms;
        const destinationMatches = terms?.shippingDestination === result.shippingDestination;
        return { ...original, ...(terms && { price: terms.price, shipping: destinationMatches ? terms.shipping : null, total: destinationMatches ? terms.total : null, checkedAt: terms.checkedAt }) };
    }).sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity));
    const supported = rows.filter(item => {
        const entry = reviews[item.id], review = entry?.result, terms = review?.refreshedTerms;
        if (!review || review.listingId !== item.id || review.verdict !== "likely-match" || review.eligibleForComparison !== true || review.reviewStatus !== "complete" ||
            item.sourceFingerprint && item.sourceFingerprint !== review.sourceFingerprint ||
            (requireFreshOffer && !entry.offerChecked) || !terms || terms.availability !== "ACTIVE" || terms.shippingDestination !== result.shippingDestination ||
            terms.price === null || terms.shipping === null || !Number.isFinite(terms.price) || !Number.isFinite(terms.shipping) || terms.price <= 0 || terms.shipping < 0 ||
            !within(terms.total) || Math.round((terms.price + terms.shipping) * 100) !== Math.round(terms.total! * 100) || quality(review, criteria) === null) return false;
        return true;
    });
    // Price/condition frontier: a more expensive copy must offer a higher assessed quality.
    const frontier = supported.filter(item => !supported.some(other => {
        const comparison = compareQuality(reviews[other.id]!.result!, reviews[item.id]!.result!, criteria);
        return other.id !== item.id && other.total! <= item.total! && comparison !== null && comparison >= 0 && (other.total! < item.total! || comparison > 0);
    }));
    const picks = frontier.length > 3 ? [frontier[0]!, frontier[Math.floor((frontier.length - 1) / 2)]!, frontier.at(-1)!] : frontier;
    // Same-quality alternatives remain useful when only one quality tier qualifies.
    for (const item of supported) if (picks.length < 3 && !picks.some(pick => pick.id === item.id)) picks.push(item);
    const recommendations: Recommendation[] = picks.map((listing, i) => ({ listing, label: i === 0 ? "lowest-total" :
        (compareQuality(reviews[listing.id]!.result!, reviews[picks[0]!.id]!.result!, criteria) ?? 0) > 0
            ? i === 2 && reviews[listing.id]!.result!.conditionAssessment!.grade! > Math.max(...picks.slice(0, i).map(pick => reviews[pick.id]!.result!.conditionAssessment?.grade ?? 0)) ? "highest-grade" : "cleaner-copy" : "reviewed-option" }));
    return { rows, recommendations, best: recommendations[0]?.listing ?? null, candidate: null };
}
