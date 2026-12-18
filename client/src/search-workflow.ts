import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { ConditionAssessment, ListingReview } from "../../shared/listing-review.ts";
import type { InspectedArea } from "./search-progress-view.ts";
import type { SearchPlan } from "../../shared/search-plan.ts";
import { sameSlabPrinting, dealCriteriaKey, dealEvidenceKey, supportedReview, hasUnresolvedIdentityConflict, type DealEvaluation, type DealRecommendation } from "../../shared/deals.ts";

export function sellerFeedbackNote(seller: SearchListing["seller"]) {
    if (seller?.feedbackPercentage == null || seller.feedbackScore == null) return "Seller feedback unavailable";
    if (seller.feedbackPercentage < 98) return "Check recent negative feedback";
    return seller.feedbackScore <= 25 ? "Limited feedback history" : null;
}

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

export const REVIEW_CONCURRENCY = 4;
export function reviewCandidates(result: CardSearchResponse, _criteria?: { condition?: string; grader?: string }): SearchListing[] {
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
    stopAssigning?: () => boolean): Promise<number> {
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
    await Promise.all(Array.from({ length: Math.min(REVIEW_CONCURRENCY, queue.length) }, worker));
    signal.throwIfAborted();
    if (failure) throw failure;
    return completed;
}

export type ReviewEntry = { result?: ListingReview; offerChecked?: boolean; error?: string };

/** A verified graded offer can answer questions while other labels are pending. */
export function listingChatReady(listing: SearchListing, entry: ReviewEntry | undefined, busy: boolean) {
    const report = entry?.result;
    return Boolean(report?.sourceFingerprint && report.listingId === listing.id && report.sourceFingerprint === listing.sourceFingerprint &&
        (!busy || entry?.offerChecked && report.slabLabel && report.eligibleForComparison));
}
export const SEVERITY_LABEL = { "none-visible": "Clean", minor: "Minor wear", moderate: "Moderate wear", major: "Heavy wear", unassessable: "Not visible" } as const;
const SEVERITY_ORDER = ["none-visible", "unassessable", "minor", "moderate", "major"] as const;
/** The worst AI finding for each area the inspection lens shows, in plain words. */
function lensFindings(assessment: ConditionAssessment): Partial<Record<InspectedArea, string>> {
    const worst: Partial<Record<InspectedArea, ConditionAssessment["findings"][number]["severity"]>> = {};
    for (const { area, severity } of assessment.findings) if (area !== "front" && area !== "back") {
        const current = worst[area];
        if (!current || SEVERITY_ORDER.indexOf(severity) > SEVERITY_ORDER.indexOf(current)) worst[area] = severity;
    }
    return Object.fromEntries(Object.entries(worst).map(([area, severity]) => [area, SEVERITY_LABEL[severity!]]));
}
/** Display only: the progress strip's state and its calm one-line reason for one checked listing. */
export function photoCheckNote(entry: ReviewEntry): { verdict: "pass" | "fail" | "unchecked"; note: string; findings?: Partial<Record<InspectedArea, string>> } {
    const review = entry.result;
    if (!review || review.analysisOutcome === "invalid-response" || review.analysisOutcome === "no-usable-photos") return { verdict: "unchecked", note: "Skipped" };
    if (review.conditionStatus === "not-required") {
        const label = review.slabLabel;
        return label && review.eligibleForComparison ? { verdict: "pass", note: `${label.grader} ${label.grade}` }
            : { verdict: "fail", note: review.warnings[0] ?? "Outside your search" };
    }
    if (!excludedReview(review)) {
        const assessment = review.conditionAssessment, condition = assessment?.condition;
        return { verdict: "pass", note: condition ? `AI condition: ${condition[0]!.toUpperCase()}${condition.slice(1).replace(/-/g, " ")}` : "Your card",
            ...assessment?.findings?.length && { findings: lensFindings(assessment) } };
    }
    const reprint = review.printingAssessment?.release === "celebrations" ||
        review.printingAssessment?.observations.some(item => item.feature === "anniversary-mark" && item.value === "present");
    const note = review.preflightExcluded ? "Doesn't fit your search"
        : reprint ? "Anniversary reprint"
        : review.printingStatus === "conflicting" ? "Different printing" : "Different card";
    return { verdict: "fail", note };
}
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

export { applyOfferRefresh } from "../../shared/deals.ts";
export type Recommendation = { listing: SearchListing } & Pick<DealRecommendation, "label" | "reason" | "alternative">;
export function rankOffers(result: CardSearchResponse, reviews: Record<string, ReviewEntry>, criteria: CardSearchRequest | null,
    requireFreshOffer = true, evaluation?: DealEvaluation | null) {
    const bound = (value: unknown) => value == null || value === "" ? null : Number(value);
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
        if (!review || review.listingId !== item.id ||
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
        const identified = review.identityStatus === "confirmed" && review.verdict === "likely-match" && ["supported", "not-required"].includes(review.printingStatus ?? "") &&
            Array.isArray(review.unresolvedFields) && review.unresolvedFields.length === 0;
        return !review.preflightExcluded && review.identityTriage !== "rejected" && review.mode !== "deep" && review.analysisOutcome === "assessed" &&
            (identified || review.identityTriage === "plausible" || review.needsFullReview === true) &&
            review.verdict !== "conflicting-evidence" && review.identityStatus !== "conflicting" && review.printingStatus !== "conflicting" &&
            (review.identityTriage === "plausible" ? !review.observations.some(item => item.source === "photo" && item.relation === "conflicts")
                : !hasUnresolvedIdentityConflict(review));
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
            ? [{ listing, label: pick.label, reason: pick.reason, ...(pick.alternative && { alternative: pick.alternative }) }] : [];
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
    return { rows: visibleRows, provisional, recommendations, best, candidate: null };
}
