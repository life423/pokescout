import { unresolvedEdgeMark, listedAsDamaged, sellerDisclosesCardCrease, sellerDisclosesCardTape, sellerDisclosesCardInk, sellerDisclosesCardPeel } from "../ebay/card-damage.ts";
import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { ListingReview, ListingReviewMode, ListingOfferRefresh } from "../../shared/listing-review.ts";
import { supportedReview, type DealEvaluation } from "../../shared/deals.ts";
import { SearchRequestFailure, UnresolvedPhotoCheck } from "../../shared/search-failure.ts";
import { applyListingSnapshot, applyOfferRefresh, autoReviewListings, groupIdentifiedPrintings, plausibleIdentity, rankOffers, reviewCandidates,
    type PrintingGroup, type ReviewEntry, type WorkflowOutcome, type WorkflowPhase, type WorkflowStatus } from "../../shared/search-pipeline.ts";
import { usesGradedQueue, type GradedEvent, type GradedOutcome } from "../../shared/graded-queue.ts";
import { replaySavedAiOnly } from "../lib/dev-replay.ts";
import { plainText } from "../../shared/text.ts";
import { foreignLanguageTitle, numberInTitle, titleNumberConflict } from "./listing-title.ts";

/** A ceiling needs five cheaper, genuinely near-mint assessed copies. */
export const PRICE_CEILING_COPIES = 5, PRICE_CEILING_GRADE = 7;
export const PRICE_CEILING_BUFFER = 1.2;

/** Skip only beyond the approved 20% band after five cheaper strong copies exist. */
export function rawPriceCeilingReached(listing: SearchListing, all: readonly SearchListing[], reviews: Record<string, ReviewEntry>, criteria: CardSearchRequest): boolean {
    if (criteria.grader !== "raw" || listing.total == null || !Number.isFinite(listing.total)) return false;
    let stronger = 0, cheapest = Infinity;
    for (const other of all) {
        if (other.id === listing.id || other.total == null || !Number.isFinite(other.total) || !(other.total < listing.total)) continue;
        if (reviews[other.id]?.unresolvedStage) continue;
        const review = reviews[other.id]?.result;
        const terms = review?.refreshedTerms;
        // A grade may still be useful with incomplete coverage, but it must
        // not prevent another copy from receiving its first look.
        if (terms?.availability !== "ACTIVE" || terms.total !== other.total ||
            !review?.conditionAssessment?.coverage.surface || !review.conditionAssessment.coverage.front ||
            !review.conditionAssessment.coverage.back || review.backBorderRisk || unresolvedEdgeMark(review, other.title, other.condition)) continue;
        if (review.identityAnalysis === "full-photo-assessment" && review.conditionAssessment.confidence !== "low" &&
            (review.conditionAssessment?.grade ?? 0) >= PRICE_CEILING_GRADE &&
            ["mint", "near-mint"].includes(review.conditionAssessment?.condition ?? "") &&
            supportedReview(review, criteria, true)) { stronger++; cheapest = Math.min(cheapest, other.total); }
    }
    return stronger >= PRICE_CEILING_COPIES && Math.round(listing.total * 100) > Math.round(cheapest * PRICE_CEILING_BUFFER * 100);
}

/** Title hints affect scheduling only. Keep one in four opportunities for mislabeled copies. */
export function prioritizeRawListings(rows: SearchListing[], criteria: CardSearchRequest): SearchListing[] {
    const bound = (value: unknown) => value == null || typeof value === "string" && !value.trim() ? null : Number(value);
    const minimum = bound(criteria.minPrice), maximum = bound(criteria.maxPrice);
    // Browse excludes shipping from the item-price filter. A cheaper item can
    // still reach the floor. Recheck every quote, including stale ones, in turn.
    const lower = Math.round((minimum ?? 0) * 100);
    const upper = Math.round((maximum ?? Infinity) * 100);
    const within: SearchListing[] = [], unknown: SearchListing[] = [], outside: SearchListing[] = [];
    for (const row of rows) {
        if (row.total === null || !Number.isFinite(row.total)) {
            unknown.push(row);
            continue;
        }
        const cents = Math.round(row.total * 100);
        (cents >= lower && cents <= upper ? within : outside).push(row);
    }
    return [within, unknown, outside].flatMap(group => orderByPrinting(group, criteria));
}

function matchesPrintingTitle(row: SearchListing, criteria: CardSearchRequest, number: RegExpMatchArray): boolean {
    const title = row.title.toLowerCase();
    const exact = title.includes(criteria.name.trim().toLowerCase()) && [...title.matchAll(/\b0*(\d+)\s*\/\s*0*(\d+)\b/g)]
        .some(match => match[1] === number[1] && match[2] === number[2]);
    // The Celebrations reprint reuses the original collector number.
    const reprint = /\b(?:celebrations|25th anniversary|classic collection)\b/i;
    const conflict = (!!criteria.set && !reprint.test(criteria.set) && reprint.test(title)) || /\b(?:german|italian|french|not english|promo|rev(?:er|e)se holo)\b/.test(title)
        || criteria.edition === "unlimited" && /\b(?:1st edition|first edition|shadowless)\b/.test(title);
    return exact && !conflict;
}

// Keep delivered offers ahead of unknown shipping. For two unquoted offers the
// item price is a lower bound only. Equal costs cannot depend on arrival order.
function byTotal(a: SearchListing, b: SearchListing) {
    return (a.total ?? Infinity) - (b.total ?? Infinity) ||
        (a.total == null && b.total == null ? (a.price ?? Infinity) - (b.price ?? Infinity) : 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

// Broad discovery also brings back titles without the requested edition.
// Give explicit early-print titles a head start without treating them as proof.
function editionHint(row: SearchListing, criteria: CardSearchRequest): boolean {
    if (criteria.grader && criteria.grader !== "raw") return false;
    if (criteria.edition !== "first-edition" && criteria.edition !== "shadowless") return false;
    const title = plainText(row.title).replace(/\b(1st|first)ed(?:ition)?\b/g, "$1 edition");
    if (/\bunlimited\b|\b(?:not|no|non|without)\s+(?:a\s+)?(?:first|1st|shadowless)\b/.test(title) ||
        foreignLanguageTitle(title)) return false;
    if (criteria.edition === "first-edition") return /\b(?:first|1st) ed(?:ition)?\b/.test(title);
    // First Edition Base Set can also say "Shadowless". A standalone
    // Shadowless request is for the unstamped printing.
    return /\bshadowless\b/.test(title) && !/\b(?:first|1st)\b/.test(title);
}

function interleave(preferred: SearchListing[], rest: SearchListing[], count: number): SearchListing[] {
    if (!preferred.length) return rest;
    if (!rest.length) return preferred;
    const ordered: SearchListing[] = [];
    for (let i = 0; i * count < preferred.length || i < rest.length; i++) {
        ordered.push(...preferred.slice(i * count, (i + 1) * count));
        if (rest[i]) ordered.push(rest[i]!);
    }
    return ordered;
}

function orderByPrinting(rows: SearchListing[], criteria: CardSearchRequest): SearchListing[] {
    const number = criteria.number?.match(/^0*(\d+)\s*\/\s*0*(\d+)$/);
    const sorted = [...rows].sort(byTotal);
    if (!number) return sorted;
    const declared: SearchListing[] = [], relevant: SearchListing[] = [], other: SearchListing[] = [];
    for (const row of sorted) {
        if (!matchesPrintingTitle(row, criteria, number)) other.push(row);
        else if (editionHint(row, criteria)) declared.push(row);
        else relevant.push(row);
    }
    // Within the existing three matching slots, keep one for a missing
    // or mislabeled edition. The fourth still explores other titles.
    return interleave(interleave(declared, relevant, 2), other, 3);
}

// A small item-price difference is weak evidence before shipping is known.
// Keep the existing exact-match slots, preferring fuller photos within each
// 5% band. Anchor each band at its lowest price so near ties cannot cascade.
function prioritizeQuoteGalleries(rows: SearchListing[], eligible: (row: SearchListing) => boolean) {
    const slots = rows.flatMap((row, i) => eligible(row) ? [i] : []);
    const at = (i: number) => rows[slots[i]!]!;
    const cents = (i: number) => Math.round(at(i).price! * 100);
    for (let start = 0; start < slots.length;) {
        let end = start + 1;
        while (end < slots.length && cents(end) * 100 <= cents(start) * 105) end++;
        const band = slots.slice(start, end).map(slot => rows[slot]!);
        const detailed = (row: SearchListing) => Number(row.images!.length >= 6);
        band.sort((a, b) => detailed(b) - detailed(a));
        band.forEach((row, i) => { rows[slots[start + i]!] = row; });
        start = end;
    }
}

/** Maximum reviews one search can keep in flight. */
export const SEARCH_REVIEW_WORKERS = 96;
/** Standard processing took about 32% more total worker time than Fast
 * on the same photo requests. Allow enough overlap for comparable coverage
 * within the review window. The global queue and spending caps still apply. */
export const RAW_REVIEW_WORKERS = 22;
/** Raw review admission window. For a specific printing and condition it
 * measures time without a completed photo check. In-flight checks can finish. */
export const RAW_REVIEW_WINDOW_MS = 75_000;
export interface WorkflowServices {
    recover?(id: string, fingerprint: string, signal: AbortSignal): Promise<ListingReview["refreshedTerms"] | null>;
    graded?(data: CardSearchResponse, emit: (event: GradedEvent) => void, signal: AbortSignal): Promise<GradedOutcome>;
    review(listing: SearchListing, criteria: CardSearchRequest, mode: ListingReviewMode, signal: AbortSignal, receiptOnly?: boolean): Promise<ListingReview>;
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
/** One coordinator for new searches, printing selection and failed-stage retry.
 * Accepted analysis stays on the server; cancellation never starts another stage.
 */
export async function runDealWorkflow(data: CardSearchResponse, initialCriteria: CardSearchRequest,
    services: WorkflowServices, events: WorkflowEvents, signal: AbortSignal,
    options: { selected?: PrintingGroup; seed?: Record<string, ReviewEntry>; restored?: boolean; incoming?: AsyncIterable<CardSearchResponse>; decideBroadening?: (needed: boolean) => void;
        workers?: number; reviewTimeMs?: number; audit?: (slots: Record<string, number>, skipped: string[], timedOut: boolean, limited: boolean) => void } = {}): Promise<WorkflowOutcome> {
    // The server run passes SEARCH_REVIEW_WORKERS; a caller that names none gets a small pool.
    const workers = Math.max(1, Math.min(options.workers ?? 4,
        !initialCriteria.grader || initialCriteria.grader === "raw" ? RAW_REVIEW_WORKERS : SEARCH_REVIEW_WORKERS));
    let criteria = { ...initialCriteria }, reviews = { ...options.seed }, evaluation: DealEvaluation | null = null;
    let selectedCandidates: Set<string> | undefined;
    const graded = Boolean(criteria.grader && criteria.grader !== "raw");
    const waitForPhotoProgress = !graded && Boolean(initialCriteria.set && initialCriteria.number && initialCriteria.condition &&
        initialCriteria.condition !== "any") && options.reviewTimeMs === undefined;
    const unusableAssessments = new Set<string>();
    const failedListings = new Set<string>();
    const metrics = { initial: 0, unpriced: 0, recovered: 0, attempted: 0, missing: 0, changedDestination: 0 };
    const attemptedConditions = new Set<string>();
    const ceilingSkipped = new Set<string>(), ceilingSkippedFirstLook = new Set<string>();
    let reviewLimited = false, reviewTimedOut = false;
    let wakeForTimeLimit = () => {};
    let timer: NodeJS.Timeout | undefined;
    function armReviewTimer() {
        clearTimeout(timer);
        timer = setTimeout(() => { reviewTimedOut = true; wakeForTimeLimit(); }, options.reviewTimeMs ?? RAW_REVIEW_WINDOW_MS);
        timer.unref?.();
    }
    const failed = (listing: SearchListing, error: unknown, completed: number) => {
        signal.throwIfAborted();
        if (error instanceof UnresolvedPhotoCheck) {
            reviews[listing.id] = { ...reviews[listing.id], unresolvedStage: error.stage, offerChecked: false };
            events.reviewed(listing.id, reviews[listing.id]!, completed);
            return;
        }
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
        options.audit?.(metrics, [...ceilingSkipped, ...ceilingSkippedFirstLook], reviewTimedOut, reviewLimited);
        if (!graded) console.info("raw-review-slots", metrics);
        if ((ceilingSkipped.size || ceilingSkippedFirstLook.size) && status !== "needs-selection")
            console.info(`Price ceiling skipped ${ceilingSkippedFirstLook.size} first looks and ${ceilingSkipped.size} full checks beyond the 20% band after five cheaper PSA ${PRICE_CEILING_GRADE}+ copies.`);
        if (status !== "needs-selection" && (reviewLimited || evaluation?.verificationLimited)) {
            const message = evaluation?.recommendations.length
                ? "These picks compare the copies reviewed within the search budget."
                : "The search reached its budget before a deal could be confirmed. Try a narrower price range or printing.";
            return { status: "limited", note: message, groups, criteria, reviews, evaluation };
        }
        if (status === "no-eligible" && (failedListings.size || unusableAssessments.size)) {
            const retryable = new Set(failedListings);
            let excluded = 0;
            for (const id of unusableAssessments) {
                if (retryable.has(id)) continue;
                const report = reviews[id]?.result;
                const coverage = report?.photoCoverage;
                // Repeating an invalid paid reading returns the cached answer.
                // Recovering a failed download can supply different evidence.
                const unchangedEvidence = report?.analysisOutcome === "invalid-response" ? !coverage?.failed
                    : coverage?.failed === 0 && coverage.omitted === 0;
                if (unchangedEvidence) excluded++;
                else retryable.add(id);
            }
            if (retryable.size) {
                status = "partial";
                note = `We couldn't verify ${retryable.size} ${retryable.size === 1 ? "listing" : "listings"}. Completed checks are retained. Choose Finish checking to retry.`;
            } else if (data.partialReason) {
                status = "partial";
                note = "Only part of the eBay search could be checked.";
            }
            if (excluded) note += ` We excluded ${excluded} ${excluded === 1 ? "listing" : "listings"} because the available photo evidence could not be verified.`;
        }
        if (reviewTimedOut && status !== "needs-selection" && status !== "no-listings") {
            status = "partial";
            note = evaluation?.recommendations.length
                ? "These picks compare the copies fully assessed within the search time limit."
                : waitForPhotoProgress ? "Photo checks paused while waiting for the next assessment. Choose Finish checking to resume this search."
                : "The search reached its time limit without a qualifying deal. Try a narrower search.";
        }
        const unresolved = Object.values(reviews).filter(entry => entry.unresolvedStage).length;
        if (unresolved && (status === "complete" || status === "no-eligible"))
            return { status: "partial", canContinue: false, note: evaluation?.recommendations.length
                ? "These picks compare the completed photo checks." : "The completed photo checks yielded no qualifying deal.",
                groups, criteria, reviews, evaluation };
        return { status, note, groups, criteria, reviews, evaluation };
    };
    let all = [...data.verified, ...data.candidates];
    if (!graded && !all.length && !options.incoming) return outcome("no-listings", "No listings met this search and price range. Try another printing or adjust your filters.");
    const reviewPhoto = async (listing: SearchListing, mode: ListingReviewMode, receiptOnly = false) => {
        const report = await services.review(listing, criteria, mode, signal, receiptOnly);
        // A selective condition may first match late in the finite listing queue.
        // Only a newly returned assessment extends admission. Replaying saved
        // entries, failed reads and a response after expiry cannot reopen it.
        if (waitForPhotoProgress && report.listingId === listing.id && report.analysisOutcome === "assessed" &&
            !reviewTimedOut && !reviewLimited && !signal.aborted) armReviewTimer();
        return report;
    };
    const identify = async (queue: SearchListing[], rescope = false) => {
        await autoReviewListings(queue.filter(listing => !reviews[listing.id]?.unresolvedStage), async listing => {
            const saved = reviews[listing.id]?.result;
            return !rescope && saved?.analysisOutcome === "assessed" && saved.sourceFingerprint && saved.sourceFingerprint === listing.sourceFingerprint &&
                reviews[listing.id]?.offerChecked !== false
                ? saved : reviewPhoto(listing, "initial", rescope && Boolean(options.restored));
        }, (listing, report, completed) => {
            trackAssessmentOutcome(report);
            reviews[listing.id] = { result: report };
            if (report.listingSnapshot) data = applyListingSnapshot(data, report.listingSnapshot);
            events.reviewed(listing.id, reviews[listing.id]!, completed);
        }, listing => events.started(listing.id), signal, failed, () => reviewLimited || reviewTimedOut, workers);
    };
    // Five cheaper supported copies establish a ceiling, but the approved 20%
    // band keeps nearby, potentially cleaner copies in the full check.
    let extraReviewId: string | undefined;
    const ceilingReached = (listing: SearchListing) => {
        // Saved-answer replay asks what the recording asked, before the ceiling existed.
        return listing.id !== extraReviewId && !replaySavedAiOnly() && rawPriceCeilingReached(listing, all, reviews, criteria);
    };
    const assess = async (queue: SearchListing[], quiet = false) => {
        const pending = [...queue].sort(byTotal).filter(listing => {
            if (failedListings.has(listing.id) || reviews[listing.id]?.unresolvedStage ||
                options.restored && options.seed?.[listing.id]?.result?.mode === "deep") return false;
            if (attemptedConditions.has(JSON.stringify([listing.id, criteria]))) return false;
            const saved = reviews[listing.id]?.result;
            return !(saved?.mode === "deep" && saved.reviewStatus === "complete" && saved.identityAnalysis === "full-photo-assessment" &&
                typeof saved.conditionAssessment?.cgcGrade === "number");
        });
        if (!pending.length) return;
        if (!quiet) events.phase("assessing", pending.length);
        await autoReviewListings(pending, async listing => {
            const before = reviews[listing.id]?.result;
            if (before && ceilingReached(listing)) { ceilingSkipped.add(listing.id); return before; }
            attemptedConditions.add(JSON.stringify([listing.id, criteria]));
            // Phase 2 is one full-gallery assessment.
            return trackAssessmentOutcome(await reviewPhoto(listing, "deep"));
        }, (listing, report, completed) => {
            reviews[listing.id] = { result: report };
            events.reviewed(listing.id, reviews[listing.id]!, completed);
        }, listing => events.started(listing.id), signal, failed, () => reviewLimited || reviewTimedOut, workers);
    };
    // Shared worker slots process ready work. Discovery remains open until the
    // last page arrives; condition work can overlap triage for a known target.
    const pipeline = async () => {
        const identities: SearchListing[] = [], conditions: SearchListing[] = [], seen = new Set<string>();
        const standby: SearchListing[] = [];
        let rejectedProbes = 0, pendingProbes = 0;
        let detailedProbeStarted = false;
        let detailedId: string | undefined;
        const quoteLimit = 5;
        // A conflicting title is a weaker use of scarce quotes, never proof of the printing.
        const quoteConflict = (row: SearchListing) => (criteria.finish === "holo" &&
            /\bnon[\s-]*holo(?:foil|graphic)?\b/i.test(row.title)) ||
            foreignLanguageTitle(row.title) || titleNumberConflict(numberInTitle(row.title), criteria.number ?? "");
        const disclosed = (row: SearchListing) => listedAsDamaged(row.title) ||
            [sellerDisclosesCardCrease, sellerDisclosesCardTape, sellerDisclosesCardInk, sellerDisclosesCardPeel]
                .some(check => check([row.title]));
        let producerDone = !options.incoming, active = 0, completed = 0, nextCondition = false, fatal: unknown, assessmentStarted = false;
        let decideBroadening = options.decideBroadening;
        const considerBroadPage = () => {
            if (!decideBroadening) return;
            const qualifying = rankOffers(data, reviews, criteria, false).provisional.filter(row =>
                supportedReview(reviews[row.id]!.result!, criteria, true));
            decideBroadening(!criteria.set || !criteria.number || qualifying.length < 5);
            decideBroadening = undefined;
        };
        const quoteAvailable = () => metrics.attempted + pendingProbes < quoteLimit - (producerDone ? 0 : 1);
        const waiters = new Set<() => void>();
        const wake = () => { for (const notify of waiters) notify(); waiters.clear(); };
        wakeForTimeLimit = wake;
        const append = (batch: CardSearchResponse) => {
            const prior = seen.size;
            data = batch; all = [...batch.verified, ...batch.candidates];
            for (const listing of reviewCandidates(batch)) if (!seen.has(listing.id)) {
                seen.add(listing.id);
                if (reviews[listing.id]?.unresolvedStage) continue;
                const receipt = options.restored ? options.seed?.[listing.id]?.result : undefined;
                if (!receipt || plausibleIdentity(receipt)) identities.push(listing);
            }
            // Reorder only waiting work when another page arrives. Keep both title groups in price order.
            if (seen.size > prior && criteria.set && criteria.number) identities.splice(0, identities.length, ...prioritizeRawListings(identities, criteria));
            if (seen.size > prior) {
                if (services.recover && data.shippingDestination && criteria.set && criteria.number) {
                    const regular = identities.filter(row => row.total != null);
                    const unknown = identities.concat(standby.splice(0)).filter(row => row.total == null && row.price != null && row.price > 0 &&
                        (criteria.maxPrice == null || row.price <= criteria.maxPrice) && (row.images?.length ?? 0) >= 2);
                    const conflicts = new Set(unknown.filter(quoteConflict));
                    const candidates = prioritizeRawListings(unknown, criteria)
                        .sort((a,b) => Number(conflicts.has(a)) - Number(conflicts.has(b)) || Number(disclosed(a)) - Number(disclosed(b)));
                    const number = criteria.number.match(/^0*(\d+)\s*\/\s*0*(\d+)$/);
                    const exact = (row: SearchListing) => !!number && !conflicts.has(row) && !disclosed(row) &&
                        matchesPrintingTitle(row, criteria, number);
                    // Each edition group is price sorted independently. A rich
                    // generic gallery must not take a declared edition's slot.
                    const declared = new Set(candidates.filter(row => editionHint(row, criteria) && exact(row)));
                    if (declared.size) prioritizeQuoteGalleries(candidates, row => declared.has(row));
                    prioritizeQuoteGalleries(candidates, row => !declared.has(row) && exact(row));
                    // Also allow one detailed gallery from outside the opening price band.
                    if (number && !detailedProbeStarted && candidates.length > quoteLimit - metrics.attempted - pendingProbes) {
                        const rich = candidates.slice(0, 20).filter(row => (row.images?.length ?? 0) >= 6 && exact(row))
                            .sort((a,b) => b.images!.length - a.images!.length)[0];
                        const index = rich ? candidates.indexOf(rich) : -1;
                        detailedId = rich?.id;
                        // The last late-page quote may be the first chance at
                        // the selected edition. Preserve its place at the front.
                        const protectFirst = rich && !declared.has(rich) && declared.has(candidates[0]!);
                        const position = Math.max(protectFirst ? 1 : 0, 2 - metrics.unpriced);
                        if (index > position) candidates.splice(position, 0, ...candidates.splice(index, 1));
                    }
                    const opening = candidates.splice(0, Math.max(0, 10 - metrics.unpriced));
                    standby.push(...candidates.slice(0, 5));
                    // At most ten identity probes and one in six opening slots.
                    // Quotes require actual photo evidence, even at a low asking price.
                    identities.length = 0;
                    identities.push(...regular);
                    for (const [n, row] of opening.entries())
                        identities.splice(Math.min(identities.length, 5 + n * 6), 0, row);
                }
                const first = identities.slice(0, 20);
                console.info("raw-queue", { added: seen.size - prior, first: first.length, priced: first.filter(row => row.total != null).length });
            }
            events.received?.(batch); wake();
        };
        append(data); events.phase("reviewing", seen.size);
        signal.addEventListener("abort", wake);
        const producer = (async () => {
            try { if (options.incoming) for await (const batch of options.incoming) { signal.throwIfAborted(); append(batch); } }
            catch (error) { fatal = error; }
            finally { producerDone = true; wake(); }
        })();
        const worker = async () => {
            while (!signal.aborted && !fatal && !reviewLimited && !reviewTimedOut) {
                // Only replace rejected probes after ordinary work drains. Limit
                // replacements even if every photo is the wrong printing.
                if (producerDone && !active && !conditions.length && !identities.length && standby.length &&
                    metrics.attempted < quoteLimit && metrics.unpriced < 10 + Math.min(5, rejectedProbes))
                    identities.push(standby.shift()!);
                // Reserve before awaiting photo identity. Otherwise a later, faster review
                // can consume the last quote. Leave one opening for incoming pages.
                const recoverable = !!(services.recover && data.shippingDestination && criteria.set && criteria.number);
                const full = recoverable && !quoteAvailable();
                const index = full ? identities.findIndex(row => row.total != null) : identities.length ? 0 : -1;
                const condition = conditions.length > 0 && (nextCondition || index < 0);
                const listing = condition ? conditions.shift() : index < 0 ? undefined : identities.splice(index, 1)[0];
                if (!listing) {
                    if (!active) considerBroadPage();
                    if (producerDone && !active) break;
                    await new Promise<void>(resolve => waiters.add(resolve)); continue;
                }
                nextCondition = !condition; active++;
                let reserved = !condition && recoverable && listing.total == null;
                if (reserved) {
                    pendingProbes++;
                    if (listing.id === detailedId) detailedProbeStarted = true;
                }
                try {
                    if (condition) {
                        if ((!criteria.set || !criteria.number) && groupIdentifiedPrintings(reviews, criteria).length > 1) continue;
                        if (!assessmentStarted) { assessmentStarted = true; events.phase("assessing", seen.size); }
                        await assess([listing], true);
                    }
                    else {
                        const saved = reviews[listing.id]?.result;
                        // Defer expensive first looks until the ordinary queue finishes.
                        if (!saved && criteria.set && criteria.number && ceilingReached(listing)) { ceilingSkippedFirstLook.add(listing.id); continue; }
                        // Restoration already checked the fingerprint, including for legacy
                        // inventories that carried it only in the stored Browse summary.
                        const reuse = saved?.analysisOutcome === "assessed" && (options.restored && options.seed?.[listing.id]?.result === saved ||
                            saved.sourceFingerprint === (listing.sourceFingerprint ?? saved.listingSnapshot?.sourceFingerprint));
                        if (!reuse) events.started(listing.id);
                        if (!reuse) {
                            metrics.initial++;
                            if (listing.total == null) metrics.unpriced++;
                        }
                        let report = reuse ? saved : await reviewPhoto(listing, "initial");
                        signal.throwIfAborted();
                        if (report.listingId !== listing.id) throw new Error("The photo check returned a different listing.");
                        if (!reuse && listing.total == null && !plausibleIdentity(report)) rejectedProbes++;
                        const terms = report.refreshedTerms;
                        if (terms && terms.shipping == null) {
                            if (terms.shippingDestination !== data.shippingDestination) metrics.changedDestination++;
                            else metrics.missing++;
                            const floor = terms.price;
                            if (services.recover && !reviewTimedOut && !reviewLimited && (reserved || quoteAvailable()) &&
                                data.shippingDestination && data.shippingDestination === terms.shippingDestination &&
                                criteria.set && criteria.number && report.sourceFingerprint && plausibleIdentity(report) &&
                                (report.availablePhotoCount ?? 0) >= 2 && terms.availability === "ACTIVE" &&
                                floor != null && floor > 0 && (criteria.maxPrice == null || floor <= criteria.maxPrice) &&
                                !ceilingReached({ ...listing, total: floor })) {
                                if (reserved) { pendingProbes--; reserved = false; }
                                metrics.attempted++;
                                const live = await services.recover(listing.id, report.sourceFingerprint, signal);
                                signal.throwIfAborted();
                                if (live && live.availability === "ACTIVE" && live.price === floor && live.shippingDestination === data.shippingDestination &&
                                    live.shipping != null && live.total != null) {
                                    metrics.recovered++;
                                    report = { ...report, refreshedTerms: live };
                                }
                            }
                        }
                        trackAssessmentOutcome(report); reviews[listing.id] = { result: report };
                        if (report.listingSnapshot) { data = applyListingSnapshot(data, report.listingSnapshot); all = [...data.verified, ...data.candidates]; }
                        events.reviewed(listing.id, reviews[listing.id]!, ++completed);
                        if ((criteria.set && criteria.number || groupIdentifiedPrintings(reviews, criteria).length <= 1))
                        { conditions.push(...rankOffers({ ...data, verified: [], candidates: [listing] }, reviews, criteria, false).provisional); conditions.sort(byTotal); }
                    }
                } catch (error) { try { failed(listing, error, completed); } catch (error) { fatal = error; } }
                finally {
                    if (reserved) pendingProbes--;
                    active--;
                    // On a crowded or misleading focused page, open broad discovery after
                    // one worker-pool's worth of first looks, while review is still running.
                    if (!reviewLimited && !reviewTimedOut && !fatal && completed >= RAW_REVIEW_WORKERS) considerBroadPage();
                    wake();
                }
            }
        };
        try { await Promise.all(Array.from({ length: workers }, worker)); decideBroadening?.(false); await producer; signal.throwIfAborted(); if (fatal) throw fatal; }
        finally { signal.removeEventListener("abort", wake); wakeForTimeLimit = () => {}; }
    };
    const checkOffers = async (rows: SearchListing[], check: (row: SearchListing) => Promise<void>) => {
        let cursor = 0, failure: unknown;
        await Promise.all(Array.from({ length: Math.min(workers, rows.length) }, async () => {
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
    // Graded cards have one scheduler: the server's price queue. The catalog
    // picker settles the exact printing before the search starts.
    const gradedFlow = async (): Promise<WorkflowOutcome> => {
        if (!usesGradedQueue(criteria)) return outcome("no-eligible", "Choose the exact printing (set and card number) before comparing graded copies.");
        if (options.incoming) for await (const batch of options.incoming) {
            signal.throwIfAborted();
            data = batch;
            events.received?.(data);
        }
        if (!services.graded) throw new Error("The graded search service is unavailable.");
        events.phase("reviewing", data.identityCandidateIds?.length ?? 0);
        let completed = 0;
        const final = await services.graded(data, event => {
            signal.throwIfAborted();
            switch (event.type) {
                case "fallback": {
                    const rows = event.listings.filter(row => !data.identityCandidateIds?.includes(row.id));
                    data = { ...data, searched: data.searched + rows.length, totalFound: data.totalFound + rows.length,
                        candidates: [...data.candidates, ...rows], identityCandidateIds: [...(data.identityCandidateIds ?? []), ...rows.map(row => row.id)] };
                    events.received?.(data);
                    break;
                }
                case "quote":
                    data = applyListingSnapshot(data, event.listing);
                    events.received?.(data);
                    break;
                case "started": events.started(event.id); break;
                case "screened":
                    // The lead photo or the delivery quote ruled this copy out before any label read.
                    reviews[event.id] = { error: event.reason, screened: true, offerChecked: false };
                    events.reviewed(event.id, reviews[event.id]!, completed);
                    break;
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
    };
    if (!graded) armReviewTimer();
    try {
        signal.throwIfAborted();
        if (graded) return await gradedFlow();
        if (!options.selected) {
            const queue = reviewCandidates(data);
            if (!queue.length && !options.incoming) return outcome("no-eligible", "No listings were ready for photo identification after checking seller feedback, photos and delivered prices.");
            await pipeline();
            // After all ordinary work, give one deferred copy a chance. Use the
            // same review timer, authorization, spend guard and final price checks.
            if (criteria.set && criteria.number && !reviewTimedOut && !reviewLimited &&
                (ceilingSkipped.size || ceilingSkippedFirstLook.size)) {
                const next = all.filter(row => (ceilingSkipped.has(row.id) || ceilingSkippedFirstLook.has(row.id)) &&
                    row.total != null && (criteria.minPrice == null || row.total >= criteria.minPrice) &&
                    (criteria.maxPrice == null || row.total <= criteria.maxPrice)).sort(byTotal)[0];
                if (next) {
                    extraReviewId = next.id;
                    if (ceilingSkippedFirstLook.delete(next.id)) await identify([next]);
                    signal.throwIfAborted();
                    if (!reviewTimedOut && !reviewLimited) {
                        ceilingSkipped.delete(next.id);
                        await assess(rankOffers({ ...data, verified: [], candidates: [next] }, reviews, criteria, false).provisional);
                    }
                }
            }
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
            if (!selected) return groups.length ? outcome("needs-selection", "Choose the printing you want. Condition analysis will continue for that version.", groups)
                : outcome("no-eligible", "The inspected photos did not establish a matching printing. No deal was selected. Try adding the set or card number.");
            // Groups are provisional, so copies triage could not place keep their
            // full assessment. Copies triage placed in another printing's group
            // are left out: in a Shining Magikarp test all 274 such copies were
            // confirmed as the other printing, at a cent per full review.
            const elsewhere = new Set(groups.filter(group => group.key !== selected.key).flatMap(group => group.listingIds));
            const plausible = rankOffers(data, reviews, criteria, false).provisional.filter(listing =>
                reviews[listing.id]?.result?.identityAnalysis !== "full-photo-assessment" && !elsewhere.has(listing.id));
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
        const noConditionMatch = "The reviewed listings did not meet your condition and photo-evidence requirements.";
        if (!finalists.length) {
            const checkedCondition = Object.values(reviews).some(entry => entry.result?.reviewStage === "condition");
            return outcome("no-eligible", checkedCondition ? noConditionMatch : "No matching listing could advance to condition assessment.");
        }
        await assess(finalists);
        // The deadline bounds admission only. Slow offer checks and ranking must
        // not report lost photo coverage once all reviews have finished.
        if (timer) clearTimeout(timer);
        signal.throwIfAborted();
        const assessed = finalists.filter(listing => {
            const review = reviews[listing.id]?.result;
            return review && supportedReview(review, criteria, true);
        });
        if (!assessed.length) return outcome("no-eligible", noConditionMatch);
        events.phase("refreshing", assessed.length);
        await refresh(assessed);
        const comparable = currentOffers(assessed);
        if (!comparable.length) return outcome("no-eligible", "No reviewed listing still meets your price, delivery and photo-evidence requirements. Reviewed listings remain available below.");
        events.phase("comparing", comparable.length);
        evaluation = await services.compare(criteria, comparable.map(listing => listing.id), signal);
        signal.throwIfAborted();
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
            failedListings.size ? "These deals compare the completed reviews; the search is incomplete and saved work is retained." :
            unusableAssessments.size ? `${unusableAssessments.size} listing${unusableAssessments.size === 1 ? "" : "s"} had no usable photo check and ${unusableAssessments.size === 1 ? "was" : "were"} left out. These deals compare the rest.`
                : data.partialReason === "ebay-rate-limited" ? "eBay limited the search before all pages loaded. These deals compare the listings received."
                : data.partialReason ? "The search is incomplete. These deals compare the completed reviews." : "");
    } catch (error) {
        signal.throwIfAborted();
        if (error instanceof SearchRequestFailure && error.scope === "limit")
            return { status: "limited", note: error.message, groups: [], criteria, reviews, evaluation: null };
        return outcome("partial", `${error instanceof Error ? error.message : "Analysis could not finish."} Completed reviews are retained. Retry to continue.`);
    } finally { if (timer) clearTimeout(timer); }
}
