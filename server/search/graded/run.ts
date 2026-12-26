import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../../shared/card-search.ts";
import { applyOfferRefresh, dealCriteriaKey, dealEvidenceKey, GRADED_PICK_LIMIT, supportedReview, type DealEvaluation } from "../../../shared/deals.ts";
import { GRADED_WORKERS, PHOTO_CHECK_WORKERS, PHOTO_LOOKAHEAD, SECOND_LOOK_LIMIT, planGradedWork, gradedCutoff, priceFloor, quoteExpired,
    type GradedEvent, type GradedOutcome } from "../../../shared/graded-queue.ts";
import type { ListingOfferRefresh, ListingReview } from "../../../shared/listing-review.ts";
import { SEARCH_POOL_SIZE, meetsSellerFeedbackFloor } from "../../../shared/search-candidates.ts";
import { cents } from "../../../shared/money.ts";
import { SearchRequestFailure } from "../../../shared/search-failure.ts";
import { aiSpendingFailure, SearchCostLimitError } from "../../ai/spending.ts";
import { ebayRateLimited, EbayAuthenticationError } from "../../ebay/api.ts";
import { ebayBudgetFailure } from "../../ebay/daily-budget.ts";
import { searchCapReached } from "../../ebay/search-budget.ts";
import { badCase, caseWarning, sellerHolderIssue } from "../../ebay/holder.ts";
import { OFFER_QUOTE_MAX_AGE_MS } from "../../ebay/listings.ts";
import { configuredShippingZip, withShippingDestination } from "../../ebay/shipping-destination.ts";
import { withProviderContext } from "../../lib/provider-context.ts";
import { createSharedWork } from "../../lib/shared-work.ts";
import { StorageUnavailableError } from "../../storage/config.ts";
import { getSearchListingDetails, parseCardSearch, SearchInputError } from "../card-search.ts";
import { evaluateCurrentDeals } from "../deal-evaluation.ts";
import { refreshListingOffer, reviewListing } from "../listing-review.ts";
import { readReviewContext } from "../review-context.ts";
import { loadGradedInventory, scheduleGradedBatch } from "../search-work-plan.ts";
import { rankSlabs } from "./rank.ts";
import { lookAtCase, saveCase, withCase, type CaseReading } from "./case-check.ts";
import { checkListingPhoto, type PhotoCheck } from "./photo-check.ts";
import { lacksRequestedEdition, sellerSuggestsOtherPrinting, titleNamesOtherProduct } from "./title-rules.ts";

type Emit = (event: GradedEvent) => void;
interface Services {
    now(): number;
    /** Phase 1: the lead photo. Without it every copy goes straight to the price queue. */
    check?(row: SearchListing, criteria: Required<CardSearchRequest>, signal: AbortSignal): Promise<PhotoCheck>;
    /** `held` eBay calls must stay unspent: a pick found over five minutes ago needs one at the final price check. */
    quote(row: SearchListing, criteria: CardSearchRequest, signal: AbortSignal, held: number): Promise<SearchListing>;
    /** secondLook asks for a fresh, focused label read of a copy the first read left unsure. */
    review(row: SearchListing, criteria: CardSearchRequest, mode: "initial", signal: AbortSignal, secondLook?: ListingReview["labelUnsure"]): Promise<ListingReview>;
    refresh(row: SearchListing, criteria: CardSearchRequest, signal: AbortSignal): Promise<ListingOfferRefresh>;
    /** One look at the plastic case of a copy about to be shown. Null when the photos can't tell. */
    caseLook?(review: ListingReview, signal: AbortSignal): Promise<CaseReading | null>;
    saveCase?(id: string, reading: CaseReading): Promise<void>;
    compare(criteria: CardSearchRequest, ids: string[], signal: AbortSignal): Promise<DealEvaluation | null>;
    schedule?(ids: string[], changed: string[]): Promise<void>;
    fallback?(signal: AbortSignal): Promise<SearchListing[]>;
    retried?: string[];
}

/** One search, one queue: photo checks, delivery quotes and label reads run side
 * by side as workers free up. The client receives evidence and progress only. */
export async function runGradedSelection(data: CardSearchResponse, input: CardSearchRequest, services: Services,
    emit: Emit, signal: AbortSignal): Promise<GradedOutcome> {
    const criteria = parseCardSearch(input);
    const allowed = new Set(data.identityCandidateIds);
    // The original listing rows, by id: the start of the queue and the price each failure is judged at.
    const listings = new Map([...data.verified, ...data.candidates].map(row => [row.id, row]));
    const pending = new Map<string, SearchListing>();
    const unchecked: SearchListing[] = [];
    const doubtful = new Set<string>();
    // Checked after the likelier titles, so label reads don't wait for them. A doubtful copy is always one of these.
    const later = new Set<string>();
    function enqueue(rows: SearchListing[]) {
        for (const row of rows) {
            if ((row.gradedQuote || row.detailStatus !== "summary") && !meetsSellerFeedbackFloor(row)) continue;
            const product = titleNamesOtherProduct(row, criteria), titleCase = sellerHolderIssue([row.title]);
            if (product) {
                emit({ type: "screened", id: row.id, reason: `The title names ${product}, a different product.` });
            } else if (badCase(titleCase)) {
                emit({ type: "screened", id: row.id, reason: caseWarning(titleCase!) });
            } else if (services.check) {
                unchecked.push(row);
                if (sellerSuggestsOtherPrinting(row, criteria)) doubtful.add(row.id);
                if (doubtful.has(row.id) || lacksRequestedEdition(row, criteria)) later.add(row.id);
            } else pending.set(row.id, row);
        }
        unchecked.sort((a, b) => Number(doubtful.has(a.id)) - Number(doubtful.has(b.id)) || Number(later.has(a.id)) - Number(later.has(b.id)) || priceFloor(a) - priceFloor(b) || a.id.localeCompare(b.id));
    }
    enqueue([...listings.values()].filter(row => allowed.has(row.id)));
    /** Copies whose lead photo seemed to show another grade than the title claims. */
    const labelDoubts = new Set<string>();
    const checking = new Map<string, SearchListing>(), quoting = new Map<string, SearchListing>();
    let reviewing = 0, secondLooks = 0, misses = 0;
    const accepted = new Map<string, ListingReview>();
    const retried = new Set(services.retried), changed = new Set<string>(), failures = new Set<string>();
    let limited = false, lastPreview = "";
    // A quoted total (or, before a quote, the item price) that could still tie or beat the last pick.
    const couldPlace = (row: SearchListing) => {
        const cutoff = gradedCutoff([...accepted.values()]);
        return cutoff === undefined || (row.gradedQuote && row.total != null ? cents(row.total) : priceFloor(row)) <= cutoff;
    };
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
                const original = listings.get(id);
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
    /** A copy that could still make the picks, with one of the search's few closer looks spent on it. */
    const closerLook = (row: SearchListing) => {
        if (limited || secondLooks >= SECOND_LOOK_LIMIT || !couldPlace(row)) return false;
        secondLooks++;
        return true;
    };
    /** A look that fails says nothing about the copy, which then stays as it is. */
    const caseOf = async (review: ListingReview) => {
        if (limited) return null;
        try { return await services.caseLook?.(review, signal) ?? null; } catch (error) {
            signal.throwIfAborted();
            if (fatal(error)) throw error;
            console.warn("Slab case look failed", JSON.stringify({ searchId: data.searchId, id: review.listingId, message: String(error).slice(0, 160) }));
            return null;
        }
    };
    const inspect = async (row: SearchListing) => {
        const retries = changed.has(row.id) ? [row.id] : [];
        await services.schedule?.([row.id], retries);
        for (const id of retries) { retried.add(id); changed.delete(id); }
        signal.throwIfAborted();
        emit({ type: "started", id: row.id });
        // A check that failed or gave no usable answer says nothing about the copy, so it is asked again.
        let review = await services.review(row, criteria, "initial", signal).catch(error => {
            signal.throwIfAborted();
            if (fatal(error) || !closerLook(row)) throw error;
            return null;
        });
        signal.throwIfAborted();
        if (review && review.listingId !== row.id) throw new Error("Mismatched listing review.");
        // Unsure is never a rejection. A copy that could still make the picks gets
        // one focused second look; a copy shown to be wrong never does.
        const unsure = !review || review.analysisOutcome !== "assessed" ? "label" : supportedReview(review, criteria, true) ? (labelDoubts.has(row.id) ? "label" : undefined) : review.labelUnsure;
        if (!review || unsure && closerLook(row)) {
            const first = review;
            review = await services.review(row, criteria, "initial", signal, unsure).catch(error => {
                // The stronger look can cost more than the search has left. The first reading then stands, and the search goes on.
                if (first && aiSpendingFailure(error) instanceof SearchCostLimitError) return first;
                throw error;
            });
            signal.throwIfAborted();
            if (review.listingId !== row.id) throw new Error("Mismatched listing review.");
        }
        if (review.analysisOutcome !== "assessed") failures.add(row.id);
        if (!supportedReview(review, criteria, true)) { misses++; return publish(review, false); }
        // The case is looked at while the offer refreshes, so a marked copy is known before anyone sees it.
        const [offer, slabCase] = await Promise.all([services.refresh(row, criteria, signal), couldPlace(row) ? caseOf(review) : null]);
        signal.throwIfAborted();
        if (offer.listingId !== row.id) throw new Error("Mismatched offer.");
        if (slabCase) {
            const looked = withCase(review, slabCase);
            if (looked !== review) await services.saveCase?.(row.id, slabCase);
            signal.throwIfAborted();
            review = looked;
            // Another copy takes this place, and its read can start at once.
            if (!review.eligibleForComparison) misses++;
        }
        update(review, offer);
        // Publish immediately, even if another worker is waiting for a photo.
        preview();
    };
    const quote = async (row: SearchListing) => {
        const listing = await services.quote(row, criteria, signal, Math.min(GRADED_PICK_LIMIT, accepted.size));
        signal.throwIfAborted();
        if (listing.id !== row.id || !listing.gradedQuote || quoteExpired(listing, services.now(), OFFER_QUOTE_MAX_AGE_MS))
            throw new Error("Unusable listing quote.");
        emit({ type: "quote", listing });
        // Every copy ruled out here says why. A poor summary score needs an explicit correction in the detailed offer.
        const reason = listing.gradedQuote === "unavailable" ? listing.reasons[0] ?? "This offer can't be bought as listed."
            : !meetsSellerFeedbackFloor(listing.seller?.feedbackPercentage == null ? row : listing) ? "The seller's feedback is below 95% positive." : null;
        if (reason) emit({ type: "screened", id: row.id, reason });
        else pending.set(row.id, listing);
    };
    const fatal = (error: unknown) => {
        const guard = aiSpendingFailure(error);
        if (guard instanceof SearchCostLimitError || error instanceof SearchRequestFailure && error.scope === "limit" || searchCapReached(error)) { limited = true; return false; }
        return Boolean(guard && guard.scope !== "listing" || ebayRateLimited(error) || ebayBudgetFailure(error) ||
            error instanceof EbayAuthenticationError || error instanceof StorageUnavailableError ||
            error instanceof SearchRequestFailure && error.scope === "search");
    };
    // Worker pool. A per-listing failure stays with that listing; a search-wide one stops everything.
    const active = new Set<Promise<void>>();
    let stopped: { error: unknown } | null = null;
    const launch = (work: () => Promise<void>) => {
        const task: Promise<void> = work().catch(error => { stopped ??= { error }; }).finally(() => active.delete(task));
        active.add(task);
    };
    const listingWork = (row: SearchListing, work: () => Promise<void>) => async () => {
        try { await work(); } catch (error) {
            signal.throwIfAborted();
            if (fatal(error)) throw error;
            failures.add(row.id);
            // The page only says it couldn't be checked; the log keeps why, or a search full of these can't be explained.
            const { name, message, code } = (error instanceof Error ? error : new Error(String(error))) as Error & { code?: string };
            console.error("Graded listing check failed", JSON.stringify({ searchId: data.searchId, id: row.id, name, code, message: message.slice(0, 160) }));
            emit({ type: "failed", id: row.id, message: limited ? "Search budget reached." : "This listing could not be checked." });
        }
    };
    const checkable = () => {
        const cutoff = gradedCutoff([...accepted.values()]);
        return unchecked.findIndex(row => cutoff === undefined || priceFloor(row) <= cutoff);
    };
    const plan = (free: number) => planGradedWork({ pending: [...pending.values()], accepted: [...accepted.values()], reviewing, misses, free,
        unsettled: [...checking.values(), ...quoting.values(), ...unchecked].filter(row => !later.has(row.id)),
        now: services.now(), maxAge: OFFER_QUOTE_MAX_AGE_MS });
    // Copies lined up for a label read: passed and waiting for a quote or read, or still
    // in a photo check. Copies with no usable quote never reach a read, so they don't count.
    const lined = () => checking.size + quoting.size +
        [...pending.values()].filter(row => !row.gradedQuote || row.gradedQuote === "available").length;
    const fill = () => {
        // Cache hits can complete an entire photo batch between scheduler turns.
        // Count ready work too, before refilling a second batch. When no label or
        // quote can progress, allow another check to resolve a lower price floor.
        while (checking.size < PHOTO_CHECK_WORKERS) {
            if (lined() >= PHOTO_LOOKAHEAD) {
                if (checking.size || reviewing || quoting.size) break;
                const ready = plan(GRADED_WORKERS);
                if (ready.reviews.length || ready.quotes.length) break;
            }
            const index = checkable();
            if (index < 0) break;
            const [row] = unchecked.splice(index, 1);
            checking.set(row!.id, row!);
            launch(async () => {
                let result: PhotoCheck = { plausible: true };
                try { result = await services.check!(row!, criteria, signal); } catch (error) {
                    signal.throwIfAborted();
                    // A failed photo check proves nothing: the full label read decides.
                    if (fatal(error)) throw error;
                } finally { checking.delete(row!.id); }
                signal.throwIfAborted();
                if (result.labelDoubt) labelDoubts.add(row!.id);
                if (result.plausible) pending.set(row!.id, row!);
                else emit({ type: "screened", id: row!.id, reason: result.reason ?? "The lead photo shows a different card." });
            });
        }
        const free = GRADED_WORKERS - reviewing - quoting.size;
        if (free <= 0) return;
        const work = plan(free);
        for (const row of work.reviews) {
            pending.delete(row.id); reviewing++;
            launch(listingWork(row, () => inspect(row).finally(() => { reviewing--; })));
        }
        for (const row of work.quotes) {
            pending.delete(row.id); quoting.set(row.id, row);
            launch(listingWork(row, () => quote(row).finally(() => { quoting.delete(row.id); })));
        }
    };
    const remaining = () => checkable() >= 0 || (() => { const work = plan(GRADED_WORKERS); return work.reviews.length + work.quotes.length > 0; })();
    const drain = async () => {
        for (;;) {
            signal.throwIfAborted();
            if (stopped) break;
            if (!limited) fill();
            if (!active.size) break;
            await Promise.race(active);
        }
        await Promise.allSettled([...active]);
        signal.throwIfAborted();
        if (stopped) throw stopped.error;
        preview();
    };
    let triedFallback = false, fallbackFailed = false;
    const needsFallback = () => !triedFallback && !!services.fallback && !limited && !data.partialReason &&
        data.searched >= data.totalFound && allowed.size < SEARCH_POOL_SIZE && !remaining() && gradedCutoff([...accepted.values()]) === undefined;
    let evaluation: DealEvaluation | null = null;
    for (;;) {
        await drain();
        if (services.fallback && needsFallback()) {
            triedFallback = true;
            try {
                const rows = await services.fallback(signal);
                signal.throwIfAborted();
                if (rows.length) {
                    emit({ type: "fallback", listings: rows });
                    for (const row of rows) listings.set(row.id, row);
                    enqueue(rows);
                    continue;
                }
            } catch (error) {
                signal.throwIfAborted();
                if (error instanceof StorageUnavailableError) throw error;
                fallbackFailed = true;
            }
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
        if (limited || (!remaining() && !needsFallback())) break;
        preview();
    }
    const hasPicks = Boolean(evaluation?.recommendations.length);
    if (limited) return { status: "limited", note: "This comparison covers the listings checked within the search budget.", evaluation };
    // A copy that could not be checked only makes the result partial when it could have
    // changed the picks: priced within the final cutoff, and not a title that suggests another printing.
    const cutoff = gradedCutoff([...accepted.values()]);
    const unresolved = [...failures].some(id => {
        const row = listings.get(id);
        return !row || !doubtful.has(id) && (cutoff === undefined || priceFloor(row) <= cutoff);
    });
    if (unresolved || fallbackFailed || data.partialReason) return { status: "partial", note: "Some listings could not be checked. Results cover the completed checks.", evaluation };
    return { status: hasPicks ? "complete" : listings.size || data.searched ? "no-eligible" : "no-listings",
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
    const { data, criteria, admitted, retried, fallback } = await loadGradedInventory(searchId);
    if (data.shippingDestination !== configuredShippingZip()) throw new SearchInputError("Your delivery destination changed. Search again for current prices.");
    const previous = new Set(admitted);
    return runGradedSelection(data, criteria, {
        now: Date.now, retried, fallback,
        check: (row, criteria, signal) => checkListingPhoto(searchId, row, criteria, signal),
        schedule: (ids, changed) => scheduleGradedBatch(searchId, ids, changed),
        quote: (row, criteria, signal, heldCalls) => withProviderContext({ heldCalls }, () =>
            getSearchListingDetails({ searchId, criteria, listingId: row.id, quoteOnly: true }, signal)),
        review: async (row, criteria, mode, signal, secondLook) => {
            // Resume a settled stage under the same quote. Later quotes go
            // through the normal gallery hash and compatible receipt checks.
            if (!secondLook && previous.delete(row.id)) {
                const saved = await readReviewContext(searchId, row.id);
                if (saved && dealCriteriaKey(saved.criteria) === dealCriteriaKey(criteria) && saved.review.analysisOutcome === "assessed" &&
                    saved.review.sourceFingerprint === row.sourceFingerprint && saved.review.refreshedTerms?.checkedAt === row.detailsCheckedAt &&
                    saved.review.refreshedTerms?.shippingDestination === data.shippingDestination) return saved.review;
            }
            return reviewListing({ searchId, criteria, listingId: row.id, mode }, signal, { secondLook });
        },
        refresh: (row, criteria, signal) => refreshListingOffer({ searchId, criteria, listingId: row.id }, signal),
        caseLook: (review, signal) => lookAtCase(searchId, review, signal),
        saveCase: (id, reading) => saveCase(searchId, id, reading),
        compare: (criteria, listingIds, signal) => evaluateCurrentDeals({ searchId, criteria, listingIds }, signal),
    }, emit, signal);
}));
