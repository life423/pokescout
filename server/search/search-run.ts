import { auditSearch, beginAudit, type RunMetrics } from "../db/search-audit.ts";
import { referenceForChoice } from "../db/catalog-images.ts";
import { SpendingLeaseError } from "../lib/spending-lease.ts";
import { readSellerPage, recoverFinalistQuote } from "../ebay/listings.ts";
import { configuredShippingZip, shippingSource } from "../ebay/shipping-destination.ts";
import { activeSellerPrivacy } from "../ebay/seller-privacy.ts";
import type { CardSearchRequest, CardSearchResponse } from "../../shared/card-search.ts";
import { applyListingSnapshot, groupIdentifiedPrintings, type PrintingGroup, type ReviewEntry, type RunPosition, type SearchRunEvent, type WorkflowOutcome, type WorkflowPhase } from "../../shared/search-pipeline.ts";
import type { DealEvaluation } from "../../shared/deals.ts";
import { SearchRequestFailure } from "../../shared/search-failure.ts";
import { EbayAuthenticationError, ebayRateLimited, rateLimitMessage } from "../ebay/api.ts";
import { ebayBudgetFailure } from "../ebay/daily-budget.ts";
import { searchCapReached } from "../ebay/search-budget.ts";
import { StorageUnavailableError } from "../storage/config.ts";
import { aiSpendingFailure, SearchCostLimitError } from "../ai/spending.ts";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { costsBooked, recordStep, startSearchTiming } from "../lib/search-timing.ts";
import { parseCardSearch, searchCards, SearchInputError } from "./card-search.ts";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { recordingEnabled, replayMode, replaySpeed, ReplayBlockedError, type ReplayMode } from "../lib/dev-replay.ts";
import { benchmarkEvidence, localBenchmarkEvidence, type BenchmarkEvidence } from "./benchmark-evidence.ts";
import { searchRecordings, type RecordedJob, type SearchRecording, type SearchRecordings } from "./search-recordings.ts";
import { currentTerms, reviewListing, refreshListingOffer, ListingReviewError, CONDITION_PHOTO_LIMIT } from "./listing-review.ts";
import { createRoom } from "../lib/concurrency.ts";
import { evaluateCurrentDeals } from "./deal-evaluation.ts";
import { gradeStrongly } from "./strong-grade.ts";
import { saveAskingPrices } from "./asking-prices.ts";
import { admitSearchReview, loadSearchInventory, saveSearchInventory, saveSearchWorkPlan } from "./search-work-plan.ts";
import { selectGradedOffers } from "./graded/run.ts";
import { recentSales } from "./recent-sales.ts";
import { recordFindPrices } from "./final-prices.ts";
import type { QuoteWriter } from "../value/flow-quote.ts";
import { runDealWorkflow, SEARCH_REVIEW_WORKERS, type WorkflowServices } from "./deal-workflow.ts";

// The server runs the whole search: eBay retrieval, every AI review, the
// queue, ranking and cost tracking. A run belongs to its search, not to the
// browser connection, so a refresh or a closed tab does not stop it. The
// browser watches one event stream and may stop the run on request.

const KEEP_FINISHED_MS = 60 * 60_000;
let workingRuns = 0;
/** Runs still working in this process; the development runner waits for none before restarting. */
export const activeSearchRuns = () => workingRuns;

interface Run {
    benchmark?: BenchmarkEvidence;
    revision?: Promise<number>;
    metrics: RunMetrics;
    searchId: string;
    /** Tells this run apart from a later continuation of the same search. */
    key: string;
    events: SearchRunEvent[];
    listeners: Set<(event: SearchRunEvent) => void>;
    controller: AbortController;
    finished: Promise<void>;
    done: boolean;
    /** Only an original, prepared Buy now run may have duplicate viewers. */
    preparedDestination?: string | null;
    /** What a new search asked for and where it delivers, so the same request can join it while it works. */
    asked?: string;
    data?: CardSearchResponse;
    criteria?: CardSearchRequest;
    reviews: Record<string, ReviewEntry>;
    groups: PrintingGroup[];
    /** Milliseconds from the run's start to each event, for development recordings. */
    times: number[];
    startedAt: number;
    /** What eBay returned, kept while recording. */
    retrieved?: { batches: CardSearchResponse[]; result?: CardSearchResponse };
    /** The recording this run replays (development replay only). */
    replaySource?: SearchRecording;
}

/** The same card, filters and delivery ZIP give the same text. Details that can't be read never match. */
function askedFor(criteria: unknown): string | undefined {
    try { return JSON.stringify([parseCardSearch(criteria), configuredShippingZip()]); } catch { return undefined; }
}

/** A new search retrieves listings; a continuation reuses the search's saved state. */
export type SearchRunJob =
    | { kind: "new"; criteria: unknown; prepared?: boolean }
    | { kind: "continue"; selected?: string };

export interface SearchRunDependencies {
    search: typeof searchCards;
    review: typeof reviewListing;
    admit: typeof admitSearchReview;
    refresh: typeof refreshListingOffer;
    compare: typeof evaluateCurrentDeals;
    regrade: typeof gradeStrongly;
    graded: typeof selectGradedOffers;
    inventory: typeof loadSearchInventory;
    asks: typeof saveAskingPrices;
    sales: typeof recentSales;
    saveQuotes?: QuoteWriter;
    workers?: number;
    /** Internal benchmark dependency only. Never accept a window from a request. */
    reviewTimeMs?: number;
    /** Development recordings; null turns recording and replay sources off. */
    recordings?: SearchRecordings | null;
    replay?: () => ReplayMode;
    record?: () => boolean;
    speed?: () => number;
    /** Told once about each run that ended with an outcome. */
    finished?: (searchId: string, data: CardSearchResponse, outcome: WorkflowOutcome) => void;
    /** Told once about each run that ended without one, unless the person stopped it. */
    failed?: (searchId: string, criteria: CardSearchRequest, reason: string) => void;
}
const defaults: SearchRunDependencies = { search: searchCards, review: reviewListing, admit: admitSearchReview, refresh: refreshListingOffer,
    compare: evaluateCurrentDeals, regrade: gradeStrongly, graded: selectGradedOffers, inventory: loadSearchInventory, asks: saveAskingPrices, sales: recentSales, workers: SEARCH_REVIEW_WORKERS,
    recordings: searchRecordings, replay: () => replayMode(), record: () => recordingEnabled(), speed: () => replaySpeed() };

/** Photos that full checks may hold in memory at once, over all searches. Each is about half a megabyte and is held
 * twice while its check waits. One search rarely needs this many; two large ones at once ended the 1 GiB hosted
 * app on December 23. scripts/search-bench.ts --at-once 2 measures the peak. */
const photoRoom = createRoom(240);

/** The user-facing reason a review stopped, and whether it stops only that listing or the whole search. */
// A deployment may briefly pause all dispatch. No individual offer failed
// verification, so keep the run resumable with its original budget.
function pausedSearch() {
    return new SearchRequestFailure("Live checks are paused. Resume this search in a moment.", "search");
}
export function reviewFailure(error: unknown): SearchRequestFailure {
    if (error instanceof SpendingLeaseError) return pausedSearch();
    if (error instanceof SearchRequestFailure) return error;
    const guard = aiSpendingFailure(error), budget = ebayBudgetFailure(error);
    if (guard instanceof SearchCostLimitError) return new SearchRequestFailure("The photo review budget has been reached.", "limit");
    if (searchCapReached(error)) return new SearchRequestFailure(budget!.message, "limit");
    const message = error instanceof SearchInputError ? error.message : ebayRateLimited(error) ? rateLimitMessage
        : guard ? "Photo checks are paused by the app’s spending controls. Your search results are unchanged."
        : budget ? budget.message : error instanceof ListingReviewError ? error.message
        : error instanceof StorageUnavailableError ? "Saved evidence could not be read safely. Completed reviews are retained."
        : "This listing could not be reviewed. Other listings can continue.";
    const searchWide = guard ? (guard.scope ?? "search") === "search"
        : ebayRateLimited(error) || Boolean(budget) || error instanceof StorageUnavailableError || error instanceof EbayAuthenticationError;
    return new SearchRequestFailure(message, searchWide ? "search" : "listing");
}
function offerFailure(error: unknown): SearchRequestFailure {
    if (error instanceof SpendingLeaseError) return pausedSearch();
    const budget = ebayBudgetFailure(error);
    if (searchCapReached(error)) return new SearchRequestFailure(budget!.message, "limit");
    const message = error instanceof SearchInputError ? error.message : ebayRateLimited(error) ? rateLimitMessage : budget ? budget.message
        : "Could not confirm the current listing price and availability.";
    return new SearchRequestFailure(message, ebayRateLimited(error) || budget || error instanceof StorageUnavailableError || error instanceof EbayAuthenticationError ? "search" : "listing");
}
function comparisonFailure(error: unknown): Error {
    if (error instanceof SpendingLeaseError) return pausedSearch();
    if (aiSpendingFailure(error) instanceof SearchCostLimitError) return new SearchRequestFailure("The remaining search budget could not cover the final comparison.", "limit");
    return new Error(aiSpendingFailure(error) ? "Analysis is paused by the app’s spending controls. Your saved results are retained."
        : "The deal comparison could not finish. Your reviewed listings remain available.");
}
/** An eBay read the search can do without. A failed one gives nothing, so it cannot turn a missing delivery cost into zero.
 * With `evenRefused`, a refusal by eBay gives nothing too: the search still finishes with the picks it has. */
export async function optionalLookup<T>(signal: AbortSignal, read: () => Promise<T>, evenRefused = false): Promise<T | null> {
    try {
        return await read();
    } catch (error) {
        signal.throwIfAborted();
        if (error instanceof SpendingLeaseError || error instanceof StorageUnavailableError || ebayBudgetFailure(error)?.reason === "ACCOUNTING" ||
            !evenRefused && (error instanceof EbayAuthenticationError || ebayRateLimited(error))) throw offerFailure(error);
        return null;
    }
}
const rethrow = (wrap: (error: unknown) => Error) => (error: unknown): never => { throw wrap(error); };

export function createSearchRuns(dependencies: Partial<SearchRunDependencies> = {}, shutdownSignal?: AbortSignal) {
    const deps = { ...defaults, ...dependencies };
    const runs = new Map<string, Run>();

    function services(searchId: string, restored: boolean): WorkflowServices {
        return {
            ...(deps.replay!() === "off" && {
                recover: (id: string, fingerprint: string, signal: AbortSignal) => optionalLookup(signal, async () => {
                    const detail = await recoverFinalistQuote(id, fingerprint, signal);
                    return detail ? currentTerms(detail, new Date().toISOString(), configuredShippingZip()) : null;
                }),
                sellerPage: (id: string, fingerprint: string, signal: AbortSignal) => optionalLookup(signal, async () =>
                    (await readSellerPage(id, fingerprint, signal, true))?.details ?? null, true),
            }),
            graded: (_data, emit, signal) => deps.graded(searchId, emit, signal),
            review: async (listing, criteria, mode, signal, receiptOnly) => {
                const body = { listingId: listing.id, searchId, criteria, mode };
                try {
                    const start = performance.now();
                    await deps.admit(body, signal, restored && !receiptOnly);
                    const admitted = performance.now();
                    recordStep(searchId, "admission", admitted - start);
                    try {
                        const review = () => { signal.throwIfAborted(); return deps.review(body, signal, { receiptOnly }); };
                        // Every raw full check keeps its photos in memory until the answer comes.
                        return await (mode === "deep" ? photoRoom(Math.min(CONDITION_PHOTO_LIMIT, listing.images?.length ?? 1), review) : review());
                    }
                    finally { recordStep(searchId, "review", performance.now() - admitted); }
                }
                catch (error) { signal.throwIfAborted(); throw reviewFailure(error); }
            },
            refresh: (listing, criteria, signal) => deps.refresh({ listingId: listing.id, searchId, criteria }, signal)
                .catch(error => { signal.throwIfAborted(); return rethrow(offerFailure)(error); }),
            // Both full-size photos stay in memory while the grade runs.
            regrade: (listing, signal) => photoRoom(2, () => deps.regrade(searchId, listing.id, signal))
                .catch(error => { signal.throwIfAborted(); throw reviewFailure(error); }),
            compare: async (criteria, listingIds, signal) => {
                if (!listingIds.length) return null;
                const compare = () => deps.compare({ searchId, criteria, listingIds }, signal);
                const benchmark = benchmarkEvidence();
                return (benchmark ? benchmark.compare(compare) : compare()).catch(error => { signal.throwIfAborted(); return rethrow(comparisonFailure)(error); });
            },
        };
    }

    /** Batches arrive while reviews already run on the first page. */
    function retrieve(criteria: unknown, searchId: string, signal: AbortSignal, search: typeof searchCards = deps.search, shouldBroaden?: () => Promise<boolean>) {
        const queue: CardSearchResponse[] = [];
        let finished = false, failure: unknown, wake = () => {};
        const retrieval = search(criteria, signal, async batch => { queue.push(batch); wake(); }, { searchId, shouldBroaden })
            .then(result => { queue.push(result); }, error => { failure = error; })
            .finally(() => { finished = true; wake(); });
        const next = async () => {
            while (!queue.length && !finished) await new Promise<void>(resolve => { wake = resolve; });
            return queue.shift();
        };
        return { next, retrieval, failure: () => failure };
    }

    function emit(run: Run, event: SearchRunEvent) {
        run.benchmark?.event(event);
        if (event.type === "batch") run.data = event.data;
        if (event.type === "resolved") run.criteria = event.group.criteria;
        if (event.type === "reviewed") {
            run.reviews = { ...run.reviews, [event.listingId]: event.entry };
            const snapshot = event.entry.result?.listingSnapshot;
            if (snapshot && run.data) run.data = applyListingSnapshot(run.data, snapshot);
        }
        if (event.type === "outcome") { run.reviews = event.outcome.reviews; run.criteria = event.outcome.criteria; run.groups = event.outcome.groups; }
        run.events.push(event);
        run.times.push(Math.round(performance.now() - run.startedAt));
        for (const listener of run.listeners) listener(event);
    }

    /** Development replay: the recording's listings stand in for eBay; the rest of the search runs as usual. */
    function recordedRetrieval(recording: SearchRecording): typeof searchCards {
        return async (criteria, signal, onBatch) => {
            const request = criteria as CardSearchRequest, { batches, result } = recording.retrieval;
            for (const batch of batches) {
                signal?.throwIfAborted();
                await saveSearchWorkPlan(batch, request, true);
                await saveSearchInventory(batch);
                await onBatch?.(batch);
            }
            await saveSearchWorkPlan(result, request, Boolean(onBatch));
            await saveSearchInventory(result);
            return result;
        };
    }
    /** Re-streams recorded events at the recorded pace (sped up), as the original run streamed them. */
    async function play(run: Run, recording: SearchRecording, job: RecordedJob, signal: AbortSignal) {
        const segment = recording.segments.find(item => item.job.kind === job.kind && (job.kind === "new" || job.selected === (item.job as typeof job).selected));
        if (recording.imported) throw new SearchInputError("This search was rebuilt from saved listings, so it has no recorded events. Replay it in pipeline mode: npm run search:replay -- pipeline.");
        if (!segment) throw new SearchInputError("This replay has no recorded run for that choice. Pick the printing chosen when the search was recorded.");
        const speed = deps.speed!();
        let previous = 0;
        for (const { t, event } of segment.events) {
            const wait = speed > 0 ? Math.min((t - previous) / speed, 5_000) : 0;
            previous = t;
            if (wait >= 1) await delay(wait, undefined, { signal });
            signal.throwIfAborted();
            emit(run, event);
        }
    }
    async function recordingFor(criteria: unknown, searchId: string) {
        const recording = await deps.recordings?.find(criteria, searchId);
        if (recording) return recording;
        const saved = (await deps.recordings?.list() ?? []).slice(0, 8).map(item => item.label);
        throw new SearchInputError(`Replay mode found no recording of this search, so nothing was sent to eBay. ${saved.length
            ? `Recorded searches: ${[...new Set(saved)].join("; ")}.` : "Run searches with replay off to record them."}`);
    }

    /** Beside the search, never in its way: the usual price of a slab once a checked copy settles its exact printing. */
    function lookUpSales(run: Run, listingId: string | undefined, signal: AbortSignal) {
        const review = listingId ? run.reviews[listingId]?.result : undefined;
        if (!review || !run.criteria) return false;
        // Capture the reviewed offer before the asynchronous lookup. The leader can change.
        const salesSource = listingId && review.listingId === listingId && review.sourceFingerprint
            ? { searchId: run.searchId, listingId, sourceFingerprint: review.sourceFingerprint } : undefined;
        void deps.sales(run.criteria, review, signal).catch(error => {
            if (!signal.aborted) console.warn("Recent sales not shown", { searchId: run.searchId, error: error instanceof Error ? error.message : "UnknownError" });
            return null;
        }).then(sales => {
            // The outcome is always a run's last event.
            if (!run.done && !signal.aborted && run.events.at(-1)?.type !== "outcome") emit(run, { type: "sales", sales, ...(salesSource && { salesSource }) });
        });
        return true;
    }

    async function execute(run: Run, job: SearchRunJob) {
        const signal = run.controller.signal;
        let incoming: AsyncIterable<CardSearchResponse> | undefined, retrieval: Promise<void> | undefined;
        let selected: PrintingGroup | undefined;
        let restored = false, salesAsked = false;
        let decideBroadening: ((needed: boolean) => void) | undefined;
        const replay = deps.replay!();
        const version = process.env.POKESCOUT_VERSION;
        const build = version && /^[a-f0-9]{7,64}$/i.test(version) ? version.slice(0, 7) : undefined;
        if (replay === "events") {
            const recording = job.kind === "new" ? await recordingFor(job.criteria, run.searchId) : run.replaySource;
            if (!recording) throw new SearchInputError("This search has expired. Run it again.");
            run.replaySource = recording;
            await play(run, recording, job.kind === "new" ? { kind: "new" } : { kind: "continue", ...(job.selected !== undefined && { selected: job.selected }) }, signal);
            return;
        }
        if (job.kind === "new") {
            let search = deps.search;
            if (replay === "pipeline") search = recordedRetrieval(run.replaySource = await recordingFor(job.criteria, run.searchId));
            else if (run.retrieved) {
                const kept = run.retrieved;
                search = (criteria, signal, onBatch, options) => deps.search(criteria, signal,
                    async batch => { kept.batches.push(batch); await onBatch?.(batch); }, options).then(result => { kept.result = result; return result; });
            }
            // The browser sends blank price fields as strings. Use the same
            // normalized bounds for discovery, scheduling and streamed results.
            const criteria = parseCardSearch(job.criteria);
            run.criteria = criteria;
            if (job.prepared) run.preparedDestination = configuredShippingZip();
            const raw = job.criteria as Record<string, unknown>;
            console.info("search-start", { build: build ?? "dev", minType: typeof raw.minPrice, maxType: typeof raw.maxPrice,
                minimum: criteria.minPrice, maximum: criteria.maxPrice, zipSet: !!configuredShippingZip(), zipSource: shippingSource() });
            const editionPage = criteria.edition === "first-edition" && criteria.grader === "raw" && replay === "off"
                ? new Promise<boolean>(resolve => { decideBroadening = resolve; }) : undefined;
            const source = retrieve(criteria, run.searchId, signal, search, editionPage && (() => editionPage));
            retrieval = source.retrieval;
            const first = await source.next();
            if (!first) throw source.failure() ?? new Error("The search returned no result.");
            run.criteria = criteria;
            emit(run, { type: "batch", data: first, criteria: run.criteria });
            incoming = (async function* () {
                for (let batch = await source.next(); batch; batch = await source.next()) yield batch;
                // Earlier pages stay usable when a later page fails.
                if (source.failure() && !signal.aborted) console.error("Listing retrieval stopped early", { searchId: run.searchId });
            })();
        } else {
            if (!run.data || !run.criteria || run.criteria.grader === "raw") {
                const saved = await deps.inventory(run.searchId, run.criteria).catch(error => {
                    if (error instanceof SearchInputError || error instanceof StorageUnavailableError) throw error;
                    throw new SearchInputError("This search has expired. Run it again.");
                });
                if (saved.criteria.grader === "raw") {
                    if (!("seed" in saved) || !saved.seed) throw new SearchInputError("This search cannot safely resume without its completed photo checks.");
                    run.reviews = saved.seed;
                    run.groups = groupIdentifiedPrintings(run.reviews, saved.criteria);
                    restored = true;
                }
                run.data = saved.data; run.criteria = saved.criteria;
            }
            if (run.criteria.grader === "raw" && (run.data.shippingDestination ?? null) !== configuredShippingZip())
                throw new SearchInputError("Your delivery destination changed. Search again for current prices.");
            // A watcher that reattaches after a refresh starts from these listings.
            emit(run, { type: "batch", data: run.data, criteria: run.criteria });
            if (restored) {
                let completed = 0;
                for (const [listingId, entry] of Object.entries(run.reviews)) {
                    if (entry.result) completed++;
                    emit(run, { type: "reviewed", listingId, entry, completed });
                }
            }
            selected = job.selected ? run.groups.find(group => group.key === job.selected) : undefined;
            if (job.selected && !selected) throw new SearchInputError("Choose one of the printings found in this search.");
        }
        const events = {
            phase: (phase: WorkflowPhase, total: number) => emit(run, { type: "phase", phase, total }),
            started: (listingId: string) => emit(run, { type: "started", listingId }),
            reviewed: (listingId: string, entry: ReviewEntry, completed: number) => emit(run, { type: "reviewed", listingId, entry, completed }),
            resolved: (group: PrintingGroup) => emit(run, { type: "resolved", group: { ...group,
                card: referenceForChoice(group.card, group.criteria.edition, group.criteria.finish) } }),
            received: (data: CardSearchResponse) => { if (data !== run.data) emit(run, { type: "batch", data, criteria: run.criteria! }); },
            skipped: (looks: number, checks: number) => emit(run, { type: "skipped", looks, checks }),
            preview: (evaluation: DealEvaluation | null) => {
                emit(run, { type: "preview", evaluation });
                if (!salesAsked && run.criteria?.grader !== "raw") salesAsked = lookUpSales(run, evaluation?.recommendations[0]?.listingId, signal);
            },
        };
        const outcome: WorkflowOutcome = await runDealWorkflow(run.data!, run.criteria!, services(run.searchId, restored), events, signal,
            { seed: run.reviews, restored, selected, incoming, decideBroadening, workers: deps.workers, reviewTimeMs: deps.reviewTimeMs, gradeSteps: run.metrics.gradeSteps, audit(slots, skipped, timedOut, limited, lookedUp) {
                Object.assign(run.metrics, { slots, skipped, timedOut, limited, lookedUp });
                run.benchmark?.record("review-limits", () => ({ slots, skipped, timedOut, limited }));
            } }).finally(() => decideBroadening?.(false));
        await retrieval;
        if (build) outcome.build = build;
        emit(run, { type: "outcome", outcome });
    }

    function outcomeStatus(run: Run) {
        const last = run.events.at(-1);
        return last?.type === "outcome" ? last.outcome.status : last?.type ?? "interrupted";
    }

    function failureMessage(error: unknown, receivedListings: boolean) {
        if (error instanceof SpendingLeaseError) return "Live searches are paused because the server could not secure the spending lock. Try again after the server is ready.";
        if (error instanceof SearchInputError || error instanceof SearchRequestFailure) return error.message;
        const budget = ebayBudgetFailure(error);
        return ebayRateLimited(error) ? "eBay is temporarily limiting listing searches. Try again later."
            : budget ? budget.message : error instanceof EbayAuthenticationError ? "eBay search is not connected. Check the app’s eBay application credentials."
            : error instanceof StorageUnavailableError ? "Saved storage is unavailable. Search has stopped to protect your request history."
            : aiSpendingFailure(error) ? "Photo checks are paused by the app’s spending controls. Your search results are unchanged."
            : error instanceof ReplayBlockedError ? error.message
            : !receivedListings ? "The search stopped before any listings arrived. Try the search again."
            : "The search could not finish. Completed checks are retained; continue to retry.";
    }

    /** Development only: saves what a finished run retrieved and streamed, so it can be replayed without eBay. */
    async function keep(recordings: SearchRecordings, run: Run, job: SearchRunJob) {
        const segment = { job: (job.kind === "new" ? { kind: "new" } : { kind: "continue", ...(job.selected !== undefined && { selected: job.selected }) }) as RecordedJob,
            events: run.events.map((event, index) => ({ t: run.times[index] ?? 0, event })) };
        if (job.kind === "continue") return recordings.append(run.searchId, segment);
        const result = run.retrieved?.result;
        if (result && run.criteria) await recordings.save(run.searchId, parseCardSearch(job.criteria), { batches: run.retrieved!.batches, result }, segment);
    }

    return {
        /** Start a search or continue one, if it is still `wanted` once the way is clear. Duplicate continue requests share the active run. */
        async start(searchId: string, job: SearchRunJob, wanted = () => true): Promise<void> {
            let previous = runs.get(searchId);
            // One that was just stopped is over: going on starts it again once it has ended.
            while (previous && !previous.done) {
                if (job.kind === "continue" && !previous.controller.signal.aborted) return;
                previous.controller.abort(); await previous.finished;
                previous = runs.get(searchId);
            }
            // Stop can be pressed again during that wait. From here to the new run nothing else gets a turn.
            if (!wanted()) return;
            const controller = new AbortController();
            const stop = () => controller.abort();
            shutdownSignal?.addEventListener("abort", stop, { once: true });
            const run: Run = { searchId, key: randomUUID(), metrics: { gradeSteps: new Map(previous?.metrics.gradeSteps) }, events: [], listeners: new Set(), controller, finished: Promise.resolve(), done: false,
                data: previous?.data, criteria: previous?.criteria, reviews: previous?.reviews ?? {}, groups: previous?.groups ?? [],
                times: [], startedAt: performance.now(), revision: deps.replay!() === "off" ? beginAudit() : undefined, replaySource: previous?.replaySource };
            if (job.kind === "new") run.asked = askedFor(job.criteria);
            const recording = deps.recordings && deps.record!() ? deps.recordings : null;
            if (recording && job.kind === "new") run.retrieved = { batches: [] };
            if (process.env.POKESCOUT_BENCHMARK_EVIDENCE === "1") {
                const criteria = job.kind === "new" ? job.criteria as CardSearchRequest | null : run.criteria;
                if (criteria && (criteria.grader ?? "raw") === "raw") {
                    run.benchmark = localBenchmarkEvidence(searchId, job.kind, deps.replay!());
                    run.benchmark?.record("request", () => ({ criteria, parent: job.kind === "continue" ? previous?.benchmark?.segment ?? null : null }));
                }
            }
            runs.set(searchId, run);
            workingRuns++;
            const finishTiming = startSearchTiming(searchId);
            const work = () => withAiUsageContext(deps.reviewTimeMs === undefined ? { searchId, buyNow: true } :
                { searchId, learning: true, rawSearch: true }, () => execute(run, job));
            run.finished = withProviderContext({ browseMode: "interactive-card-search", searchId, feature: "find" }, () => run.benchmark ? run.benchmark.run(work) : work()).then(
                () => {},
                error => {
                    if (controller.signal.aborted) emit(run, { type: "stopped" });
                    else {
                        console.error("Search run failed", { searchId, name: error instanceof Error ? error.name : "UnknownError" });
                        emit(run, { type: "error", message: failureMessage(error, !!run.data) });
                    }
                }).finally(async () => {
                await costsBooked(searchId);
                Object.assign(run.metrics, finishTiming(run.events, run.times));
                if (!run.replaySource) console.info("search-timing-ms", JSON.stringify({ searchId, status: outcomeStatus(run), ...run.metrics.timing, spend: run.metrics.spend?.byCall }));
                run.done = true; run.listeners.clear(); workingRuns--;
                if (!run.replaySource) void auditSearch(run).catch(() => {});
                const last = run.events.at(-1);
                if (last?.type === "outcome" && run.data && !run.replaySource) deps.finished?.(searchId, run.data, last.outcome);
                const reason = last?.type === "error" ? last.message : last?.type === "stopped" && shutdownSignal?.aborted ? "The app was updated while this search was running." : null;
                // One that already had an answer keeps it.
                if (reason && run.criteria && !run.replaySource && previous?.events.at(-1)?.type !== "outcome") deps.failed?.(searchId, run.criteria, reason);
                // However the search ended, its checked copies are real asking prices. A stopped one checked too few.
                if (!run.replaySource && deps.replay!() === "off" && last?.type === "outcome" && run.data) {
                    recordFindPrices(run.data, last.outcome, run.events, deps.saveQuotes);
                    void deps.asks(searchId, last.outcome, run.data).catch(() => console.error("The day's asking prices weren't saved"));
                }
                if (recording) void keep(recording, run, job).catch(() => console.warn("This search could not be recorded for replay.", { searchId }));
                shutdownSignal?.removeEventListener("abort", stop);
                setTimeout(() => { if (runs.get(searchId) === run) runs.delete(searchId); }, KEEP_FINISHED_MS).unref?.();
                return run.benchmark?.finish();
            });
        },
        async redactSellers(searchId: string) {
            const run = runs.get(searchId);
            if (run) await activeSellerPrivacy.redactLive([run.events, run.data, run.reviews, run.groups]);
        },
        /** Searches still working on exactly this request and delivery ZIP. */
        working(criteria: unknown): string[] {
            const asked = askedFor(criteria);
            return asked === undefined ? [] : [...runs.values()].filter(run => run.asked === asked && !run.done && !run.controller.signal.aborted).map(run => run.searchId);
        },
        /** Check again at attachment, after the asynchronous privacy read.
         * A continuation can replace a finished run under the same ID. */
        async prepareDuplicateWatch(searchId: string) {
            const original = runs.get(searchId);
            if (!original || original.preparedDestination === undefined ||
                original.preparedDestination !== configuredShippingZip()) return null;
            await this.redactSellers(searchId);
            return () => runs.get(searchId) === original && !original.controller.signal.aborted && this.replayable(searchId);
        },
        /** Whether this place is in the run the search still holds, working or finished. */
        holds(searchId: string, from: RunPosition) {
            const run = runs.get(searchId);
            return Boolean(run && run.key === from.run && from.after <= run.events.length);
        },
        /** Where a follower that has seen every event so far would pick up again. */
        position(searchId: string): RunPosition | null {
            const run = runs.get(searchId);
            return run ? { run: run.key, after: run.events.length } : null;
        },
        /** Replay this run's events (or those after `from`), then follow it until it ends. Returns null when no run is known. */
        watch(searchId: string, listener: (event: SearchRunEvent) => void, from?: RunPosition): { done: Promise<void>; close: () => void } | null {
            const run = runs.get(searchId);
            if (!run) return null;
            const missed = from && this.holds(searchId, from) ? run.events.slice(from.after) : run.events;
            // Each batch supersedes the earlier growing inventory. On reattach,
            // send the latest inventory once before replaying the review events.
            const latestBatch = missed.findLast(event => event.type === "batch");
            let sentBatch = false;
            for (const event of missed) {
                if (event.type === "batch") {
                    if (!sentBatch && latestBatch) { listener(latestBatch); sentBatch = true; }
                } else listener(event);
            }
            if (run.done) return { done: Promise.resolve(), close: () => {} };
            run.listeners.add(listener);
            return { done: run.finished, close: () => run.listeners.delete(listener) };
        },
        /** Whether reattaching can simply watch: the run is working, or finished with a final outcome. */
        replayable(searchId: string) {
            const run = runs.get(searchId), last = run?.events.at(-1);
            return Boolean(run && (!run.done && !run.controller.signal.aborted || last?.type === "outcome" && (last.outcome.status !== "partial" || last.outcome.canContinue === false)));
        },
        stop(searchId: string) { runs.get(searchId)?.controller.abort(); },
    };
}
