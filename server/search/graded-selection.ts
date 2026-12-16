import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import { applyOfferRefresh, dealCriteriaKey, dealEvidenceKey, supportedReview, type DealEvaluation } from "../../shared/deals.ts";
import { planGradedBatch, quoteExpired, type GradedEvent, type GradedOutcome } from "../../shared/graded-queue.ts";
import type { ListingOfferRefresh, ListingReview } from "../../shared/listing-review.ts";
import { meetsSellerFeedbackFloor } from "../../shared/search-candidates.ts";
import { SearchRequestFailure } from "../../shared/search-failure.ts";
import { aiSpendingFailure, SearchCostLimitError } from "../ai/spending.ts";
import { ebayRateLimited, EbayAuthenticationError } from "../ebay/api.ts";
import { ebayBudgetFailure } from "../ebay/daily-budget.ts";
import { OFFER_QUOTE_MAX_AGE_MS } from "../ebay/listings.ts";
import { configuredShippingZip, withShippingDestination } from "../ebay/shipping-destination.ts";
import { createSharedWork } from "../lib/shared-work.ts";
import { StorageUnavailableError } from "../storage/config.ts";
import { getSearchListingDetails, parseCardSearch, SearchInputError } from "./card-search.ts";
import { evaluateCurrentDeals } from "./deal-evaluation.ts";
import { refreshListingOffer, reviewListing } from "./listing-review.ts";
import { readReviewContext } from "./review-context.ts";
import { loadGradedInventory, scheduleGradedBatch } from "./search-work-plan.ts";
import { rankSlabs } from "./slab.ts";

type Emit = (event: GradedEvent) => void;
interface Services {
    now(): number;
    quote(row: SearchListing, criteria: CardSearchRequest, signal: AbortSignal): Promise<SearchListing>;
    review(row: SearchListing, criteria: CardSearchRequest, mode: "initial", signal: AbortSignal): Promise<ListingReview>;
    refresh(row: SearchListing, criteria: CardSearchRequest, signal: AbortSignal): Promise<ListingOfferRefresh>;
    compare(criteria: CardSearchRequest, ids: string[], signal: AbortSignal): Promise<DealEvaluation | null>;
    schedule?(ids: string[], changed: string[]): Promise<void>;
    retried?: string[];
}

/** One search, one ordered queue. The client receives evidence and progress only. */
export async function runGradedSelection(data: CardSearchResponse, input: CardSearchRequest, services: Services,
    emit: Emit, signal: AbortSignal): Promise<GradedOutcome> {
    const criteria = parseCardSearch(input);
    const allowed = new Set(data.identityCandidateIds);
    const pending = new Map([...data.verified, ...data.candidates].filter(row => allowed.has(row.id) &&
        (!row.gradedQuote && row.detailStatus === "summary" || meetsSellerFeedbackFloor(row)))
        .map(row => [row.id, row]));
    const accepted = new Map<string, ListingReview>();
    const retried = new Set(services.retried), changed = new Set<string>(), failures = new Set<string>();
    let limited = false, lastPreview = "";
    const next = () => planGradedBatch({ pending: [...pending.values()], accepted: [...accepted.values()],
        now: services.now(), maxAge: OFFER_QUOTE_MAX_AGE_MS });
    const preview = () => {
        // The refresh checks availability and delivery. Preview ranking never
        // requests sales or runs a separate comparison call.
        const copies = [...accepted.values()].filter(row => {
            const age = services.now() - Date.parse(row.refreshedTerms!.checkedAt);
            return age >= -30_000 && age < OFFER_QUOTE_MAX_AGE_MS;
        });
        const recommendations = rankSlabs(copies);
        const best = recommendations.map(p => accepted.get(p.listingId)!);
        const signature = JSON.stringify(recommendations.map(p => [p.listingId, p.total, p.sourceFingerprint, p.reason]));
        if (lastPreview === signature || !lastPreview && !best.length) return;
        lastPreview = signature;
        emit({ type: "preview", evaluation: !best.length ? null : {
            searchId: data.searchId, status: "complete", criteriaKey: dealCriteriaKey(criteria), shippingDestination: data.shippingDestination,
            checkedAt: new Date(services.now()).toISOString(), basis: "current-offer-comparison", recommendations,
            evaluatedListingIds: best.map(r => r.listingId), excludedListingIds: [],
            evidence: best.map(r => ({ listingId: r.listingId, key: dealEvidenceKey(r) })), marketComparisons: [], notice: "Lowest prices checked so far.",
        } });
    };
    const publish = (review: ListingReview, offerChecked: boolean) => {
        const id = review.listingId;
        if (offerChecked && supportedReview(review, criteria, true) && review.refreshedTerms?.shippingDestination === data.shippingDestination &&
            review.refreshedTerms.availability === "ACTIVE" && review.refreshedTerms.total !== null && review.refreshedTerms.total > 0 &&
            (criteria.minPrice === null || review.refreshedTerms.total >= criteria.minPrice) &&
            (criteria.maxPrice === null || review.refreshedTerms.total <= criteria.maxPrice)) accepted.set(id, review);
        else accepted.delete(id);
        emit({ type: "review", review, offerChecked });
    };
    const update = (review: ListingReview, offer: ListingOfferRefresh) => {
        const current = applyOfferRefresh(review, offer);
        if (offer.sourceFingerprint !== review.sourceFingerprint) {
            const id = review.listingId;
            if (!retried.has(id)) {
                const original = data.candidates.find(item => item.id === id) ?? data.verified.find(item => item.id === id);
                if (original) {
                    // A new title or gallery invalidates the old reading. Also
                    // invalidate its price floor so the fresh quote cannot be skipped.
                    pending.set(id, { ...original, gradedQuote: undefined, price: null });
                    changed.add(id);
                }
            } else failures.add(id);
        }
        publish(current.result, current.offerChecked);
    };
    const inspect = async (row: SearchListing) => {
        emit({ type: "started", id: row.id });
        const review = await services.review(row, criteria, "initial", signal);
        signal.throwIfAborted();
        if (review.listingId !== row.id) throw new Error("Mismatched listing review.");
        if (review.analysisOutcome !== "assessed") failures.add(row.id);
        if (!supportedReview(review, criteria, true)) return publish(review, false);
        const offer = await services.refresh(row, criteria, signal);
        signal.throwIfAborted();
        if (offer.listingId !== row.id) throw new Error("Mismatched offer.");
        update(review, offer);
        // Publish immediately, even if another worker is waiting for a photo.
        preview();
    };
    let evaluation: DealEvaluation | null = null;
    for (;;) {
        signal.throwIfAborted();
        const batch = next();
        if (!limited && batch.kind !== "done") {
            if (batch.kind === "review") {
                const ids = batch.rows.map(row => row.id);
                const retries = ids.filter(id => changed.has(id));
                await services.schedule?.(ids, retries);
                for (const id of retries) { retried.add(id); changed.delete(id); }
            }
            // Settle the batch before moving the cutoff or releasing the job.
            const settled = await Promise.allSettled(batch.rows.map(async row => {
                signal.throwIfAborted();
                pending.delete(row.id);
                try {
                    if (batch.kind === "review") return await inspect(row);
                    const listing = await services.quote(row, criteria, signal);
                    signal.throwIfAborted();
                    if (listing.id !== row.id || !listing.gradedQuote || quoteExpired(listing, services.now(), OFFER_QUOTE_MAX_AGE_MS))
                        throw new Error("Unusable listing quote.");
                    // A poor summary score needs an explicit correction in the detailed offer.
                    if (meetsSellerFeedbackFloor(listing.seller?.feedbackPercentage == null ? row : listing)) pending.set(row.id, listing);
                    emit({ type: "quote", listing });
                } catch (error) {
                    signal.throwIfAborted();
                    const guard = aiSpendingFailure(error);
                    if (guard instanceof SearchCostLimitError || error instanceof SearchRequestFailure && error.scope === "limit") limited = true;
                    else if (guard && guard.scope !== "listing" || ebayRateLimited(error) || ebayBudgetFailure(error) ||
                        error instanceof EbayAuthenticationError || error instanceof StorageUnavailableError ||
                        error instanceof SearchRequestFailure && error.scope === "search") throw error;
                    else failures.add(row.id);
                    emit({ type: "failed", id: row.id, message: limited ? "Search budget reached." : "This listing could not be checked." });
                }
            }));
            signal.throwIfAborted();
            for (const result of settled) if (result.status === "rejected") throw result.reason;
            preview();
            continue;
        }
        if (!accepted.size) { evaluation = null; break; }
        emit({ type: "comparing" });
        evaluation = await services.compare(criteria, [...accepted.keys()], signal);
        signal.throwIfAborted();
        if (!evaluation || evaluation.searchId !== data.searchId || evaluation.criteriaKey !== dealCriteriaKey(criteria) ||
            evaluation.shippingDestination !== data.shippingDestination) throw new Error("The comparison no longer matches this search.");
        for (const offer of evaluation.gradedOffers ?? []) {
            const previous = accepted.get(offer.listingId);
            if (previous && (!offer.offerAvailable || previous.sourceFingerprint !== offer.sourceFingerprint ||
                JSON.stringify(previous.refreshedTerms) !== JSON.stringify(offer.refreshedTerms))) update(previous, offer);
        }
        const retained = new Set(evaluation.evaluatedListingIds);
        for (const [id, previous] of accepted) if (!retained.has(id)) publish(previous, false);
        if (evaluation.evidence.some(e => !accepted.has(e.listingId) || dealEvidenceKey(accepted.get(e.listingId)!) !== e.key))
            throw new Error("The final listing evidence changed.");
        if (limited || next().kind === "done") break;
        preview();
    }
    const hasPicks = Boolean(evaluation?.recommendations.length);
    if (limited) return { status: "limited", note: "This comparison covers the listings checked within the search budget.", evaluation };
    if (failures.size || data.partialReason) return { status: "partial", note: "Some listings could not be checked. Results cover the completed checks.", evaluation };
    return { status: hasPicks ? "complete" : data.searched ? "no-eligible" : "no-listings",
        note: hasPicks ? "" : "No offer had a verified printing, matching grade and shipping quote.", evaluation };
}

/** Reconnecting tabs join the same in-flight work. After the last tab leaves,
 * wait for accepted provider work to settle before another pass can start. */
export function createGradedStream(run: (id: string, emit: Emit, signal: AbortSignal) => Promise<GradedOutcome>) {
    const share = createSharedWork();
    const streams = new Map<string, { history: GradedEvent[]; listeners: Set<Emit> }>();
    return async (id: string, emit: Emit, signal: AbortSignal) => {
        signal.throwIfAborted();
        const stream = streams.get(id) ?? { history: [], listeners: new Set<Emit>() };
        streams.set(id, stream);
        const listener: Emit = event => emit(event);
        const detach = () => {
            stream.listeners.delete(listener);
            if (!stream.listeners.size && streams.get(id) === stream) streams.delete(id);
        };
        // An immediate retry can arrive before the aborted consumer's promise
        // settles. Never attach it to an abandoned stream's history.
        stream.listeners.add(listener);
        signal.addEventListener("abort", detach, { once: true });
        try {
            for (const event of stream.history) {
                signal.throwIfAborted();
                emit(event);
            }
            return await share(id, active => run(id, event => {
                stream.history.push(event);
                for (const listener of stream.listeners) listener(event);
            }, active), signal);
        } finally {
            signal.removeEventListener("abort", detach);
            detach();
        }
    };
}

export const selectGradedOffers = createGradedStream((searchId, emit, signal) => withShippingDestination(async () => {
    const { data, criteria, admitted, retried } = await loadGradedInventory(searchId);
    if (data.shippingDestination !== configuredShippingZip()) throw new SearchInputError("Your delivery destination changed. Search again for current prices.");
    const previous = new Set(admitted);
    return runGradedSelection(data, criteria, {
        now: Date.now, retried,
        schedule: (ids, changed) => scheduleGradedBatch(searchId, ids, changed),
        quote: (row, criteria, signal) => getSearchListingDetails({ searchId, criteria, listingId: row.id, quoteOnly: true }, signal),
        review: async (row, criteria, mode, signal) => {
            // Resume a settled stage under the same quote. Later quotes go
            // through the normal gallery hash and compatible receipt checks.
            if (previous.delete(row.id)) {
                const saved = await readReviewContext(searchId, row.id);
                if (saved && dealCriteriaKey(saved.criteria) === dealCriteriaKey(criteria) && saved.review.analysisOutcome === "assessed" &&
                    saved.review.sourceFingerprint === row.sourceFingerprint && saved.review.refreshedTerms?.checkedAt === row.detailsCheckedAt &&
                    saved.review.refreshedTerms?.shippingDestination === data.shippingDestination) return saved.review;
            }
            return reviewListing({ searchId, criteria, listingId: row.id, mode }, signal);
        },
        refresh: (row, criteria, signal) => refreshListingOffer({ searchId, criteria, listingId: row.id }, signal),
        compare: (criteria, listingIds, signal) => evaluateCurrentDeals({ searchId, criteria, listingIds }, signal),
    }, emit, signal);
}));
