import type { CardSearchRequest, CardSearchResponse, SearchListing } from "./card-search.ts";
import type { ListingReview } from "./listing-review.ts";
import type { CatalogChoice } from "./search-plan.ts";
import { normalizeCardNumber } from "./card-number.ts";
import { sameSlabPrinting, dealCriteriaKey, dealEvidenceKey, supportedReview, hasUnresolvedIdentityConflict, type DealEvaluation, type DealRecommendation } from "./deals.ts";

// The search pipeline's pure rules, shared by the server that runs a search
// and the browser that shows it: which listings a search reviews, how reviews
// merge into listings, and which offers rank as deals.

export type WorkflowPhase = "reviewing" | "assessing" | "refreshing" | "comparing";
export type WorkflowStatus = "complete" | "partial" | "limited" | "needs-selection" | "no-eligible" | "no-listings";
export interface PrintingGroup { key: string; card: CatalogChoice; criteria: CardSearchRequest; listingIds: string[] }
export interface WorkflowOutcome {
    build?: string;
    /** Partial coverage with no safely repeatable work left. Older partial runs can still continue. */
    canContinue?: false;
    status: WorkflowStatus; note: string; criteria: CardSearchRequest; reviews: Record<string, ReviewEntry>;
    groups: PrintingGroup[]; evaluation: DealEvaluation | null;
}
/** What the searched slab has sold for lately. usual is Pokescout's own price, as on Check value; prices are the sales behind it, newest first. */
export interface RecentSales { label: string; usual: number; count: number; days: number; prices: number[] }
/** One live progress stream per search. The server runs every stage and the
 * browser only draws these events; replaying them rebuilds the same view. */
export type SearchRunEvent =
    | { type: "batch"; data: CardSearchResponse; criteria: CardSearchRequest }
    | { type: "phase"; phase: WorkflowPhase; total: number }
    | { type: "started"; listingId: string }
    | { type: "reviewed"; listingId: string; entry: ReviewEntry; completed: number }
    | { type: "resolved"; group: PrintingGroup }
    | { type: "preview"; evaluation: DealEvaluation | null }
    /** Null when there is no usual price to show. Never part of ranking. */
    | { type: "sales"; sales: RecentSales | null }
    | { type: "outcome"; outcome: WorkflowOutcome }
    | { type: "stopped" }
    | { type: "error"; message: string };
/** A place in one run's events. A follower that reconnects names it to receive only what came after. */
export interface RunPosition { run: string; after: number }
/** Hosting ends any request after about four minutes, and a search can run longer. The server ends each
 * stream before that with this line, and the browser follows the same run from the same place. */
export type StreamHandover = { type: "reconnect"; searchId: string; from: RunPosition };

export function reviewCandidates(result: CardSearchResponse): SearchListing[] {
    const rows = new Map([...result.verified, ...result.candidates].map(item => [item.id, item]));
    return [...new Set(result.identityCandidateIds ?? [])].flatMap(id => {
        const item = rows.get(id); return item ? [item] : [];
    });
}

export class ListingReviewFailure extends Error {
    constructor(public listingId: string, cause: unknown) { super(cause instanceof Error ? cause.message : "The photo check could not finish.", { cause }); }
}
/** Stop assigning on failure; settle all in-flight work before surfacing the error. */
export async function autoReviewListings(items: SearchListing[], review: (item: SearchListing) => Promise<ListingReview>,
    onResult: (item: SearchListing, result: ListingReview, completed: number) => void,
    onStart: (item: SearchListing, completed: number) => void, signal: AbortSignal,
    onFailure?: (item: SearchListing, error: unknown, completed: number) => void,
    stopAssigning?: () => boolean, concurrency = 4): Promise<number> {
    let completed = 0, cursor = 0;
    let failure: ListingReviewFailure | null = null;
    const queue = items;
    async function worker() {
        while (!signal.aborted && !failure && !stopAssigning?.() && cursor < queue.length) {
            const item = queue[cursor++]!;
            onStart(item, completed);
            try {
                const value = await review(item);
                if (signal.aborted) break;
                if (value.listingId !== item.id) throw new Error("The photo check returned a different listing.");
                onResult(item, value, ++completed);
            } catch (cause) {
                if (signal.aborted) break;
                try {
                    if (!onFailure) throw cause;
                    onFailure(item, cause, ++completed);
                } catch (fatal) { failure ??= new ListingReviewFailure(item.id, fatal); }
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
    signal.throwIfAborted();
    if (failure) throw failure;
    return completed;
}

export type ReviewEntry = { result?: ListingReview; offerChecked?: boolean; error?: string;
    /** `error` says why a wrong or unavailable copy was set aside before its label read; nothing failed. */
    screened?: boolean;
    /** The listing's own title names another card, so an ungraded search ruled it out without a photo check. */
    otherCard?: boolean;
    /** Admitted before interruption, without a matching receipt for this stage. */
    unresolvedStage?: "initial" | "deep" };

export function excludedReview(review: ListingReview | undefined): boolean {
    if (review?.analysisOutcome === "invalid-response" || review?.analysisOutcome === "no-usable-photos") return false;
    return Boolean(review && (review.preflightExcluded || review.identityTriage === "rejected" ||
        review.identityStatus === "conflicting" || review.verdict === "conflicting-evidence"));
}
/** Details arrive progressively with reviews. A late response cannot replace a
 * newer seller gallery or silently restore an older version of the listing. */
export function mergeListingSnapshot(original: SearchListing, snapshot: SearchListing | undefined, expectedFingerprint?: string): SearchListing {
    if (!snapshot || snapshot.id !== original.id || snapshot.detailStatus !== "refreshed" || !snapshot.sourceFingerprint ||
        expectedFingerprint !== undefined && snapshot.sourceFingerprint !== expectedFingerprint) return original;
    if (original.detailStatus === "refreshed" && !(Date.parse(snapshot.detailsCheckedAt ?? snapshot.checkedAt) > Date.parse(original.detailsCheckedAt ?? original.checkedAt)))
        return original;
    return { ...original, ...snapshot };
}

export { applyOfferRefresh } from "./deals.ts";
export type Recommendation = { listing: SearchListing } & Pick<DealRecommendation, "label" | "reason" | "alternative" | "headline" | "points" | "difference">;
export function plausibleIdentity(review: ListingReview): boolean {
    const identified = review.identityStatus === "confirmed" && review.verdict === "likely-match" && ["supported", "not-required"].includes(review.printingStatus ?? "") &&
        Array.isArray(review.unresolvedFields) && review.unresolvedFields.length === 0;
    return !review.preflightExcluded && review.identityTriage !== "rejected" && review.mode !== "deep" && review.analysisOutcome === "assessed" &&
        (identified || review.identityTriage === "plausible" || review.needsFullReview === true) &&
        review.verdict !== "conflicting-evidence" && review.identityStatus !== "conflicting" && review.printingStatus !== "conflicting" &&
        (review.identityTriage === "plausible" ? !review.observations.some(item => item.source === "photo" && item.relation === "conflicts")
            : !hasUnresolvedIdentityConflict(review));
}

export function rankOffers(result: CardSearchResponse, reviews: Record<string, ReviewEntry>, criteria: CardSearchRequest | null,
    requireFreshOffer = true, evaluation?: DealEvaluation | null) {
    const bound = (value: unknown) => value == null || (typeof value === "string" && !value.trim()) ? null : Number(value);
    const minimum = bound(result.priceRange?.minPrice ?? criteria?.minPrice), maximum = bound(result.priceRange?.maxPrice ?? criteria?.maxPrice);
    const within = (total: number | null) => total !== null && Number.isFinite(total) && total > 0 && (minimum === null || total >= minimum) && (maximum === null || total <= maximum);
    const rows = [...result.verified, ...result.candidates].map(original => {
        const review = reviews[original.id]?.result;
        const listing = mergeListingSnapshot(original, review?.listingId === original.id ? review.listingSnapshot : undefined, review?.sourceFingerprint), terms = review?.refreshedTerms;
        const destinationMatches = terms?.shippingDestination === result.shippingDestination;
        const sameEvidence = !listing.sourceFingerprint || listing.sourceFingerprint === review?.sourceFingerprint;
        const newerDetails = terms && listing.detailStatus === "refreshed" && Date.parse(listing.detailsCheckedAt ?? listing.checkedAt) > Date.parse(terms.checkedAt);
        return { ...listing, ...(terms && sameEvidence && !newerDetails && { price: terms.price, shipping: destinationMatches ? terms.shipping : null, total: destinationMatches ? terms.total : null, checkedAt: terms.checkedAt }) };
    });
    const current = rows.filter(item => {
        const entry = reviews[item.id], review = entry?.result, terms = review?.refreshedTerms;
        if (entry?.unresolvedStage || !review || review.listingId !== item.id ||
            item.sourceFingerprint && item.sourceFingerprint !== review.sourceFingerprint ||
            (requireFreshOffer && !entry.offerChecked) || !terms || terms.availability !== "ACTIVE" || terms.shippingDestination !== result.shippingDestination ||
            terms.price === null || terms.shipping === null || !Number.isFinite(terms.price) || !Number.isFinite(terms.shipping) || terms.price <= 0 || terms.shipping < 0 ||
            item.price !== terms.price || item.shipping !== terms.shipping || item.total !== terms.total ||
            !within(terms.total) || Math.round((terms.price + terms.shipping) * 100) !== Math.round(terms.total! * 100)) return false;
        return true;
    });
    const supported = current.filter(item => supportedReview(reviews[item.id]!.result!, criteria));
    const initial = current.filter(item => {
        const review = reviews[item.id]!.result!;
        // The raw grader needs two distinct views. A complete one-photo gallery
        // is a normal exclusion. Do not mistake a one-photo preview for the gallery.
        if (criteria?.grader === "raw" && review.availablePhotoCount === 1 &&
            review.photoCoverage?.failed === 0 && review.photoCoverage.omitted === 0) return false;
        return plausibleIdentity(review);
    });
    const eligibleIds = new Set([...supported, ...initial].map(item => item.id));
    // All eligible inspected identities advance. Price and seller adjectives
    // cannot decide which physical copies get condition evidence.
    const provisional = current.filter(item => eligibleIds.has(item.id));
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
            ? [{ listing: pick.sellerCondition ? { ...listing, condition: pick.sellerCondition } : listing, label: pick.label, reason: pick.reason,
                ...(pick.headline && { headline: pick.headline, points: pick.points, difference: pick.difference }),
                ...(pick.alternative && { alternative: pick.alternative }) }] : [];
    }) : [];
    // Never partially apply a stale decision or substitute a cheap card for a rejected winner.
    if (evaluation && recommendations.length !== evaluation.recommendations.length || new Set(recommendations.map(pick => pick.listing.id)).size !== recommendations.length) recommendations.length = 0;
    const best = recommendations[0]?.listing ?? null;
    const lead = best && reviews[best.id]?.result?.slabLabel;
    // A different edition checked on the way to the winner is neither an
    // equivalent alternative nor a failed listing.
    const visibleRows = lead ? rows.filter(item => {
        const label = reviews[item.id]?.result?.slabLabel;
        return !label || sameSlabPrinting(lead, label);
    }) : rows;
    // Every copy the finished comparison weighed, so a pick can be explained against the whole field.
    const compared = recommendations.length && valid ? supported.filter(item => evaluation.evaluatedListingIds.includes(item.id) && visibleRows.some(row => row.id === item.id)) : [];
    return { rows: visibleRows, provisional, recommendations, compared, best };
}

const normalize = (value: string | undefined) => (value ?? "").normalize("NFKC").trim().toLowerCase();

/** Advance a returned summary once its existing review/detail request has
 * fetched the seller listing. Repeated AI stages never inflate detail counts. */
export function applyListingSnapshot(data: CardSearchResponse, snapshot: SearchListing): CardSearchResponse {
    const previous = [...data.verified, ...data.candidates].find(row => row.id === snapshot.id);
    if (!previous) return data;
    const merged = mergeListingSnapshot(previous, snapshot);
    if (merged === previous) return data;
    const replace = (rows: SearchListing[]) => rows.map(row => row.id === snapshot.id ? merged : row);
    const newlyChecked = previous.detailStatus !== "refreshed" ? 1 : 0;
    return { ...data, verified: replace(data.verified), candidates: replace(data.candidates),
        detailChecks: data.detailChecks + newlyChecked, detailAttempts: (data.detailAttempts ?? data.detailChecks) + newlyChecked };
}
export function groupIdentifiedPrintings(reviews: Record<string, ReviewEntry>, criteria: CardSearchRequest): PrintingGroup[] {
    const groups = new Map<string, PrintingGroup>();
    for (const [id, entry] of Object.entries(reviews)) {
        const review = entry.result, card = review?.identifiedCard, resolved = review?.resolvedCriteria;
        if (entry.unresolvedStage || !review || review.preflightExcluded || review.identityTriage === "rejected" ||
            review.identityStatus === "conflicting" || review.verdict === "conflicting-evidence" ||
            (review.identityStatus !== "confirmed" && review.identityTriage !== "plausible") || !card || !resolved?.set || !resolved.number) continue;
        const key = JSON.stringify([normalize(card.name), normalize(card.set), normalizeCardNumber(card.number), resolved.finish ?? "any"]);
        const existing = groups.get(key);
        if (existing) existing.listingIds.push(id);
        else groups.set(key, { key, card, criteria: { ...criteria, name: card.name, set: resolved.set, number: resolved.number,
            finish: resolved.finish, ...(criteria.year ? { year: criteria.year } : {}) }, listingIds: [id] });
    }
    // A raw copy can only be compared once its finish is known, so a group whose
    // finish triage left open is a dead end when the same card has finish-specific
    // groups. Its copies join each of those instead, and the full photo assessment
    // settles which finish each one is.
    const printing = (key: string) => JSON.stringify(JSON.parse(key).slice(0, 3));
    for (const open of [...groups.values()].filter(group => group.criteria.finish === "any" || !group.criteria.finish)) {
        const specific = [...groups.values()].filter(group => group !== open && group.criteria.finish && group.criteria.finish !== "any" && printing(group.key) === printing(open.key));
        if (!specific.length) continue;
        for (const group of specific) group.listingIds.push(...open.listingIds);
        groups.delete(open.key);
    }
    return [...groups.values()].sort((a, b) => b.listingIds.length - a.listingIds.length || a.key.localeCompare(b.key));
}
