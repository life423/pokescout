import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { AiCardCondition, ListingReview, ListingReviewMode, ListingOfferRefresh } from "../../shared/listing-review.ts";
import { dealCriteriaKey, dealEvidenceKey, supportedReview, withDelivery, type DealEvaluation } from "../../shared/deals.ts";
import { SearchRequestFailure, UnresolvedPhotoCheck } from "../../shared/search-failure.ts";
import { applyListingSnapshot, applyOfferRefresh, autoReviewListings, groupIdentifiedPrintings, plausibleIdentity, rankOffers, reviewCandidates,
    type PrintingGroup, type ReviewEntry, type WorkflowOutcome, type WorkflowPhase, type WorkflowStatus } from "../../shared/search-pipeline.ts";
import { usesGradedQueue, type GradedEvent, type GradedOutcome } from "../../shared/graded-queue.ts";
import { replaySavedAiOnly } from "../lib/dev-replay.ts";
import { plainText } from "../../shared/text.ts";
import { worseThan } from "../../shared/condition-decision.ts";
import { knownBox } from "../../shared/condition-wording.ts";
import { claimsFirstEdition, foreignLanguageTitle, numberInTitle, titleNumberConflict } from "./listing-title.ts";
import { titleNamesOtherCard } from "./title-screen.ts";
import { DELIVERY_LOOKUP_CAP } from "../ebay/search-budget.ts";
import { byProspect, expected, expectedGain, cleanChance, couldGain, fifthValue, onlyOneCondition, priceForWorth, prospect, rival, settled, whySettled, type GradeStep, type Prospect, type Rival } from "./grade-need.ts";
import type { ConditionPrices } from "./final-order.ts";
import { beforeGrade, confirmedCard, sellerNamesDamage, STRONG_GRADE_WORKERS } from "./strong-grade.ts";

/** Title hints affect scheduling only. Copies whose titles name the requested early print go first, at any price in range.
 * Among the rest, one in four opportunities goes to mislabeled copies. */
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
    // A missing delivery cost must not send a named early print to the back: its item price places it.
    const early = [...within, ...unknown.filter(row => row.price == null || Math.round(row.price * 100) <= upper)]
        .filter(row => namesEarlyPrint(row, criteria)).sort(byLowestCost);
    const first = new Set([...early.filter(row => numberInTitle(row.title).length), ...early]);
    return [...first, ...[within, unknown, outside].flatMap(group => orderByPrinting(group.filter(row => !first.has(row)), criteria))];
}

const namesCard = (row: SearchListing, criteria: CardSearchRequest) => row.title.toLowerCase().includes(criteria.name.trim().toLowerCase());

function matchesPrintingTitle(row: SearchListing, criteria: CardSearchRequest, number: RegExpMatchArray): boolean {
    return namesCard(row, criteria) && !suggestsOtherPrinting(row, criteria) && [...row.title.matchAll(/\b0*(\d+)\s*\/\s*0*(\d+)\b/g)]
        .some(match => match[1] === number[1] && match[2] === number[2]);
}

function suggestsOtherPrinting(row: SearchListing, criteria: CardSearchRequest): boolean {
    const title = row.title.toLowerCase();
    // The Celebrations reprint reuses the original collector number.
    const reprint = /\b(?:celebrations|25th anniversary|classic collection)\b/i;
    return (!!criteria.set && !reprint.test(criteria.set) && reprint.test(title)) || /\b(?:german|italian|french|not english|promo|rev(?:er|e)se holo)\b/.test(title)
        || criteria.edition === "unlimited" && /\b(?:1st edition|first edition|shadowless)\b/.test(title);
}

// Keep delivered offers ahead of unknown shipping. For two unquoted offers the
// item price is a lower bound only. Equal costs cannot depend on arrival order.
function byTotal(a: SearchListing, b: SearchListing) {
    return (a.total ?? Infinity) - (b.total ?? Infinity) ||
        (a.total == null && b.total == null ? (a.price ?? Infinity) - (b.price ?? Infinity) : 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** What a copy costs at the least: delivery that eBay hasn't quoted can only add to the item price. */
const atLeast = (row: SearchListing): SearchListing => row.total == null && row.price != null ? { ...row, total: row.price } : row;
const byLowestCost = (a: SearchListing, b: SearchListing) => byTotal(atLeast(a), atLeast(b));

// Broad discovery also brings back titles without the requested edition.
// Give explicit early-print titles a head start without treating them as proof.
function editionHint(row: SearchListing, criteria: CardSearchRequest): boolean {
    if (criteria.grader && criteria.grader !== "raw") return false;
    if (criteria.edition !== "first-edition" && criteria.edition !== "shadowless") return false;
    const title = plainText(row.title).replace(/\b(1st|first)ed(?:ition)?\b/g, "$1 edition");
    if (/\bunlimited\b|\b(?:not|no|non|without)\s+(?:a\s+)?(?:first|1st|shadowless)\b/.test(title) ||
        foreignLanguageTitle(title)) return false;
    if (criteria.edition === "first-edition") return claimsFirstEdition(row.title);
    // First Edition Base Set can also say "Shadowless". A standalone
    // Shadowless request is for the unstamped printing.
    return /\bshadowless\b/.test(title) && !/\b(?:first|1st)\b/.test(title);
}

/** The title names this card in the requested early print. A missing number is fine; only other cards' numbers are not. */
const namesEarlyPrint = (row: SearchListing, criteria: CardSearchRequest) => editionHint(row, criteria) && namesCard(row, criteria) &&
    !suggestsOtherPrinting(row, criteria) && !titleNumberConflict(numberInTitle(row.title), criteria.number ?? "");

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
    const relevant: SearchListing[] = [], other: SearchListing[] = [];
    for (const row of sorted) (matchesPrintingTitle(row, criteria, number) ? relevant : other).push(row);
    // Three matching titles, then one that says something else.
    return interleave(relevant, other, 3);
}

/** Conditions a copy can be too clean for. */
const WORN = new Set<string>(["lightly-played", "moderately-played", "heavily-played", "damaged"]);
/** Copies without a delivery cost are looked up this many at a time. */
const DELIVERY_GROUP = 4;
/** Maximum reviews one search can keep in flight. */
export const SEARCH_REVIEW_WORKERS = 96;
/** How many full condition checks an ungraded search runs at a time. Each one sends up to ten large photos. More at
 * once pays for copies that a grade already under way would have ruled out: at 22, replays of 138 saved searches cost
 * about 4 cents more each and found no better picks. 16 is a little faster than 12, for under half a cent more and
 * equal picks. The global queue and spending caps still apply. */
export const RAW_REVIEW_WORKERS = 16;
/** First looks send one small photo each and mostly wait for the reply, so more of them overlap. At 56, a search
 * looked at copies that the first grades would have spared. */
export const RAW_FIRST_LOOK_WORKERS = 24;
/** First looks finished before a crowded or misleading focused page opens the broader search. */
const BROADEN_AFTER = 22;
export interface WorkflowServices {
    /** The copy's offer with its delivery cost, null when eBay has none, "no-calls" when the search may not ask eBay again, or "asked-before" when it asked about this copy already.
     * With `open` the listing itself is read even when its delivery cost is known, for what its seller chose in the condition box. */
    recover?(id: string, fingerprint: string, signal: AbortSignal, open?: boolean): Promise<ListingReview["refreshedTerms"] | null | "no-calls" | "asked-before">;
    graded?(data: CardSearchResponse, emit: (event: GradedEvent) => void, signal: AbortSignal): Promise<GradedOutcome>;
    review(listing: SearchListing, criteria: CardSearchRequest, mode: ListingReviewMode, signal: AbortSignal, receiptOnly?: boolean): Promise<ListingReview>;
    refresh(listing: SearchListing, criteria: CardSearchRequest, signal: AbortSignal): Promise<ListingOfferRefresh>;
    /** The stronger AI's grade of a copy the full check confirmed, or null when it gave none. */
    regrade?(listing: SearchListing, signal: AbortSignal): Promise<ListingReview | null>;
    /** What the card of this checked copy sells for in each condition: null when it has no price, undefined when the check left its printing open. */
    prices?(criteria: CardSearchRequest, review: ListingReview, signal: AbortSignal): Promise<ConditionPrices | null | undefined>;
    compare(criteria: CardSearchRequest, ids: string[], signal: AbortSignal): Promise<DealEvaluation | null>;
}
export interface WorkflowEvents {
    phase(phase: WorkflowPhase, total: number): void;
    started(listingId: string): void;
    reviewed(listingId: string, entry: ReviewEntry, completed: number): void;
    resolved(group: PrintingGroup): void;
    received?(data: CardSearchResponse): void;
    preview?(evaluation: DealEvaluation | null): void;
    /** Copies left alone because they could no longer change the picks: `looks` were never opened, `checks` had only their first look. */
    skipped?(looks: number, checks: number): void;
}
/** One coordinator for new searches, printing selection and failed-stage retry.
 * Accepted analysis stays on the server; cancellation never starts another stage.
 */
export async function runDealWorkflow(data: CardSearchResponse, initialCriteria: CardSearchRequest,
    services: WorkflowServices, given: WorkflowEvents, signal: AbortSignal,
    options: { selected?: PrintingGroup; seed?: Record<string, ReviewEntry>; restored?: boolean; incoming?: AsyncIterable<CardSearchResponse>; decideBroadening?: (needed: boolean) => void;
        workers?: number;
        /** Benchmarks only. A search has no time limit: its AI and eBay caps decide how far it goes. */
        reviewTimeMs?: number; audit?: (slots: Record<string, number>, skipped: string[], timedOut: boolean, limited: boolean, lookedUp: string[]) => void;
        /** Filled in as strong grades start and finish, so a search that stops early keeps its order too. */
        gradeSteps?: Map<string, GradeStep> } = {}): Promise<WorkflowOutcome> {
    const events: WorkflowEvents = { ...given, reviewed(...args) { given.reviewed(...args); showBest(); } };
    // The server run passes SEARCH_REVIEW_WORKERS; a caller that names none gets a small pool.
    const workers = Math.max(1, Math.min(options.workers ?? 4,
        !initialCriteria.grader || initialCriteria.grader === "raw" ? RAW_FIRST_LOOK_WORKERS : SEARCH_REVIEW_WORKERS));
    const conditionWorkers = Math.min(workers, RAW_REVIEW_WORKERS);
    let criteria = { ...initialCriteria }, reviews = { ...options.seed }, evaluation: DealEvaluation | null = null;
    let selectedCandidates: Set<string> | undefined;
    const graded = Boolean(criteria.grader && criteria.grader !== "raw");
    const unusableAssessments = new Set<string>();
    const failedListings = new Set<string>();
    const metrics = { initial: 0, unpriced: 0, recovered: 0, attempted: 0, missing: 0, changedDestination: 0 };
    const attemptedConditions = new Set<string>();
    /** Copies whose missing delivery cost was asked for. */
    const lookedUp = new Set<string>();
    let lookupsLeft = true;
    const ceilingSkipped = new Set<string>(), ceilingSkippedFirstLook = new Set<string>();
    /** Copies whose first look still waited when the grades ahead of them had to wait for a delivery cost. */
    const unopened = new Set<string>();
    let undeliverableCount = 0;
    const tellSkipped = () => given.skipped?.(ceilingSkippedFirstLook.size + undeliverableCount, ceilingSkipped.size);
    let reviewLimited = false, reviewTimedOut = false, gradeRefused = false;
    let wakeForTimeLimit = () => {};
    let timer: NodeJS.Timeout | undefined;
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
        options.audit?.(metrics, [...ceilingSkipped, ...ceilingSkippedFirstLook], reviewTimedOut, reviewLimited || gradeRefused, [...lookedUp]);
        if (!graded) console.info("raw-review-slots", metrics);
        if ((ceilingSkipped.size || ceilingSkippedFirstLook.size) && status !== "needs-selection")
            console.info(`Price ceiling skipped ${ceilingSkippedFirstLook.size} first looks and ${ceilingSkipped.size} full checks of copies that could no longer change the picks.`);
        if (status !== "needs-selection" && (reviewLimited || gradeRefused || evaluation?.verificationLimited)) {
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
                note = `${retryable.size} ${retryable.size === 1 ? "listing is" : "listings are"} still to check. Choose Finish checking.`;
            } else if (data.partialReason) {
                status = "partial";
                note = "Only part of the eBay search could be checked.";
            }
            if (excluded) note += ` ${excluded} ${excluded === 1 ? "listing" : "listings"} had no photos we could read.`;
        }
        if (reviewTimedOut && status !== "needs-selection" && status !== "no-listings") {
            status = "partial";
            note = evaluation?.recommendations.length
                ? "These picks compare the copies fully assessed within the search time limit."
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
    const reviewPhoto = (listing: SearchListing, mode: ListingReviewMode, receiptOnly = false) =>
        services.review(listing, criteria, mode, signal, receiptOnly);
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
    // The stronger AI's grades, and the confirmed copies still without one. A copy is graded only while its grade could change the picks.
    const rivals = new Map<string, Rival>(), ungraded = new Map<string, SearchListing>(), grading = new Set<string>(), gradeTried = new Set<string>();
    let gradesLimited = false, refusedGrades = 0;
    // The first confirmed copy whose printing is known says what this card sells for in each condition. That orders the work from then on.
    // Until it is known, and for a card without sales, the usual steps between conditions do.
    let prices: ConditionPrices | null = null, asksPrices = Boolean(services.prices) && !graded;
    const learnPrices = (review: ListingReview) => {
        if (!asksPrices || onlyOneCondition(criteria)) return;
        asksPrices = false;
        services.prices!(criteria, review, signal).then(known => {
            if (known === undefined) { asksPrices = true; return; }
            if (!known) return;
            prices = known;
            outlooks.clear();
            for (const row of all) if (rivals.has(row.id)) rivals.set(row.id, rival(row, reviews[row.id]!.result!, outlook(row).cents, criteria, prices));
        }).catch(error => {
            if (!signal.aborted) console.warn("condition-prices-missing", { searchId: data.searchId, error: error instanceof Error ? error.name : "unknown" });
        });
    };
    // Asked for again and again while a search is scheduled, so each answer is kept until its price, check or search changes.
    const outlooks = new Map<string, { review: ListingReview | undefined; total: number | null; criteria: CardSearchRequest; copy: Prospect }>();
    const outlook = (listing: SearchListing): Prospect => {
        const review = reviews[listing.id]?.result, total = review?.refreshedTerms?.total ?? atLeast(listing).total, known = outlooks.get(listing.id);
        if (known && known.review === review && known.total === total && known.criteria === criteria) return known.copy;
        const copy = prospect(listing, total == null ? Infinity : Math.round(total * 100), criteria, review, prices);
        outlooks.set(listing.id, { review, total, criteria, copy });
        return copy;
    };
    const byPromise = (a: SearchListing, b: SearchListing) => byProspect(outlook(a), outlook(b)) || byLowestCost(a, b);
    const gradesCopies = () => Boolean(services.regrade) && !graded && !replaySavedAiOnly();
    /** The full check confirmed this copy, at a price the search allows. The first grade can't say whether it fits the searched condition. */
    const readyToGrade = (listing: SearchListing) => {
        const entry = reviews[listing.id], review = entry?.result;
        return Boolean(review && !failedListings.has(listing.id) && confirmedCard(review, criteria) && !sellerNamesDamage([listing.title]) && (!selectedCandidates || selectedCandidates.has(listing.id)) &&
            rankOffers({ ...data, verified: [], candidates: [listing] }, { [listing.id]: { ...entry, result: beforeGrade(review) } }, { ...criteria, condition: "any" }, false).provisional.length);
    };
    const noteStep = (listing: SearchListing, step: Partial<GradeStep>) => {
        const steps = options.gradeSteps;
        steps?.set(listing.id, { cents: outlook(listing).cents, ...steps.get(listing.id), ...step });
    };
    /** Keeps why a copy is left alone, from when that reason first held. */
    const noteSkip = (listing: SearchListing, stage: NonNullable<GradeStep["skip"]>["stage"]) => {
        if (!options.gradeSteps || !gradesCopies()) return;
        const why = whySettled(outlook(listing), rivals.values()), known = options.gradeSteps.get(listing.id)?.skip;
        if (why !== (known?.why ?? null) || why && known!.stage !== stage) noteStep(listing, { skip: why ? { at: performance.now(), stage, why } : undefined });
    };
    /** What the choice of the next copy to grade goes by, before the strong grade replaces it. */
    const beforeGrading = (listing: SearchListing): Partial<GradeStep> => {
        const { cents, best, clean, most, likely } = outlook(listing);
        return { cents, best, clean, most, likely, first: reviews[listing.id]?.result?.conditionAssessment?.condition ?? null };
    };
    const record = (listing: SearchListing) => {
        rivals.delete(listing.id); ungraded.delete(listing.id);
        if (graded || !readyToGrade(listing)) return;
        const review = reviews[listing.id]!.result!;
        learnPrices(review);
        if (review.strongGrade) rivals.set(listing.id, rival(listing, review, outlook(listing).cents, criteria, prices));
        else if (!gradeTried.has(listing.id)) ungraded.set(listing.id, listing);
        const ready = options.gradeSteps?.get(listing.id)?.ready ?? performance.now();
        if (!review.strongGrade) { noteStep(listing, { ...beforeGrading(listing), ready }); if (ungraded.has(listing.id)) noteSkip(listing, "grade"); }
        else if (options.gradeSteps?.get(listing.id)?.start === undefined) noteStep(listing, { ready, level: rivals.get(listing.id)?.level ?? null });
    };
    const recordAll = () => all.forEach(record);
    recordAll();
    let shownBest = "";
    /** Shows the best graded copy so far while the rest are checked. It is sent again when another one is better, or when its own check or price changed. */
    const showBest = () => {
        if (!given.preview || graded || evaluation || !rivals.size && !shownBest) return;
        const rows = all.filter(row => rivals.has(row.id) && (rivals.get(row.id)!.level ?? 0) > 0 && !failedListings.has(row.id) && reviews[row.id]?.offerChecked !== false);
        const value = (row: SearchListing) => priceForWorth(rivals.get(row.id)!);
        const best = rankOffers({ ...data, verified: [], candidates: rows }, reviews, criteria, false).provisional
            .filter(row => supportedReview(reviews[row.id]!.result!, criteria, true))
            .sort((a, b) => value(a) - value(b) || byLowestCost(a, b))[0];
        const review = best && reviews[best.id]!.result!, key = review ? dealEvidenceKey(review) : "";
        if (key === shownBest) return;
        shownBest = key;
        given.preview(review ? { status: "complete", searchId: data.searchId, criteriaKey: dealCriteriaKey(criteria), shippingDestination: data.shippingDestination, checkedAt: new Date().toISOString(),
            basis: "current-offer-comparison", recommendations: [{ listingId: best.id, label: "best-overall", reason: "", sourceFingerprint: review.sourceFingerprint!, total: best.total! }],
            evaluatedListingIds: [best.id], excludedListingIds: [], evidence: [{ listingId: best.id, key }], marketComparisons: [], notice: "" } : null);
    };
    /** Nothing this copy could turn out to be would change the picks. */
    const irrelevant = (listing: SearchListing) => gradesCopies() && settled(outlook(listing), rivals.values());
    /** What the best clean copy so far is worth for its price: by this card's own prices, or by the usual steps between conditions. */
    const cleanValue = (known: Rival[], waiting: Prospect[], by: "value" | "worth" = "value") => Math.max(0, ...known.filter(copy => (copy.level ?? 0) >= 2).map(copy => copy[by]! / copy.cents),
        ...waiting.filter(copy => copy.clean).map(copy => copy[by === "value" ? "likely" : "usual"] / copy.cents));
    /** The copies most likely to improve the five come first. Brock's Ninetales 3/132, December 26: by what each was probably worth for its
     * price, cheap copies with heavy wear took all fourteen delivery lookups, and the one a careful shopper chose was 28th in line. */
    const byGain = (rows: SearchListing[]): SearchListing[] => {
        if (onlyOneCondition(criteria)) return rows.sort(byPromise);
        const waiting = [...new Set([...ungraded.values(), ...rows])].map(outlook), known = [...rivals.values()];
        const fifth = fifthValue([...known, ...waiting.map(copy => expected(copy, 1, criteria))]);
        const clean = cleanValue(known, waiting);
        const gains = new Map(rows.map(row => [row.id, expectedGain(outlook(row), fifth, clean)]));
        return rows.sort((a, b) => gains.get(b.id)! - gains.get(a.id)! || byPromise(a, b));
    };
    const waitingGrades = () => [...ungraded.values()].filter(row => !grading.has(row.id) && !irrelevant(row));
    const inGrading = () => [...grading].flatMap(id => ungraded.has(id) ? expected(outlook(ungraded.get(id)!), 0.5, criteria) : []);
    /** The next copy to grade. While grades under way may well make a copy irrelevant, it waits for them. `checking` are full
     * checks under way: a few better prospects among them are worth waiting for too, and copies that would only fill up the picks wait for them all. */
    const nextGrade = (checking?: Iterable<SearchListing>): SearchListing | undefined => {
        if (!gradesCopies() || gradesLimited || grading.size >= STRONG_GRADE_WORKERS) return undefined;
        const known = [...rivals.values(), ...inGrading()], open = [...checking ?? []];
        // While checks are still coming in, only copies that look clean so far are graded. The others wait to see what else there is.
        const next = byGain(waitingGrades().filter(row => !(canLookUp() && needsBox(row)) && (!checking || outlook(row).clean))).find(row => !settled(outlook(row), known, !checking || onlyOneCondition(criteria)));
        // A better prospect that still needs its full check or its delivery cost goes first. Scyther 10/64, December 26: the money for grades went to cheap worn
        // copies before the lookups began, and the copy a careful shopper chose never got one.
        // One that looks worn waits until every copy that could still gain is checked, because any of those may be the clean one.
        const unchecked = next ? uncheckedForDelivery().open : [], ahead = next ? [...readyForDelivery().slice(0, 1), ...unchecked.slice(0, 1)] : [];
        if (next && (unchecked.length && !outlook(next).clean || ahead.length && byGain([next, ...ahead])[0] !== next)) return undefined;
        return next && open.filter(row => byPromise(row, next) < 0).length < STRONG_GRADE_WORKERS / 2 ? next : undefined;
    };
    /** Checks wait while the copies ahead of them will probably settle the matter. Each kind of work waits only
     * for work further along, so a held check always has something to wait for. */
    const worthWaiting = (ahead: Iterable<SearchListing> = []) => {
        if (!gradesCopies() || gradesLimited) return () => false;
        const known = [...rivals.values(), ...inGrading(), ...waitingGrades().map(row => expected(outlook(row), 0.5, criteria)),
            ...[...ahead].map(row => expected(outlook(row), 0.25, criteria))];
        return (listing: SearchListing) => !irrelevant(listing) && settled(outlook(listing), known);
    };
    const gradeCopy = async (row: SearchListing, completed: () => number) => {
        grading.add(row.id); gradeTried.add(row.id);
        noteStep(row, { ...beforeGrading(row), start: performance.now(), end: undefined, level: undefined, skip: undefined });
        try {
            events.started(row.id);
            const review = await services.regrade!(row, signal);
            signal.throwIfAborted();
            refusedGrades = 0;
            if (!review) return;
            reviews[row.id] = { ...reviews[row.id], result: review };
            record(row);
            noteStep(row, { level: rivals.get(row.id)?.level ?? null });
        } catch (error) {
            signal.throwIfAborted();
            if (!(error instanceof SearchRequestFailure && error.scope === "limit")) throw error;
            // A refused grade costs nothing, and the next copy may need less. After as many refusals in a row
            // as grades run at once, the money is spent, and the search finishes with the grades it has.
            gradeRefused = true;
            if (++refusedGrades >= STRONG_GRADE_WORKERS) gradesLimited = reviewLimited = true;
        } finally {
            noteStep(row, { end: performance.now() });
            grading.delete(row.id); ungraded.delete(row.id);
            for (const waiting of ungraded.values()) if (!grading.has(waiting.id)) noteSkip(waiting, "grade");
            if (!signal.aborted) events.reviewed(row.id, reviews[row.id]!, completed());
        }
    };
    const looksUpDelivery = () => Boolean(services.recover && data.shippingDestination && criteria.set && criteria.number);
    /** Matching copies eBay gave no delivery cost for. Their photos are checked like any other copy's,
     * at the item price, and only those cheap enough to be graded spend a delivery lookup. */
    const awaitingDelivery = (rows: SearchListing[]) => !looksUpDelivery() ? [] : rows.filter(row => {
        const entry = reviews[row.id], review = entry?.result, terms = review?.refreshedTerms;
        return Boolean(review && terms && !entry!.unresolvedStage && !failedListings.has(row.id) &&
            review.sourceFingerprint && (!row.sourceFingerprint || row.sourceFingerprint === review.sourceFingerprint) &&
            terms.availability === "ACTIVE" && terms.shippingDestination === data.shippingDestination && terms.shipping == null &&
            terms.price != null && terms.price > 0 && (criteria.maxPrice == null || terms.price <= criteria.maxPrice) &&
            (review.availablePhotoCount ?? 0) >= 2 && (review.awaitingDelivery || plausibleIdentity(review)));
    });
    const canLookUp = () => lookupsLeft && metrics.attempted < DELIVERY_LOOKUP_CAP && !reviewTimedOut;
    /** In a search for one worn condition, a checked copy whose photos look better fits only if its seller's box says so, and a search page often
     * says just "Ungraded". So the listing is read before a grade is paid for. When no call is left, its record shows that the box was never read. */
    const needsBox = (row: SearchListing) => {
        const review = reviews[row.id]?.result, seen = review?.conditionAssessment;
        return Boolean(onlyOneCondition(criteria) && gradesCopies() && services.recover && seen?.condition && ungraded.has(row.id) && !lookedUp.has(row.id) &&
            WORN.has(criteria.condition!) && worseThan(criteria.condition as AiCardCondition, seen.condition) &&
            !knownBox([row.condition, review!.listingSnapshot?.condition], seen.summary));
    };
    /** The checked copies that may have a delivery lookup now, the best prospect first. */
    const readyForDelivery = () => {
        if (!canLookUp()) return [];
        // The first grade can't say which copies are clean, so any copy that could be one of the graded ones is looked up.
        return byGain([...waitingGrades().filter(needsBox), ...awaitingDelivery(all).filter(row => {
            const review = reviews[row.id]!.result!, terms = review.refreshedTerms!;
            return review.awaitingDelivery && !lookedUp.has(row.id) && (!selectedCandidates || selectedCandidates.has(row.id)) && !sellerNamesDamage([row.title]) &&
                !irrelevant(row) && confirmedCard(withDelivery(review, { ...terms, shipping: 0, total: terms.price }), criteria);
        })]);
    };
    /** The likeliest clean copy first. Of equally likely ones, the copy whose photos show more of it leaves less to guess. */
    const byCleanChance = (a: SearchListing, b: SearchListing) => cleanChance(outlook(b)) - cleanChance(outlook(a)) ||
        (b.images?.length ?? 0) - (a.images?.length ?? 0) || byLowestCost(a, b);
    /** The next copies to look up: the ones most likely to improve the five, and one place for the copy most likely to be clean. Scyther 10/64,
     * December 26: cheap worn copies filled the queue, and both clean copies a careful shopper chose never got a lookup. */
    const nextLookups = () => {
        const ready = readyForDelivery(), room = Math.min(DELIVERY_GROUP, DELIVERY_LOOKUP_CAP - metrics.attempted), next = ready.slice(0, room);
        if (onlyOneCondition(criteria) || ready.length <= room) return next;
        const cleanest = [...ready].sort(byCleanChance)[0]!;
        return next.includes(cleanest) ? next : [...next.slice(0, room - 1), cleanest];
    };
    const checkedForDelivery = new Set<string>();
    /** The copies without a delivery cost still to be fully checked: those that could yet beat the fifth pick or the best clean one, going by
     * what is known so far, and the dearer ones. Few can be looked up, and only the check tells a clean one from the cheaper worn ones. */
    const uncheckedForDelivery = () => {
        const open: SearchListing[] = [], dearer: SearchListing[] = [];
        if (!gradesCopies() || reviewLimited || !canLookUp()) return { open, dearer };
        // A copy fully checked in an earlier search starts this one with its card settled, but its wear and price still need the check.
        const waiting = awaitingDelivery(all).filter(row => reviews[row.id]!.result!.reviewStage !== "condition" &&
            !checkedForDelivery.has(row.id) && (!selectedCandidates || selectedCandidates.has(row.id)) && !sellerNamesDamage([row.title]) && !irrelevant(row));
        if (!waiting.length) return { open, dearer };
        const known = [...rivals.values()], checked = [...waitingGrades(), ...readyForDelivery()].map(outlook);
        // By the usual steps: this card's own prices only order the work, and never leave a copy unchecked.
        const fifth = fifthValue([...known, ...checked.map(copy => expected(copy, 1, criteria))], "worth"), clean = cleanValue(known, checked, "worth");
        for (const row of waiting) (couldGain(outlook(row), fifth, clean) ? open : dearer).push(row);
        return { open: byGain(open), dearer: dearer.sort(byCleanChance) };
    };
    /** Such checks so far, of copies that could still gain and of dearer ones. */
    const deliveryChecks = { open: 0, dearer: 0 };
    /** Checks every one of them that could still gain when its turn comes, and one dearer copy for each three, the likeliest clean copy first. Scyther 10/64,
     * December 26: 210 of these checks were paid for, and at most 20 copies could be looked up. `rest` takes the dearer ones while lookups are to spare. */
    const checkForDelivery = async (rest = false): Promise<boolean> => {
        const { open, dearer } = uncheckedForDelivery(), could = new Set(open), each = DELIVERY_GROUP - 1;
        const due = () => Math.ceil(deliveryChecks.open / each) - deliveryChecks.dearer;
        const rows = rest ? dearer.slice(0, DELIVERY_LOOKUP_CAP - metrics.attempted) : onlyOneCondition(criteria) ? open
            : open.length ? interleave(open, dearer.slice(0, Math.ceil(open.length / each)), each) : dearer.slice(0, Math.max(0, due()));
        let checked = 0;
        if (rows.length) await assess(rows, true, row => {
            // Checks finished since may have shown five better ones.
            if (!rest && !(could.has(row) ? uncheckedForDelivery().open.includes(row) : due() > 0)) return false;
            checked++;
            if (!rest) deliveryChecks[could.has(row) ? "open" : "dearer"]++;
            checkedForDelivery.add(row.id);
            return true;
        });
        return checked > 0;
    };
    const lookUpDelivery = async () => {
        // Once the money for grades is spent, only graded copies are compared, so another delivered price changes nothing.
        // With no grade at all the first ones stand in, and those still need delivered prices.
        while (canLookUp() && !(gradesLimited && rivals.size)) {
            signal.throwIfAborted();
            for (const row of awaitingDelivery(all)) if (reviews[row.id]!.result!.awaitingDelivery && !lookedUp.has(row.id)) {
                noteStep(row, { delivery: options.gradeSteps?.get(row.id)?.delivery ?? { ready: performance.now() } });
                noteSkip(row, "delivery");
            }
            if (await checkForDelivery()) continue;
            const next = nextLookups();
            if (!next.length) {
                if (await checkForDelivery(true)) continue;
                return;
            }
            await Promise.all(next.map(async row => {
                const review = reviews[row.id]!.result!;
                lookedUp.add(row.id); metrics.attempted++;
                const delivery = { ready: performance.now(), ...options.gradeSteps?.get(row.id)?.delivery, start: performance.now() };
                const answered = (result: NonNullable<GradeStep["delivery"]>["result"]) => noteStep(row, { delivery: { ...delivery, end: performance.now(), result } });
                noteStep(row, { delivery, skip: undefined });
                try {
                    const live = await services.recover!(row.id, review.sourceFingerprint!, signal, !review.awaitingDelivery);
                    signal.throwIfAborted();
                    // Nothing was asked, so this isn't the copy's fault, and asking for the others would be refused too.
                    if (live === "no-calls") { lookupsLeft = false; metrics.attempted--; lookedUp.delete(row.id); answered("no-calls"); return; }
                    // Only this copy is left alone: no call was used, and the others can still be asked about.
                    if (live === "asked-before") { metrics.attempted--; answered("asked-before"); return; }
                    answered(!live || live.availability !== "ACTIVE" ? "gone" : live.price !== review.refreshedTerms!.price ? "price-changed" :
                        live.shippingDestination !== data.shippingDestination || live.shipping == null || live.total == null ? "no-quote" : "quoted");
                    if (!live || live.availability !== "ACTIVE" || live.price !== review.refreshedTerms!.price ||
                        live.shippingDestination !== data.shippingDestination || live.shipping == null || live.total == null) return;
                    metrics.recovered++;
                    // The finished photo check is reused; this saves it with the delivered price.
                    const report = trackAssessmentOutcome(await reviewPhoto({ ...row, price: live.price, shipping: live.shipping, total: live.total }, "deep"));
                    reviews[row.id] = { result: report };
                    if (report.listingSnapshot) { data = applyListingSnapshot(data, report.listingSnapshot); all = [...data.verified, ...data.candidates]; }
                    // The listing may name a condition that its search result left out.
                    record(all.find(item => item.id === row.id) ?? row);
                    events.reviewed(row.id, reviews[row.id]!, metrics.recovered);
                } catch (error) {
                    if (!options.gradeSteps?.get(row.id)?.delivery?.result) answered("failed");
                    failed(row, error, metrics.recovered);
                }
            }));
            // Their grades may settle the copies still waiting, so the few lookups go to those that can yet change the picks.
            await finishGrades();
        }
    };
    const assess = async (queue: SearchListing[], quiet = false, wanted = (_listing: SearchListing) => true) => {
        const pending = (quiet ? [...queue] : [...queue].sort(byPromise)).filter(listing => {
            if (failedListings.has(listing.id) || reviews[listing.id]?.unresolvedStage ||
                options.restored && options.seed?.[listing.id]?.result?.mode === "deep") return false;
            if (attemptedConditions.has(JSON.stringify([listing.id, criteria]))) return false;
            const saved = reviews[listing.id]?.result;
            return !(saved?.mode === "deep" && saved.reviewStatus === "complete" && saved.identityAnalysis === "full-photo-assessment" &&
                saved.conditionAssessment?.condition);
        });
        if (!pending.length) return;
        if (!quiet) events.phase("assessing", pending.length);
        await autoReviewListings(pending, async listing => {
            const before = reviews[listing.id]?.result;
            if (before && irrelevant(listing)) { ceilingSkipped.add(listing.id); noteSkip(listing, "check"); tellSkipped(); return before; }
            if (before && !wanted(listing)) return before;
            if (ceilingSkipped.delete(listing.id)) { noteStep(listing, { skip: undefined }); tellSkipped(); }
            attemptedConditions.add(JSON.stringify([listing.id, criteria]));
            // Phase 2 is one full-gallery assessment.
            return trackAssessmentOutcome(await reviewPhoto(listing, "deep"));
        }, (listing, report, completed) => {
            reviews[listing.id] = { result: report }; record(listing);
            events.reviewed(listing.id, reviews[listing.id]!, completed);
        }, listing => events.started(listing.id), signal, failed, () => reviewLimited || reviewTimedOut, conditionWorkers);
    };
    // Shared worker slots process ready work. Discovery remains open until the
    // last page arrives; condition work can overlap triage for a known target.
    const pipeline = async () => {
        const identities: SearchListing[] = [], conditions: SearchListing[] = [], seen = new Set<string>();
        let producerDone = !options.incoming, active = 0, assessing = 0, completed = 0, nextCondition = false, fatal: unknown, assessmentStarted = false;
        const checking = new Set<SearchListing>();
        /** Early grades need the exact card. Otherwise they wait until its printing is settled. */
        const exactCard = () => Boolean(criteria.set && criteria.number);
        let decideBroadening = options.decideBroadening;
        const considerBroadPage = () => {
            if (!decideBroadening) return;
            const qualifying = rankOffers(data, reviews, criteria, false).provisional.filter(row =>
                supportedReview(reviews[row.id]!.result!, criteria, true));
            decideBroadening(!criteria.set || !criteria.number || qualifying.length < 5);
            decideBroadening = undefined;
        };
        const waiters = new Set<() => void>();
        // Set when a worker finds nothing to start, so the others don't look again until something changes.
        let nothingToStart = false;
        const wake = () => { nothingToStart = false; for (const notify of waiters) notify(); waiters.clear(); };
        wakeForTimeLimit = wake;
        const append = (batch: CardSearchResponse) => {
            const prior = seen.size, screened: string[] = [];
            data = batch; all = [...batch.verified, ...batch.candidates];
            for (const listing of reviewCandidates(batch)) if (!seen.has(listing.id)) {
                seen.add(listing.id);
                if (reviews[listing.id]?.unresolvedStage) continue;
                const receipt = options.restored ? options.seed?.[listing.id]?.result : undefined;
                if (!receipt || plausibleIdentity(receipt)) identities.push(listing);
            }
            // Reorder only waiting work when another page arrives. Keep both title groups in price order.
            if (seen.size > prior && criteria.set && criteria.number) {
                identities.splice(0, identities.length, ...prioritizeRawListings(identities, criteria));
            }
            if (seen.size > prior) {
                // A copy with no delivery cost needs a usable item price to become a pick.
                // Its reason is kept with the search's results; it was never checked, so progress doesn't show it.
                const undeliverable = (row: SearchListing) => !looksUpDelivery() || row.total != null ? null
                    : row.price == null || row.price <= 0 ? "eBay gave no price for this listing."
                    : criteria.maxPrice != null && row.price > criteria.maxPrice ? "The item price alone is above your price range." : null;
                identities.splice(0, identities.length, ...identities.filter(row => {
                    if (reviews[row.id]?.result) return !undeliverable(row);
                    const unusable = undeliverable(row), reason = unusable ?? titleNamesOtherCard(row, criteria);
                    if (!reason) return true;
                    reviews[row.id] = { error: reason, screened: true, ...(!unusable && { otherCard: true }), offerChecked: false };
                    if (unusable) undeliverableCount++;
                    else screened.push(row.id);
                    return false;
                }));
                if (undeliverableCount) tellSkipped();
                const first = identities.slice(0, 20);
                console.info("raw-queue", { added: seen.size - prior, first: first.length, priced: first.filter(row => row.total != null).length });
            }
            events.received?.(batch);
            // Another card's title costs no photo check.
            for (const id of screened) events.reviewed(id, reviews[id]!, completed);
            wake();
        };
        append(data); events.phase("reviewing", seen.size);
        signal.addEventListener("abort", wake);
        const producer = (async () => {
            try { if (options.incoming) for await (const batch of options.incoming) { signal.throwIfAborted(); append(batch); } }
            catch (error) { fatal = error; }
            finally { producerDone = true; wake(); }
        })();
        const runGrade = async (row: SearchListing) => {
            active++;
            try { await gradeCopy(row, () => completed); }
            catch (error) { try { failed(row, error, completed); } catch (error) { fatal = error; } }
            finally { active--; wake(); }
        };
        const worker = async () => {
            while (!signal.aborted && !fatal && !reviewLimited && !reviewTimedOut) {
                const grade = exactCard() && !nothingToStart ? nextGrade(checking) : undefined;
                if (grade) { await runGrade(grade); continue; }
                const take = (queue: SearchListing[], ahead: Iterable<SearchListing>) => {
                    if (!queue.length || nothingToStart) return undefined;
                    const waits = exactCard() ? worthWaiting(ahead) : () => false, index = queue.findIndex(row => !waits(row));
                    return index < 0 ? undefined : queue.splice(index, 1)[0];
                };
                const nextCheck = () => assessing < conditionWorkers ? take(conditions, []) : undefined;
                const nextLook = () => take(identities, [...conditions, ...checking]);
                let listing = nextCondition ? nextCheck() : nextLook(), condition = nextCondition && !!listing;
                if (!listing) { listing = nextCondition ? nextLook() : nextCheck(); condition = !nextCondition && !!listing; }
                // Every copy left could only fill up the picks. Enough checked ones are waiting, so they are graded before more are checked.
                const filler = !listing && exactCard() && !checking.size && active === grading.size ? nextGrade() : undefined;
                if (filler) { await runGrade(filler); continue; }
                if (!listing) {
                    nothingToStart = true;
                    if (!active) considerBroadPage();
                    if (producerDone && !active) break;
                    await new Promise<void>(resolve => waiters.add(resolve)); continue;
                }
                nextCondition = !condition; active++;
                if (condition) { assessing++; checking.add(listing); }
                try {
                    if (condition) {
                        if ((!criteria.set || !criteria.number) && groupIdentifiedPrintings(reviews, criteria).length > 1) continue;
                        if (!assessmentStarted) { assessmentStarted = true; events.phase("assessing", seen.size); }
                        await assess([listing], true);
                    }
                    else {
                        const saved = reviews[listing.id]?.result;
                        // Defer expensive first looks until the ordinary queue finishes.
                        if (!saved && criteria.set && criteria.number && irrelevant(listing)) { ceilingSkippedFirstLook.add(listing.id); noteSkip(listing, "look"); tellSkipped(); continue; }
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
                        const terms = report.refreshedTerms;
                        if (terms && terms.shipping == null) {
                            if (terms.shippingDestination !== data.shippingDestination) metrics.changedDestination++;
                            else metrics.missing++;
                        }
                        trackAssessmentOutcome(report); reviews[listing.id] = { result: report };
                        if (report.listingSnapshot) { data = applyListingSnapshot(data, report.listingSnapshot); all = [...data.verified, ...data.candidates]; }
                        events.reviewed(listing.id, reviews[listing.id]!, ++completed);
                        if ((criteria.set && criteria.number || groupIdentifiedPrintings(reviews, criteria).length <= 1))
                        {
                            conditions.push(...(gradesCopies() ? [] : awaitingDelivery([listing])), ...rankOffers({ ...data, verified: [], candidates: [listing] }, reviews, criteria, false).provisional); conditions.sort(byPromise);
                        }
                    }
                } catch (error) { try { failed(listing, error, completed); } catch (error) { fatal = error; } }
                finally {
                    active--;
                    if (condition) { assessing--; checking.delete(listing); }
                    // On a crowded or misleading focused page, open broad discovery after
                    // the first BROADEN_AFTER first looks, while review is still running.
                    if (!reviewLimited && !reviewTimedOut && !fatal && completed >= BROADEN_AFTER) considerBroadPage();
                    wake();
                }
            }
        };
        try { await Promise.all(Array.from({ length: workers }, worker)); decideBroadening?.(false); await producer; signal.throwIfAborted(); if (fatal) throw fatal; if (!reviewLimited && !reviewTimedOut) for (const row of identities) unopened.add(row.id); }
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
    /** Grade every copy that could still change the picks, and return the graded ones. Only those are compared.
     * A photo check refused for money doesn't end the grading: it was refused at its highest possible cost, and a grade may still fit.
     * The spending record refuses what doesn't, and the first refused grade is the last. */
    const finishGrades = async (): Promise<SearchListing[]> => {
        if (gradesCopies() && !reviewTimedOut) {
            recordAll();
            const running = new Set<Promise<void>>();
            let failure: unknown, started = false;
            for (;;) {
                const row = failure || signal.aborted ? undefined : nextGrade();
                if (row) {
                    if (!started) { started = true; events.phase("assessing", waitingGrades().length); }
                    const run = gradeCopy(row, () => rivals.size).catch(error => { try { failed(row, error, rivals.size); } catch (fatal) { failure ??= fatal; } })
                        .finally(() => { running.delete(run); });
                    running.add(run);
                } else if (running.size) await Promise.race(running);
                else break;
            }
            signal.throwIfAborted();
            if (failure) throw failure;
        }
        return all.filter(row => rivals.has(row.id)).sort(byLowestCost);
    };
    /** Full checks for copies whose printing was settled late, a batch at a time, so that the first grades can spare the rest. */
    const assessAndGrade = async (rows: SearchListing[]) => {
        if (!gradesCopies()) return assess(rows);
        const queue = [...rows].sort(byPromise);
        while (queue.length) { await assess(queue.splice(0, conditionWorkers)); await finishGrades(); }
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
    if (!graded && options.reviewTimeMs !== undefined) {
        timer = setTimeout(() => { reviewTimedOut = true; wakeForTimeLimit(); }, options.reviewTimeMs);
        timer.unref?.();
    }
    try {
        signal.throwIfAborted();
        if (graded) return await gradedFlow();
        if (!options.selected) {
            const queue = reviewCandidates(data);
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
            if (!selected) return groups.length ? outcome("needs-selection", "Choose the printing you want. Condition analysis will continue for that version.", groups)
                : outcome("no-eligible", "The inspected photos did not establish a matching printing. No deal was selected. Try adding the set or card number.");
            // Groups are provisional, so copies triage could not place keep their
            // full assessment. Copies triage placed in another printing's group
            // are left out: in a Shining Magikarp test all 274 such copies were
            // confirmed as the other printing, at a cent per full review.
            const elsewhere = new Set(groups.filter(group => group.key !== selected.key).flatMap(group => group.listingIds));
            const plausible = rankOffers(data, reviews, criteria, false).provisional;
            criteria = selected.criteria;
            recordAll();
            const pending = [...plausible, ...awaitingDelivery(all)].filter(listing =>
                reviews[listing.id]?.result?.identityAnalysis !== "full-photo-assessment" && !elsewhere.has(listing.id));
            selectedCandidates = new Set([...selected.listingIds, ...pending.map(listing => listing.id)]);
            events.resolved(selected);
            // Reconcile saved independent observations against the selected version.
            // The server reuses the identity receipt; choosing a version is not a
            // reason to purchase another image reading.
            await identify(all.filter(listing => selected.listingIds.includes(listing.id) &&
                reviews[listing.id]?.result?.identityAnalysis === "full-photo-assessment"), true);
            await assessAndGrade(gradesCopies() ? pending.filter(listing => reviews[listing.id]?.result?.refreshedTerms?.total !== null) : pending);
        }
        const noConditionMatch = "The reviewed listings did not meet your condition and photo-evidence requirements.";
        const refreshed = new Set<string>();
        let comparable: SearchListing[] = [], dropped = 0;
        for (;;) {
            await lookUpDelivery();
            signal.throwIfAborted();
            // First looks that waited for those grades, unless the grades settled them.
            if (unopened.size) {
                await finishGrades();
                const waited = all.filter(listing => unopened.has(listing.id)), wanted = waited.filter(listing => !irrelevant(listing));
                unopened.clear();
                for (const listing of waited) if (irrelevant(listing)) { ceilingSkippedFirstLook.add(listing.id); noteSkip(listing, "look"); }
                tellSkipped();
                if (wanted.length) { await identify(wanted.sort(byPromise)); signal.throwIfAborted(); all = [...data.verified, ...data.candidates]; recordAll(); continue; }
            }
            // Copies left unopened because of one that is gone now get their look after all.
            const again = dropped ? all.filter(listing => ceilingSkippedFirstLook.has(listing.id) && !irrelevant(listing)) : [];
            if (again.length) {
                again.forEach(listing => { ceilingSkippedFirstLook.delete(listing.id); noteStep(listing, { skip: undefined }); });
                tellSkipped();
                await identify(again.sort(byPromise));
                signal.throwIfAborted();
                all = [...data.verified, ...data.candidates];
            }
            const finalists = rankOffers(data, reviews, criteria, false).provisional.filter(listing => !selectedCandidates || selectedCandidates.has(listing.id));
            await assessAndGrade(finalists);
            const regraded = await finishGrades();
            if (gradesCopies()) console.info("strong-grades", { graded: rivals.size, noGrade: gradeTried.size - [...gradeTried].filter(id => rivals.has(id)).length, notNeeded: ungraded.size, limited: gradesLimited, dropped });
            if (!dropped && !finalists.length && !regraded.length) {
                const checkedCondition = Object.values(reviews).some(entry => entry.result?.reviewStage === "condition");
                return outcome("no-eligible", checkedCondition ? noConditionMatch : "No matching listing could advance to condition assessment.");
            }
            // A benchmark's deadline bounds admission only. Slow offer checks and ranking must
            // not report lost photo coverage once all reviews have finished.
            if (timer) clearTimeout(timer);
            signal.throwIfAborted();
            // The first grades only stand in when no strong grade came back.
            const assessed = (regraded.length ? regraded : finalists).filter(listing => {
                const review = reviews[listing.id]?.result;
                return review && supportedReview(review, criteria, true);
            });
            if (!dropped && !assessed.length) return outcome("no-eligible", noConditionMatch);
            const unchecked = assessed.filter(listing => !refreshed.has(listing.id));
            events.phase("refreshing", unchecked.length);
            await refresh(unchecked);
            unchecked.forEach(listing => refreshed.add(listing.id));
            comparable = currentOffers(assessed);
            // A graded copy that turns out to be another card, or is gone, no longer settles the dearer ones left alone because of it.
            const kept = new Set(comparable.map(listing => listing.id));
            const lost = unchecked.filter(listing => rivals.has(listing.id) && !kept.has(listing.id));
            if (!lost.length || reviewTimedOut) break;
            dropped += lost.length;
            recordAll();
        }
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
        const unchecked = new Set([...failedListings, ...unusableAssessments]).size;
        return outcome(data.partialReason || unchecked ? "partial" : "complete",
            unchecked ? `${unchecked} listing${unchecked === 1 ? "" : "s"} had no usable photo check and ${unchecked === 1 ? "was" : "were"} left out. These deals compare the rest.`
                : data.partialReason === "ebay-rate-limited" ? "eBay limited the search before all pages loaded. These deals compare the listings received."
                : data.partialReason ? "The search is incomplete. These deals compare the completed reviews." : "");
    } catch (error) {
        signal.throwIfAborted();
        if (error instanceof SearchRequestFailure && error.scope === "limit")
            return { status: "limited", note: error.message, groups: [], criteria, reviews, evaluation: null };
        return outcome("partial", `${error instanceof Error ? error.message : "Analysis could not finish."} Completed reviews are retained. Retry to continue.`);
    } finally { if (timer) clearTimeout(timer); }
}
