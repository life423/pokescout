import { inspectListingPreflight, parseCardSearch } from "../search/card-search.ts";
import { passesPhotoChecks } from "../search/deal-evaluation.ts";
import { reviewListing } from "../search/listing-review.ts";
import { ebayGet, ebayRateLimited, rateLimitMessage } from "../ebay/api.ts";
import { getListingDetails, rememberSearchSummaries, searchSummaryDetails, type ListingDetails } from "../ebay/listings.ts";
import { searchCapReached } from "../ebay/search-budget.ts";
import { withShippingDestination } from "../ebay/shipping-destination.ts";
import { aiSpendingFailure } from "../ai/spending.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { valueCard } from "../value/service.ts";
import { CONDITION_NAMES, type ConditionCode } from "../../shared/photo-grade.ts";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { CardValue } from "../../shared/market-value.ts";
import type { AuctionCard, AuctionEvent, AuctionMarket, AuctionRequest } from "../../shared/auctions/types.ts";
import { conditionCode, nextBid, predictEnd } from "../../shared/auctions/predict.ts";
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
    /** Full details for a slab after its label check (already read and saved by the check). */
    details(id: string, signal: AbortSignal): Promise<ListingDetails>;
    review(input: { criteria: CardSearchRequest; listingId: string; searchId: string; mode: "initial" | "deep" }, signal: AbortSignal): Promise<ListingReview>;
    passes(details: ListingDetails, review: ListingReview, criteria: Required<CardSearchRequest>, now: number): boolean;
    value(request: AuctionRequest, criteria: Required<CardSearchRequest>, signal: AbortSignal): Promise<CardValue | null>;
    now(): Date;
}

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

export function auctionCard(details: ListingDetails, review: ListingReview, criteria: Required<CardSearchRequest>, value: CardValue | null): AuctionCard | null {
    if (!details.endTime || details.price === null || !details.url) return null;
    const bids = details.bids ?? 0;
    const currentBid = details.auctionBids?.currentBid ?? details.price;
    const next = nextBid({ currentBid, bids, minimumBid: details.auctionBids?.minimumBid });
    const code = criteria.grader === "raw" ? conditionCode(review.conditionAssessment?.condition) : null;
    if (criteria.grader === "raw" && !code) return null;
    const grade = code ?? `${review.slabLabel?.grader ?? criteria.grader} ${review.slabLabel?.grade ?? criteria.grade}`;
    return { id: details.id, url: details.url, title: details.title, image: details.images[0] ?? null, endTime: details.endTime,
        currentBid, bids, nextBid: next, shipping: details.shipping, seller: details.seller?.username ?? null,
        sellerFeedback: details.seller?.feedbackPercentage ?? null, grade, ...predictEnd(soldValueFor(value, code), next) };
}

/** Only eBay facts rule an auction out before the photos: offer type, availability, lots and proxies. */
const worthChecking = (details: ListingDetails, criteria: Required<CardSearchRequest>, now: number) => !inspectListingPreflight(details, criteria, now).excluded;

export async function findAuctions(request: AuctionRequest, searchId: string, emit: (event: AuctionEvent) => void, signal: AbortSignal,
    overrides: Partial<AuctionDependencies> = {}): Promise<void> {
    const deps = { ...LIVE, ...overrides };
    const criteria = parseCardSearch(request.criteria);
    // Prices load beside the eBay work; a failed price lookup only leaves predictions out.
    const valued = deps.value(request, criteria, signal).catch(() => null);
    await withShippingDestination(() => withProviderContext({ searchId, listingType: "auction", browseMode: "interactive-card-search" }, async () => {
        const started = deps.now();
        let stopped: "ebay-limit" | "spending-limit" | null = null;
        const items: AuctionSummary[] = [];
        for (let page = 0; page < AUCTION_PAGES; page++) {
            let response: Awaited<ReturnType<AuctionDependencies["browse"]>>;
            try { response = await deps.browse(auctionParameters(criteria, started, request.windowHours, page), signal); }
            catch (error) {
                signal.throwIfAborted();
                if (page && searchCapReached(error)) { stopped = "ebay-limit"; break; }
                if (!page) {
                    emit({ type: "error", code: "EBAY_LIMIT", message: ebayRateLimited(error) || searchCapReached(error) ? rateLimitMessage
                        : "eBay couldn't be reached for auctions right now. Try again in a minute." });
                    return;
                }
                break;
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
        emit({ type: "market", market: marketOf(value, criteria) });

        let done = 0, shown = 0, next = 0;
        emit({ type: "checking", total: candidates.length, done });
        const check = async (summary: ListingDetails) => {
            const input = { criteria, listingId: summary.id, searchId };
            const ruledOut = (review: ListingReview) => review.preflightExcluded || review.identityTriage === "rejected" || review.identityStatus === "conflicting";
            let review = await deps.review({ ...input, mode: "initial" }, signal);
            if (ruledOut(review)) return;
            if (criteria.grader === "raw") review = await deps.review({ ...input, mode: "deep" }, signal);
            if (ruledOut(review)) return;
            const details = criteria.grader === "raw" ? summary : await deps.details(summary.id, signal);
            if (!deps.passes(details, review, criteria, deps.now().getTime())) return;
            const card = auctionCard(details, review, criteria, value);
            if (card && Date.parse(card.endTime) > deps.now().getTime()) { shown++; emit({ type: "auction", auction: card }); }
        };
        const worker = async () => {
            while (!stopped && next < candidates.length) {
                const summary = candidates[next++]!;
                try { await check(summary); }
                catch (error) {
                    signal.throwIfAborted();
                    if (searchCapReached(error)) stopped = "ebay-limit";
                    // The search's AI limit, or the app's spending controls: stop and keep what passed.
                    else if (aiSpendingFailure(error)) stopped = "spending-limit";
                    // Any other failure leaves that one auction out; the rest still get checked.
                }
                emit({ type: "checking", total: candidates.length, done: ++done });
            }
        };
        await Promise.all(Array.from({ length: Math.min(REVIEW_WORKERS, candidates.length) }, worker));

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
    }));
}
