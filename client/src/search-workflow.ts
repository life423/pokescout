import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { ListingReview, ListingOfferRefresh } from "../../shared/listing-review.ts";
import type { SearchPlan } from "../../shared/search-plan.ts";
import { dealCriteriaKey, dealEvidenceKey, supportedQuality, supportedReview, unresolvedRefreshReasons, hasUnresolvedIdentityConflict, type DealEvaluation } from "../../shared/deals.ts";

/** Reinterpret the original intent while the selected identity is unchanged.
 * The form displays a normalized name after interpretation; using that name
 * alone on a repeat would silently discard an explicitly requested year.
 * Set and number remain explicit overrides, including a chosen catalog entry.
 */
export function interpretationText(intent: { input: string; name: string } | null, currentName: string): string {
    const normalize = (value: string | undefined) => (value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    return intent && normalize(currentName) === normalize(intent.name) ? intent.input : currentName.trim();
}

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
    const concerns = !sameEvidence ? ["Seller details changed. Run a new AI review before comparing this offer."] : unresolvedRefreshReasons(review, refresh.reasons);
    return { offerChecked: sameEvidence && refresh.offerAvailable, result: { ...review, refreshedTerms: refresh.refreshedTerms,
        ...(!sameEvidence && { conditionAssessment: undefined, reviewStatus: "insufficient-evidence" as const, photos: [] }),
        eligibleForComparison: review.eligibleForComparison === true && sameEvidence && refresh.offerAvailable,
        warnings: [...new Set([...review.warnings, ...concerns])], remainingQuestions: [...new Set([...(review.remainingQuestions ?? []), ...concerns])] } };
}
export type Recommendation = { listing: SearchListing; label: "best-overall" | "good-deal"; reason: string };
export function rankOffers(result: CardSearchResponse, reviews: Record<string, ReviewEntry>, criteria: CardSearchRequest | null,
    requireFreshOffer = true, evaluation?: DealEvaluation | null) {
    const bound = (value: unknown) => value == null || value === "" ? null : Number(value);
    const minimum = bound(result.priceRange?.minPrice ?? criteria?.minPrice), maximum = bound(result.priceRange?.maxPrice ?? criteria?.maxPrice);
    const within = (total: number | null) => total !== null && Number.isFinite(total) && total > 0 && (minimum === null || total >= minimum) && (maximum === null || total <= maximum);
    const rows = [...result.verified, ...result.candidates].map(original => {
        const terms = reviews[original.id]?.result?.refreshedTerms;
        const destinationMatches = terms?.shippingDestination === result.shippingDestination;
        return { ...original, ...(terms && { price: terms.price, shipping: destinationMatches ? terms.shipping : null, total: destinationMatches ? terms.total : null, checkedAt: terms.checkedAt }) };
    }).sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity));
    const current = rows.filter(item => {
        const entry = reviews[item.id], review = entry?.result, terms = review?.refreshedTerms;
        if (!review || review.listingId !== item.id ||
            item.sourceFingerprint && item.sourceFingerprint !== review.sourceFingerprint ||
            (requireFreshOffer && !entry.offerChecked) || !terms || terms.availability !== "ACTIVE" || terms.shippingDestination !== result.shippingDestination ||
            terms.price === null || terms.shipping === null || !Number.isFinite(terms.price) || !Number.isFinite(terms.shipping) || terms.price <= 0 || terms.shipping < 0 ||
            !within(terms.total) || Math.round((terms.price + terms.shipping) * 100) !== Math.round(terms.total! * 100)) return false;
        return true;
    });
    const supported = current.filter(item => supportedReview(reviews[item.id]!.result!, criteria));
    // The frontier chooses bounded comparison work, not a winning deal. A higher
    // numerical estimate is an ordinal quality clue, never a dollar multiplier.
    const frontier = supported.filter(item => !supported.some(other => {
        const comparison = supportedQuality(reviews[other.id]!.result!, criteria)! - supportedQuality(reviews[item.id]!.result!, criteria)!;
        const otherTrust = other.seller?.feedbackPercentage, itemTrust = item.seller?.feedbackPercentage;
        const trustComparable = otherTrust === itemTrust || otherTrust !== null && otherTrust !== undefined && itemTrust !== null && itemTrust !== undefined && otherTrust >= itemTrust;
        return other.id !== item.id && other.total! <= item.total! && comparison >= 0 && trustComparable && (other.total! < item.total! || comparison > 0);
    }));
    const initial = current.filter(item => {
        const review = reviews[item.id]!.result!;
        const identified = review.identityStatus === "confirmed" && review.verdict === "likely-match" && ["supported", "not-required"].includes(review.printingStatus ?? "") &&
            Array.isArray(review.unresolvedFields) && review.unresolvedFields.length === 0;
        return review.mode === "initial" && review.analysisOutcome === "assessed" && (identified || review.needsFullReview === true) &&
            review.verdict !== "conflicting-evidence" && review.identityStatus !== "conflicting" && review.printingStatus !== "conflicting" &&
            !hasUnresolvedIdentityConflict(review);
    });
    const eligibleIds = new Set([...supported, ...initial].map(item => item.id));
    const eligible = current.filter(item => eligibleIds.has(item.id));
    const priceBands = Array.from({ length: Math.min(8, eligible.length) }, (_, index) =>
        eligible[Math.round(index * (eligible.length - 1) / Math.max(1, Math.min(8, eligible.length) - 1))]!);
    // Identity-only screening has no grade yet. Seller quality claims and price
    // bands choose inspection work; neither becomes a condition conclusion.
    const claimedQuality = [...initial].sort((a, b) => Number(/mint|clean|pack fresh/i.test(b.title)) - Number(/mint|clean|pack fresh/i.test(a.title)) ||
        (b.images?.length ?? Number(Boolean(b.image))) - (a.images?.length ?? Number(Boolean(a.image))) ||
        (b.seller?.feedbackPercentage ?? -1) - (a.seller?.feedbackPercentage ?? -1) ||
        (b.seller?.feedbackScore ?? -1) - (a.seller?.feedbackScore ?? -1) || a.id.localeCompare(b.id));
    // Reserve broad inspection coverage before allowing any claim lane to fill
    // the work budget. Otherwise cheap/high-price extremes can crowd out the middle.
    const provisional: SearchListing[] = [...priceBands];
    const byKnownQuality = (a: SearchListing, b: SearchListing) => supportedQuality(reviews[b.id]!.result!, criteria)! - supportedQuality(reviews[a.id]!.result!, criteria)! || a.total! - b.total!;
    const lanes = [[...frontier].sort(byKnownQuality), claimedQuality, [...supported].sort(byKnownQuality), initial];
    for (let i = 0; i < current.length && provisional.length < 12; i++) for (const lane of lanes) {
        const item = lane[i];
        if (item && provisional.length < 12 && !provisional.some(other => other.id === item.id)) provisional.push(item);
    }
    const valid = evaluation?.status === "complete" && evaluation.searchId === result.searchId && evaluation.criteriaKey === dealCriteriaKey(criteria) &&
        evaluation.shippingDestination === result.shippingDestination && evaluation.evidence.length === evaluation.evaluatedListingIds.length &&
        evaluation.evidence.every(snapshot => {
            const review = reviews[snapshot.listingId]?.result;
            return review && dealEvidenceKey(review) === snapshot.key && supported.some(row => row.id === snapshot.listingId) && supportedReview(review, criteria, true);
        });
    const recommendations: Recommendation[] = valid ? evaluation.recommendations.flatMap((pick, index) => {
        const listing = supported.find(row => row.id === pick.listingId), review = reviews[pick.listingId]?.result;
        return listing && review && pick.total === listing.total && pick.sourceFingerprint === review.sourceFingerprint &&
            evaluation.evaluatedListingIds.includes(pick.listingId) && pick.label === (index === 0 ? "best-overall" : "good-deal")
            ? [{ listing, label: pick.label, reason: pick.reason }] : [];
    }) : [];
    // Never partially apply a stale decision or substitute a cheap card for a rejected winner.
    if (evaluation && recommendations.length !== evaluation.recommendations.length || new Set(recommendations.map(pick => pick.listing.id)).size !== recommendations.length) recommendations.length = 0;
    return { rows, provisional, recommendations, best: recommendations[0]?.listing ?? null, candidate: null };
}
