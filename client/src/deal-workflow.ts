import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";
import type { ListingReview, ListingReviewMode, ListingOfferRefresh } from "../../shared/listing-review.ts";
import { supportedReview, type DealEvaluation } from "../../shared/deals.ts";
import { normalizeCardNumber } from "../../shared/card-number.ts";
import { SearchRequestFailure } from "../../shared/search-failure.ts";
import { applyOfferRefresh, autoReviewListings, mergeListingSnapshot, rankOffers, reviewCandidates, REVIEW_CONCURRENCY, type ReviewEntry } from "./search-workflow.ts";
import { usesGradedQueue, type GradedEvent, type GradedOutcome } from "../../shared/graded-queue.ts";

function gradedNoMatch(reviews: Record<string, ReviewEntry>) {
    const checked = Object.values(reviews).filter(entry => entry.result?.analysisOutcome === "assessed" && entry.result.photos.length);
    const conflicts = checked.filter(({ result }) => result!.observations.some(item => item.source === "photo" &&
        item.relation === "conflicts" && ["name", "number", "set", "language", "finish", "edition"].includes(item.field)));
    if (!conflicts.length) return "No offer had a verified printing, matching grade and shipping quote.";
    return `Seller photos showed a different card, language or printing in ${conflicts.length} of ${checked.length} photo reviews.`;
}

export type WorkflowPhase = "reviewing" | "assessing" | "refreshing" | "comparing";
export type WorkflowStatus = "complete" | "partial" | "limited" | "needs-selection" | "no-eligible" | "no-listings";
export interface PrintingGroup { key: string; card: CatalogChoice; criteria: CardSearchRequest; listingIds: string[] }
export interface WorkflowOutcome {
    status: WorkflowStatus; note: string; criteria: CardSearchRequest; reviews: Record<string, ReviewEntry>;
    groups: PrintingGroup[]; evaluation: DealEvaluation | null;
}
export interface WorkflowServices {
    graded?(data: CardSearchResponse, criteria: CardSearchRequest, emit: (event: GradedEvent) => void, signal: AbortSignal): Promise<GradedOutcome>;
    review(listing: SearchListing, criteria: CardSearchRequest, mode: ListingReviewMode, signal: AbortSignal): Promise<ListingReview>;
    refresh(listing: SearchListing, criteria: CardSearchRequest, signal: AbortSignal): Promise<ListingOfferRefresh>;
    compare(criteria: CardSearchRequest, ids: string[], signal: AbortSignal): Promise<DealEvaluation | null>;
}
export interface WorkflowEvents {
    phase(phase: WorkflowPhase, total: number): void;
    started(listingId: string): void;
    reviewed(listingId: string, entry: ReviewEntry, completed: number): void;
    resolved(group: PrintingGroup): void;
    received?(data: CardSearchResponse): void;
    preview?(evaluation: DealEvaluation | null): void;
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
        if (!review || review.preflightExcluded || review.identityTriage === "rejected" ||
            review.identityStatus === "conflicting" || review.verdict === "conflicting-evidence" ||
            (review.identityStatus !== "confirmed" && review.identityTriage !== "plausible") || !card || !resolved?.set || !resolved.number) continue;
        const key = JSON.stringify([normalize(card.name), normalize(card.set), normalizeCardNumber(card.number), resolved.finish ?? "any"]);
        const existing = groups.get(key);
        if (existing) existing.listingIds.push(id);
        else groups.set(key, { key, card, criteria: { ...criteria, name: card.name, set: resolved.set, number: resolved.number,
            finish: resolved.finish, ...(criteria.year ? { year: criteria.year } : {}) }, listingIds: [id] });
    }
    return [...groups.values()].sort((a, b) => b.listingIds.length - a.listingIds.length || a.key.localeCompare(b.key));
}

/** One coordinator for new searches, printing selection and failed-stage retry.
 * Accepted analysis stays on the server; cancellation never starts another stage.
 */
export async function runDealWorkflow(data: CardSearchResponse, initialCriteria: CardSearchRequest,
    services: WorkflowServices, events: WorkflowEvents, signal: AbortSignal,
    options: { selected?: PrintingGroup; seed?: Record<string, ReviewEntry>; incoming?: AsyncIterable<CardSearchResponse> } = {}): Promise<WorkflowOutcome> {
    let criteria = { ...initialCriteria }, reviews = { ...options.seed }, evaluation: DealEvaluation | null = null;
    let selectedCandidates: Set<string> | undefined;
    const graded = Boolean(criteria.grader && criteria.grader !== "raw");
    const unusableAssessments = new Set<string>();
    const failedListings = new Set<string>();
    const attemptedConditions = new Set<string>();
    let reviewLimited = false;
    const failed = (listing: SearchListing, error: unknown, completed: number) => {
        signal.throwIfAborted();
        if (error instanceof SearchRequestFailure && error.scope === "limit") {
            reviewLimited = true;
            events.reviewed(listing.id, reviews[listing.id] ?? {}, completed);
            return;
        }
        if (error instanceof SearchRequestFailure && error.scope === "search") throw error;
        if (error instanceof Error && error.cause instanceof SearchRequestFailure && error.cause.scope === "search") throw error.cause;
        failedListings.add(listing.id);
        reviews[listing.id] = { ...reviews[listing.id], offerChecked: false,
            error: error instanceof Error ? error.message : "This listing could not be assessed." };
        events.reviewed(listing.id, reviews[listing.id]!, completed);
    };
    const trackAssessmentOutcome = (report: ListingReview) => {
        if (report.analysisOutcome === "invalid-response" || report.analysisOutcome === "no-usable-photos") unusableAssessments.add(report.listingId);
        else unusableAssessments.delete(report.listingId);
        return report;
    };
    const outcome = (status: WorkflowStatus, note = "", groups: PrintingGroup[] = []): WorkflowOutcome => {
        if (status !== "needs-selection" && (reviewLimited || evaluation?.verificationLimited)) {
            const message = evaluation?.recommendations.length
                ? "These picks compare the copies reviewed within the search budget."
                : "The search reached its budget before a deal could be confirmed. Try a narrower price range or printing.";
            return { status: "limited", note: message, groups, criteria, reviews, evaluation };
        }
        if (status === "no-eligible" && (failedListings.size || unusableAssessments.size)) {
            status = "partial";
            note = "Some listing reviews could not finish. Completed evidence is retained; continue analysis to retry the unfinished work.";
        }
        return { status, note, groups, criteria, reviews, evaluation };
    };
    let all = [...data.verified, ...data.candidates];
    if (!all.length && !options.incoming) return outcome("no-listings", "No listings met this search and price range. Try another printing or adjust your filters.");
    const identify = async (queue: SearchListing[], rescope = false) => {
        await autoReviewListings(queue, async listing => {
            const saved = reviews[listing.id]?.result;
            return !rescope && saved?.analysisOutcome === "assessed" && saved.sourceFingerprint && saved.sourceFingerprint === listing.sourceFingerprint &&
                reviews[listing.id]?.offerChecked !== false
                ? saved : services.review(listing, criteria, "initial", signal);
        }, (listing, report, completed) => {
            trackAssessmentOutcome(report);
            reviews[listing.id] = { result: report };
            if (report.listingSnapshot) data = applyListingSnapshot(data, report.listingSnapshot);
            events.reviewed(listing.id, reviews[listing.id]!, completed);
        }, listing => events.started(listing.id), signal, failed, () => reviewLimited);
    };
    const assess = async (queue: SearchListing[], quiet = false) => {
        if (graded) return;
        const pending = queue.filter(listing => {
            if (failedListings.has(listing.id)) return false;
            if (attemptedConditions.has(JSON.stringify([listing.id, criteria]))) return false;
            const saved = reviews[listing.id]?.result;
            return !(saved?.mode === "deep" && saved.reviewStatus === "complete" && saved.identityAnalysis === "full-photo-assessment" &&
                typeof saved.conditionAssessment?.cgcGrade === "number");
        });
        if (!pending.length) return;
        if (!quiet) events.phase("assessing", pending.length);
        await autoReviewListings(pending, async listing => {
            attemptedConditions.add(JSON.stringify([listing.id, criteria]));
            // Phase 2 is one full-gallery assessment. The server still accepts the
            // legacy "screen" mode, but answers it with this same request.
            return trackAssessmentOutcome(await services.review(listing, criteria, "deep", signal));
        }, (listing, report, completed) => {
            reviews[listing.id] = { result: report };
            events.reviewed(listing.id, reviews[listing.id]!, completed);
        }, listing => events.started(listing.id), signal, failed, () => reviewLimited);
    };
    // Four shared slots process ready work. Discovery remains open until the
    // last page arrives; condition work can overlap triage for a known target.
    const pipeline = async () => {
        const identities: SearchListing[] = [], conditions: SearchListing[] = [], seen = new Set<string>();
        let producerDone = !options.incoming, active = 0, completed = 0, nextCondition = false, fatal: unknown, assessmentStarted = false;
        const waiters = new Set<() => void>();
        const wake = () => { for (const notify of waiters) notify(); waiters.clear(); };
        const append = (batch: CardSearchResponse) => {
            data = batch; all = [...batch.verified, ...batch.candidates];
            for (const listing of reviewCandidates(batch, criteria)) if (!seen.has(listing.id)) { seen.add(listing.id); identities.push(listing); }
            events.received?.(batch); wake();
        };
        append(data); events.phase("reviewing", identities.length);
        signal.addEventListener("abort", wake);
        const producer = (async () => {
            try { if (options.incoming) for await (const batch of options.incoming) { signal.throwIfAborted(); append(batch); } }
            catch (error) { fatal = error; }
            finally { producerDone = true; wake(); }
        })();
        const worker = async () => {
            while (!signal.aborted && !fatal && !reviewLimited) {
                const condition = conditions.length > 0 && (nextCondition || !identities.length);
                const listing = condition ? conditions.shift() : identities.shift();
                if (!listing) {
                    if (producerDone && !active) break;
                    await new Promise<void>(resolve => waiters.add(resolve)); continue;
                }
                nextCondition = !condition; active++;
                try {
                    if (condition) {
                        if ((!criteria.set || !criteria.number) && groupIdentifiedPrintings(reviews, criteria).length > 1) continue;
                        if (!assessmentStarted) { assessmentStarted = true; events.phase("assessing", seen.size); }
                        await assess([listing], true);
                    }
                    else {
                        const saved = reviews[listing.id]?.result;
                        events.started(listing.id);
                        const report = saved?.analysisOutcome === "assessed" && saved.sourceFingerprint === (listing.sourceFingerprint ?? saved.listingSnapshot?.sourceFingerprint)
                            ? saved : await services.review(listing, criteria, "initial", signal);
                        signal.throwIfAborted();
                        if (report.listingId !== listing.id) throw new Error("The photo check returned a different listing.");
                        trackAssessmentOutcome(report); reviews[listing.id] = { result: report };
                        if (report.listingSnapshot) { data = applyListingSnapshot(data, report.listingSnapshot); all = [...data.verified, ...data.candidates]; }
                        events.reviewed(listing.id, reviews[listing.id]!, ++completed);
                        if (!graded && (criteria.set && criteria.number || groupIdentifiedPrintings(reviews, criteria).length <= 1))
                            conditions.push(...rankOffers({ ...data, verified: [], candidates: [listing] }, reviews, criteria, false).provisional);
                    }
                } catch (error) { try { failed(listing, error, completed); } catch (error) { fatal = error; } }
                finally { active--; wake(); }
            }
        };
        try { await Promise.all(Array.from({ length: 4 }, worker)); await producer; signal.throwIfAborted(); if (fatal) throw fatal; }
        finally { signal.removeEventListener("abort", wake); }
    };
    const checkOffers = async (rows: SearchListing[], check: (row: SearchListing) => Promise<void>) => {
        let cursor = 0, failure: unknown;
        await Promise.all(Array.from({ length: Math.min(REVIEW_CONCURRENCY, rows.length) }, async () => {
            while (!failure && !signal.aborted && cursor < rows.length) {
                const row = rows[cursor++]!;
                try { await check(row); }
                catch (error) {
                    try { failed(row, error, cursor); } catch (fatal) { failure ??= fatal; }
                }
            }
        }));
        signal.throwIfAborted();
        if (failure) throw failure;
    };
    const refresh = async (assessed: SearchListing[]) => {
        let completed = 0;
        await checkOffers(assessed, async listing => {
            const refreshed = await services.refresh(listing, criteria, signal);
            signal.throwIfAborted();
            reviews[listing.id] = applyOfferRefresh(reviews[listing.id]!.result!, refreshed);
            events.reviewed(listing.id, reviews[listing.id]!, ++completed);
        });
    };
    const currentOffers = (rows: SearchListing[]) =>
        rankOffers({ ...data, verified: [], candidates: rows }, reviews, criteria).provisional
            .filter(listing => !failedListings.has(listing.id) && supportedReview(reviews[listing.id]!.result!, criteria, true));
    try {
        signal.throwIfAborted();
        if (usesGradedQueue(criteria) && !options.selected) {
            if (options.incoming) for await (const batch of options.incoming) {
                signal.throwIfAborted();
                data = batch;
                events.received?.(data);
            }
            if (!data.searched && !data.partialReason) return outcome("no-listings", "No eBay listings were returned for this printing and grade.");
            if (!services.graded) throw new Error("The graded search service is unavailable.");
            events.phase("reviewing", data.identityCandidateIds?.length ?? 0);
            let completed = 0;
            const final = await services.graded(data, criteria, event => {
                signal.throwIfAborted();
                switch (event.type) {
                    case "quote":
                        data = applyListingSnapshot(data, event.listing);
                        events.received?.(data);
                        break;
                    case "started": events.started(event.id); break;
                    case "review": {
                        const { review, offerChecked } = event;
                        if (review.listingSnapshot) data = applyListingSnapshot(data, review.listingSnapshot);
                        reviews[review.listingId] = { result: review, offerChecked };
                        events.reviewed(review.listingId, reviews[review.listingId]!, ++completed);
                        break;
                    }
                    case "failed":
                        reviews[event.id] = { error: event.message, offerChecked: false };
                        events.reviewed(event.id, reviews[event.id]!, ++completed);
                        break;
                    case "preview":
                        evaluation = event.evaluation;
                        events.preview?.(evaluation);
                        break;
                    case "comparing": events.phase("comparing", completed); break;
                }
            }, signal);
            signal.throwIfAborted();
            evaluation = final.evaluation;
            if (evaluation && rankOffers(data, reviews, criteria, true, evaluation).recommendations.length !== evaluation.recommendations.length) {
                evaluation = null;
                throw new Error("The comparison no longer matches the reviewed listings and current prices.");
            }
            return outcome(final.status, final.note);
        }
        if (!options.selected) {
            const queue = reviewCandidates(data, criteria);
            if (!queue.length && !options.incoming) return outcome("no-eligible", "No listings were ready for photo identification after checking seller feedback, photos and delivered prices.");
            await pipeline();
        }
        signal.throwIfAborted();
        if (options.selected || !criteria.set || !criteria.number) {
            // Triage is allowed to leave the exact printing unresolved. The
            // closer pass resolves those copies using the original request;
            // missing catalog fields must not silently exclude plausible cards.
            const unresolved = rankOffers(data, reviews, criteria, false).provisional.filter(listing => {
                const review = reviews[listing.id]?.result;
                return review?.identityTriage === "plausible" && (!review.identifiedCard || !review.resolvedCriteria?.number || !review.resolvedCriteria.set);
            });
            await assess(unresolved);
            signal.throwIfAborted();
            let groups = groupIdentifiedPrintings(reviews, criteria);
            if (!options.selected && groups.length === 1) {
                // A lone triage guess is not a user-selected printing. Complete
                // its closer reading against the original broad intent before
                // adopting the identity, so stage two can actually correct it.
                await assess(rankOffers(data, reviews, criteria, false).provisional);
                signal.throwIfAborted();
                groups = groupIdentifiedPrintings(reviews, criteria);
            }
            const selected = options.selected ? groups.find(group => group.key === options.selected!.key) : groups.length === 1 ? groups[0] : undefined;
            if (!selected) return groups.length ? outcome("needs-selection", graded ? "Choose the printing to compare matching graded copies." : "Choose the printing you want. Condition analysis will continue for that version.", groups)
                : outcome("no-eligible", "The inspected photos did not establish a matching printing. No deal was selected. Try adding the set or card number.");
            // Groups describe provisional observations, not membership in the
            // user's intended printing. Keep every plausible triage candidate
            // until its independent full assessment can resolve that question.
            const plausible = rankOffers(data, reviews, criteria, false).provisional.filter(listing =>
                reviews[listing.id]?.result?.identityAnalysis !== "full-photo-assessment");
            criteria = selected.criteria;
            selectedCandidates = new Set([...selected.listingIds, ...plausible.map(listing => listing.id)]);
            events.resolved(selected);
            // Reconcile saved independent observations against the selected version.
            // The server reuses the identity receipt; choosing a version is not a
            // reason to purchase another image reading.
            await identify(all.filter(listing => selected.listingIds.includes(listing.id) &&
                reviews[listing.id]?.result?.identityAnalysis === "full-photo-assessment"), true);
            await assess(plausible);
        }
        signal.throwIfAborted();
        const finalists = rankOffers(data, reviews, criteria, false).provisional.filter(listing => !selectedCandidates || selectedCandidates.has(listing.id));
        if (!finalists.length) return outcome("no-eligible", graded ? gradedNoMatch(reviews) : "Photo identification finished, but no matching listing could advance to condition assessment.");
        await assess(finalists);
        signal.throwIfAborted();
        const assessed = finalists.filter(listing => reviews[listing.id]?.result?.eligibleForComparison);
        if (!assessed.length) return outcome("no-eligible", graded ? "No offer with a matching label and printing could be compared." : "The reviewed listings did not meet your condition and photo-evidence requirements. No deal was selected.");
        events.phase("refreshing", assessed.length);
        await refresh(assessed);
        const comparable = currentOffers(assessed);
        if (!comparable.length) return outcome("no-eligible", graded ? gradedNoMatch(reviews) : "No reviewed listing still meets your price, delivery and photo-evidence requirements. Reviewed listings remain available below.");
        events.phase("comparing", comparable.length);
        evaluation = await services.compare(criteria, comparable.map(listing => listing.id), signal);
        signal.throwIfAborted();
        for (const offer of evaluation?.gradedOffers ?? []) {
            const previous = reviews[offer.listingId]?.result;
            if (!graded || !previous || offer.offerAvailable && previous.sourceFingerprint === offer.sourceFingerprint &&
                JSON.stringify(previous.refreshedTerms) === JSON.stringify(offer.refreshedTerms)) continue;
            const entry = applyOfferRefresh(previous, offer);
            reviews[offer.listingId] = entry;
            events.reviewed(offer.listingId, entry, comparable.length);
        }
        for (const review of evaluation?.verifiedReviews ?? []) if (reviews[review.listingId]) {
            reviews[review.listingId] = { ...reviews[review.listingId], result: review };
            events.reviewed(review.listingId, reviews[review.listingId]!, comparable.length);
        }
        signal.throwIfAborted();
        if (!evaluation?.recommendations.length) return outcome("no-eligible", "Comparison finished without a supported recommendation. Reviewed listings remain available below.");
        const submittedIds = new Set(comparable.map(listing => listing.id));
        const evaluatedIds = new Set(evaluation.evaluatedListingIds);
        const evidenceIds = new Set(evaluation.evidence.map(snapshot => snapshot.listingId));
        const recommendations = rankOffers(data, reviews, criteria, true, evaluation).recommendations;
        if (evaluatedIds.size !== evaluation.evaluatedListingIds.length || evidenceIds.size !== evaluatedIds.size ||
            [...evaluatedIds].some(id => !submittedIds.has(id) || !evidenceIds.has(id)) ||
            recommendations.length !== evaluation.recommendations.length) {
            evaluation = null;
            throw new Error("The comparison no longer matches the reviewed listings and current prices.");
        }
        return outcome(data.partialReason || unusableAssessments.size || failedListings.size ? "partial" : "complete",
            failedListings.size ? `${failedListings.size} listing checks could not finish. These deals compare the completed reviews; saved work is retained.` :
            unusableAssessments.size ? `${unusableAssessments.size} listing${unusableAssessments.size === 1 ? " was" : "s were"} excluded because ${unusableAssessments.size === 1 ? "its photo assessment" : "their photo assessments"} could not be completed. These deals compare the completed reviews.`
                : data.partialReason === "ebay-rate-limited" ? "eBay limited the search before all pages loaded. These deals compare the listings received."
                : data.partialReason ? "Some listing checks could not finish. These deals compare the completed reviews." : "");
    } catch (error) {
        signal.throwIfAborted();
        if (error instanceof SearchRequestFailure && error.scope === "limit")
            return { status: "limited", note: error.message, groups: [], criteria, reviews, evaluation: null };
        return outcome("partial", `${error instanceof Error ? error.message : "Analysis could not finish."} Completed reviews are retained. Retry to continue.`);
    }
}
