import { inspectListingPreflight, parseCardSearch } from "../search/card-search.ts";
import { passesPhotoChecks } from "../search/deal-evaluation.ts";
import { reviewListing } from "../search/listing-review.ts";
import { ebayGet, ebayRateLimited, rateLimitMessage } from "../ebay/api.ts";
import { listingSourceFingerprint } from "../search/listing-source.ts";
import { getListingDetails, rememberSearchSummaries, searchSummaryDetails, type ListingDetails } from "../ebay/listings.ts";
import { searchCapReached } from "../ebay/search-budget.ts";
import { withShippingDestination } from "../ebay/shipping-destination.ts";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { withPriceResearchSignal } from "../pricing/research-budget.ts";
import { CREDIT_CAPS, valueCard } from "../value/service.ts";
import { CONDITION_NAMES, type ConditionCode } from "../../shared/photo-grade.ts";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { CardValue } from "../../shared/market-value.ts";
import type { AuctionCard, AuctionEvent, AuctionMarket, AuctionRequest, AuctionStop } from "../../shared/auctions/types.ts";
import { boundValue, copyIsPrinting } from "./printing.ts";
import { auctionStop } from "./stops.ts";
import { conditionCode, likelyRange, nextBid, predictEnd } from "../../shared/auctions/predict.ts";
import { CURRENT_METHOD, legacyItemId, snapshotLog, type AuctionSighting, type SoldResult } from "./snapshots.ts";
import { endgameModel } from "./endgame-model.ts";
import { predictEndgame, usualOf } from "../../shared/auctions/endgame.ts";
import type { RangeModel } from "../../shared/auctions/model.ts";
import { AUCTION_PAGES, AUCTION_PAGE_SIZE, AUCTION_REVIEW_LIMIT, auctionParameters, auctionsInWindow, byTitleHint, type AuctionSummary } from "./search.ts";

// One auctions search: Browse for auctions ending in the window, the same photo checks and buyer
// protections as Buy now on the soonest ones, and a predicted ending price from Value's recent sales.
// Caps: the search's 30 eBay calls and its AI spending limit, both enforced where the calls are made.

const REVIEW_WORKERS = 4;
const NEXT_LOOKAHEAD_HOURS = 7 * 24;

export interface AuctionDependencies {
    browse(parameters: URLSearchParams, signal: AbortSignal): Promise<{ itemSummaries?: (AuctionSummary & Record<string, unknown>)[]; total?: number }>;
    remember(items: readonly unknown[]): Promise<void>;
    summary(id: string): Promise<ListingDetails | null>;
    /** The full listing (getItem, or this search's saved read): seller notes and item specifics a search result lacks. */
    details(id: string, signal: AbortSignal): Promise<ListingDetails>;
    review(input: { criteria: CardSearchRequest; listingId: string; searchId: string; mode: "initial" | "deep" }, signal: AbortSignal): Promise<ListingReview>;
    passes(details: ListingDetails, review: ListingReview, criteria: Required<CardSearchRequest>, now: number): boolean;
    value(request: AuctionRequest, criteria: Required<CardSearchRequest>, signal: AbortSignal): Promise<CardValue | null>;
    /** Prediction snapshots (snapshots.ts): what was shown, settled later from sold sales. Best effort, never stops a search. */
    snapshots: { record(catalogId: string, sightings: readonly AuctionSighting[]): Promise<void>; settle(catalogId: string, sales: readonly SoldResult[]): Promise<number> };
    /** The end-game model when it is switched on (it beat ×0.91 on the latest settled auctions), else null. */
    endgame(): Promise<RangeModel | null>;
    now(): Date;
}

export const ENDGAME_METHOD = "endgame-v1";

const finishOf = (finish: CardSearchRequest["finish"]) => finish === "holo" || finish === "reverse-holo" || finish === "non-holo" ? finish : undefined;

const LIVE: AuctionDependencies = {
    browse: (parameters, signal) => ebayGet(`/buy/browse/v1/item_summary/search?${parameters}`, { signal }),
    remember: items => rememberSearchSummaries(items),
    summary: id => searchSummaryDetails(id),
    details: (id, signal) => getListingDetails(id, { maxAgeHours: 1, signal }),
    review: (input, signal) => reviewListing(input, signal),
    passes: passesPhotoChecks,
    async value(request, criteria, signal) {
        if (!request.catalogId?.startsWith("pkmnprices-")) return null;
        const target = criteria.grader === "raw" ? { kind: "raw" as const, condition: "any" as const }
            : { kind: "graded" as const, grader: criteria.grader, grade: criteria.grade, qualifier: null };
        return valueCard({ catalogId: request.catalogId, finish: finishOf(criteria.finish), firstEdition: criteria.edition === "first-edition", target }, signal);
    },
    snapshots: snapshotLog,
    async endgame() { const fit = await endgameModel.current(); return fit.active ? fit.model : null; },
    now: () => new Date(),
};

/** The sold value an auction's prediction starts from: its condition's for raw cards, the grade's for slabs. */
export function soldValueFor(value: CardValue | null, code: ConditionCode | null): number | null {
    if (!value) return null;
    if (value.target.kind === "graded") return value.estimate.price;
    return code ? value.conditions.find(row => row.condition === code)?.price ?? null : null;
}

export function marketOf(value: CardValue | null, criteria: Required<CardSearchRequest>): AuctionMarket | null {
    if (!value) return null;
    if (value.target.kind === "graded")
        return { label: `${criteria.grader} ${criteria.grade}`, price: value.estimate.price, salesUsed: value.estimate.salesUsed, windowDays: value.estimate.windowDays, others: [] };
    const row = (code: ConditionCode) => value.conditions.find(entry => entry.condition === code);
    const nm = row("NM");
    return { label: CONDITION_NAMES.NM, price: nm?.price ?? null, salesUsed: nm?.salesUsed ?? 0, windowDays: value.estimate.windowDays,
        others: (["LP", "MP"] as const).flatMap(code => { const price = row(code)?.price; return price ? [{ label: CONDITION_NAMES[code], price }] : []; }) };
}

type ShownCard = AuctionCard & { soldValue: number | null; method: string };
export function auctionCard(details: ListingDetails, review: ListingReview, criteria: Required<CardSearchRequest>, value: CardValue | null,
    endgame: { model: RangeModel; now: number } | null = null): ShownCard | null {
    if (!details.endTime || details.price === null || !details.url) return null;
    const bids = details.bids ?? 0;
    const currentBid = details.auctionBids?.currentBid ?? details.price;
    const next = nextBid({ currentBid, bids, minimumBid: details.auctionBids?.minimumBid });
    const code = criteria.grader === "raw" ? conditionCode(review.conditionAssessment?.condition) : null;
    if (criteria.grader === "raw" && !code) return null;
    const grade = code ?? `${review.slabLabel?.grader ?? criteria.grader} ${review.slabLabel?.grade ?? criteria.grade}`;
    const soldValue = value && copyIsPrinting(review, value.printing, criteria) ? soldValueFor(value, code) : null;
    return { id: details.id, url: details.url, title: details.title, image: details.images[0] ?? null, endTime: details.endTime,
        currentBid, bids, nextBid: next, shipping: details.shipping, seller: details.seller?.username ?? null,
        sellerFeedback: details.seller?.feedbackPercentage ?? null, grade,
        ...prediction(soldValue, next, criteria, endgame && { ...endgame, currentBid, bids, endTime: details.endTime }), soldValue };
}

/** The end-game model's prediction when it is on, else the plain ×0.91 with its backtest range. */
function prediction(soldValue: number | null, next: number, criteria: Required<CardSearchRequest>,
    endgame: { model: RangeModel; now: number; currentBid: number; bids: number; endTime: string } | null) {
    if (soldValue !== null && Number.isFinite(soldValue) && soldValue > 0 && endgame) {
        const minutesLeft = Math.max(0, (Date.parse(endgame.endTime) - endgame.now) / 60_000);
        const view = predictEndgame(endgame.model, { usual: usualOf(soldValue), currentBid: endgame.currentBid, bids: endgame.bids, minutesLeft, nextBid: next });
        return { ...view, method: ENDGAME_METHOD };
    }
    return { ...predictEnd(soldValue, next), range: likelyRange(soldValue, next, criteria.grader !== "raw"), method: CURRENT_METHOD };
}

/** What the snapshot log keeps of a shown auction: our prediction and the eBay item number, no listing fields. */
export function sightingOf(card: ShownCard, criteria: Required<CardSearchRequest>, now: number): AuctionSighting | null {
    const itemId = legacyItemId(card.id);
    if (!itemId || card.predicted === null || card.soldValue === null) return null;
    return { itemId, scope: criteria.grader === "raw" ? card.grade : `${criteria.grader} ${criteria.grade}`, grade: card.grade, endTime: card.endTime,
        soldValue: card.soldValue, predicted: card.predicted, range: card.range, aboveUsual: card.aboveUsual, method: card.method,
        bidding: { currentBid: card.currentBid, bids: card.bids, nextBid: card.nextBid, minutesLeft: Math.max(0, Math.round((Date.parse(card.endTime) - now) / 60_000)) } };
}

/** Only eBay facts rule an auction out before the photos: offer type, availability, lots and proxies. */
const worthChecking = (details: ListingDetails, criteria: Required<CardSearchRequest>, now: number) => !inspectListingPreflight(details, criteria, now).excluded;

export async function findAuctions(request: AuctionRequest, searchId: string, emit: (event: AuctionEvent) => void, signal: AbortSignal,
    overrides: Partial<AuctionDependencies> = {}): Promise<void> {
    const deps = { ...LIVE, ...overrides };
    const criteria = parseCardSearch(request.criteria);
    // Every auction search, raw or graded, is held to the raw-search AI limits: $3 for the search and
    // $2.75 for its photo checks. The scope only tightens (usage-context.ts), so the photo checks keep it.
    await withShippingDestination(() => withAiUsageContext({ searchId, rawSearch: true }, () => withProviderContext({ searchId, listingType: "auction", browseMode: "interactive-card-search" }, async () => {
        const started = deps.now();
        let stopped: AuctionStop | null = null;
        // Prices load beside the eBay work, inside this search's own accounting: Value's PKMNPrices
        // credits are capped at its usual 121 under this search ID, and its AI title reads share the
        // search's ledger entry (the $3 ceiling) instead of opening a second one.
        const valueError = { stop: null as AuctionStop | null };
        const valued = withProviderContext({ creditCap: CREDIT_CAPS.value }, () => withAiUsageContext({ searchId, rawSearch: true },
            () => withPriceResearchSignal(signal, () => deps.value(request, criteria, signal))))
            .then(value => boundValue(value, request.catalogId, criteria))
            .catch(error => {
                // A credit cap or a missing price only leaves predictions out. Spending records, storage
                // or the search's used-up AI budget stop the search before any photo check.
                const stop = auctionStop(error);
                valueError.stop = stop;
                return null;
            });
        const items: AuctionSummary[] = [];
        for (let page = 0; page < AUCTION_PAGES; page++) {
            let response: Awaited<ReturnType<AuctionDependencies["browse"]>>;
            try { response = await deps.browse(auctionParameters(criteria, started, request.windowHours, page), signal); }
            catch (error) {
                signal.throwIfAborted();
                if (page) { stopped = searchCapReached(error) ? "ebay-limit" : auctionStop(error) ?? "interrupted"; break; }
                {
                    emit({ type: "error", code: "EBAY_LIMIT", message: ebayRateLimited(error) || searchCapReached(error) ? rateLimitMessage
                        : "eBay couldn't be reached for auctions right now. Try again in a minute." });
                    return;
                }
            }
            const summaries = response.itemSummaries ?? [];
            await deps.remember(summaries);
            items.push(...summaries);
            if (summaries.length < AUCTION_PAGE_SIZE) break;
        }
        const running = auctionsInWindow(items, started, request.windowHours);
        const eligible: ListingDetails[] = [];
        for (const item of running) {
            const details = await deps.summary(item.itemId);
            if (details && worthChecking(details, criteria, started.getTime())) eligible.push(details);
        }
        const candidates = byTitleHint(eligible, criteria).slice(0, AUCTION_REVIEW_LIMIT);
        emit({ type: "started", searchId, found: candidates.length });
        const value = await valued;
        stopped ??= valueError.stop;
        emit({ type: "market", market: marketOf(value, criteria) });
        // Earlier searches' predictions for this card settle from the sold sales Value just read (no extra calls).
        if (value && request.catalogId) await deps.snapshots.settle(request.catalogId, value.sales).catch(() => 0);
        const endgame = value ? await deps.endgame().catch(() => null) : null;
        const sightings: AuctionSighting[] = [];

        let done = 0, shown = 0, next = 0;
        emit({ type: "checking", total: candidates.length, done });
        const check = async (summary: ListingDetails) => {
            const input = { criteria, listingId: summary.id, searchId };
            const ruledOut = (review: ListingReview) => review.preflightExcluded || review.identityTriage === "rejected" || review.identityStatus === "conflicting";
            let review = await deps.review({ ...input, mode: "initial" }, signal);
            if (ruledOut(review) || stopped) return;
            if (criteria.grader === "raw") review = await deps.review({ ...input, mode: "deep" }, signal);
            if (ruledOut(review) || stopped) return;
            // Every copy is judged on its full listing, so the seller's own condition notes (ink, creases,
            // damage) can veto it as in Buy now. A listing whose title or photos changed since its photo
            // check is not the copy that was checked, so it is left out.
            const details = await deps.details(summary.id, signal);
            if (listingSourceFingerprint(details) !== (review.sourceFingerprint ?? listingSourceFingerprint(summary))) return;
            if (!deps.passes(details, review, criteria, deps.now().getTime())) return;
            const now = deps.now().getTime();
            const card = auctionCard(details, review, criteria, value, endgame && { model: endgame, now });
            if (card && Date.parse(card.endTime) > now) {
                const { soldValue: _base, method: _method, ...auction } = card;
                const sighting = sightingOf(card, criteria, now);
                if (sighting) sightings.push(sighting);
                shown++; emit({ type: "auction", auction });
            }
        };
        const worker = async () => {
            while (!stopped && next < candidates.length) {
                const summary = candidates[next++]!;
                try { await check(summary); }
                catch (error) {
                    signal.throwIfAborted();
                    // eBay's limits, the search's AI budget, or a run-wide failure (sign-in, storage, spending
                    // records): no new check starts; what already passed stays. Any other failure leaves
                    // that one auction out and the rest are still checked.
                    stopped ??= auctionStop(error);
                }
                emit({ type: "checking", total: candidates.length, done: ++done });
            }
        };
        await Promise.all(Array.from({ length: Math.min(REVIEW_WORKERS, candidates.length) }, worker));
        if (request.catalogId) await deps.snapshots.record(request.catalogId, sightings).catch(() => {});

        // Nothing to show: say when the next auction for this card ends (one more call, only in this case).
        let nextEndTime: string | null = null;
        if (!candidates.length && !stopped) {
            try {
                const later = await deps.browse(auctionParameters(criteria, started, NEXT_LOOKAHEAD_HOURS, 0), signal);
                const upcoming = auctionsInWindow(later.itemSummaries ?? [], started, NEXT_LOOKAHEAD_HOURS)
                    .filter(item => Date.parse(item.itemEndDate!) > started.getTime() + request.windowHours * 3_600_000);
                nextEndTime = upcoming[0]?.itemEndDate ?? null;
            } catch { signal.throwIfAborted(); }
        }
        emit({ type: "done", shown, checked: done, nextEndTime, stopped });
    })));
}
