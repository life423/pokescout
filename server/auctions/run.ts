import { recordPrediction } from "../db/predictions.ts";
import { inspectListingPreflight, parseCardSearch } from "../search/card-search.ts";
import { forListing, passesPhotoChecks } from "../search/deal-evaluation.ts";
import { currentTerms, reviewListing } from "../search/listing-review.ts";
import { ebayGet, ebayRateLimited, rateLimitMessage } from "../ebay/api.ts";
import { listingSourceFingerprint } from "../search/listing-source.ts";
import { ambiguousGalleryIds, getCurrentOfferDetails, getListingDetails, OFFER_QUOTE_MAX_AGE_MS, rememberSearchSummaries, searchSummaryDetails, type ListingDetails } from "../ebay/listings.ts";
import { searchCapReached } from "../ebay/search-budget.ts";
import { configuredShippingZip, withShippingDestination } from "../ebay/shipping-destination.ts";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { replayIgnoresCacheAge } from "../lib/dev-replay.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { withPriceResearchSignal } from "../pricing/research-budget.ts";
import { CREDIT_CAPS, valueCard } from "../value/service.ts";
import { estimateFacts, saveFlowQuotes, type QuoteWriter } from "../value/flow-quote.ts";
import { aiSpendingFailure, SearchCostLimitError } from "../ai/spending.ts";
import { recommendable } from "../search/listing-condition.ts";
import { confirmedCard, createStrongGrader, gradeFromReserve, sellerWordsAllow, withCautiousGrade } from "../search/strong-grade.ts";
import { auctionRoom, stillLower } from "../../shared/auctions/room.ts";
import { askedWorth, bestWorth, gradeNext, oneLower } from "./choose.ts";
import { anyCondition, withDelivery } from "../../shared/deals.ts";
import { CONDITION_NAMES, CONDITION_CODES, valueConditionForFilter, type ConditionCode } from "../../shared/photo-grade.ts";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { CardValue } from "../../shared/market-value.ts";
import type { AuctionBid, AuctionCard, AuctionEvent, AuctionMarket, AuctionRequest, AuctionStop } from "../../shared/auctions/types.ts";
import { boundValue, copyIsPrinting } from "./printing.ts";
import { auctionEvidence, bidEvidence, observedBidCount, coveredDays } from "./result-evidence.ts";
import { auctionStop } from "./stops.ts";
import { AUCTION_FACTOR, conditionCode, likelyRange, nextBid, predictEnd } from "../../shared/auctions/predict.ts";
import { CURRENT_METHOD, legacyItemId, type AuctionSighting, type SoldResult } from "./snapshots.ts";
import { learnedModel } from "./learned-model.ts";
import { predictLearned } from "../../shared/auctions/learned.ts";
import { auctionFeatures, FEATURE_WINDOW_DAYS, type RangeModel } from "../../shared/auctions/model.ts";
import { AUCTION_PAGES, AUCTION_PAGE_SIZE, AUCTION_REVIEW_LIMIT, auctionParameters, auctionsInWindow, byTitleHint, checkOrder, likelyTitle, titleNamesCard, type AuctionSummary } from "./search.ts";

// One auctions search: Browse for auctions ending in the window, the same photo checks and buyer
// protections as Buy now on the soonest ones, and a predicted ending price from Value's recent sales.
// Caps: the search's 30 eBay calls and its AI spending limit, both enforced where the calls are made.

const REVIEW_WORKERS = 4;
const NEXT_LOOKAHEAD_HOURS = 7 * 24;
/** The most auctions that get Buy now's stronger photo grade. The search's money can end it sooner. */
const STRONG_GRADES = 6;
const STRONG_WORKERS = 2;

export interface AuctionDependencies {
    saveQuotes?: QuoteWriter;
    browse(parameters: URLSearchParams, signal: AbortSignal): Promise<{ itemSummaries?: (AuctionSummary & Record<string, unknown>)[]; total?: number }>;
    remember(items: readonly unknown[]): Promise<void>;
    summary(id: string): Promise<ListingDetails | null>;
    /** Copies whose whole gallery also appears on another of this search's listings (Buy now's rule for raw cards). */
    sharedGalleries(): ReadonlySet<string>;
    /** The full listing as eBay had it within the last five minutes: the bid, and the seller notes a search result lacks. */
    details(id: string, signal: AbortSignal): Promise<ListingDetails>;
    /** The full listing read from eBay now, counted against the search's 30 calls. */
    refresh(id: string, signal: AbortSignal): Promise<ListingDetails>;
    review(input: { criteria: CardSearchRequest; listingId: string; searchId: string; mode: "initial" | "deep" }, signal: AbortSignal): Promise<ListingReview>;
    /** Buy now's stronger photo grade for a checked copy. Null when none came back. */
    strongGrade(review: ListingReview, criteria: CardSearchRequest, searchId: string, signal: AbortSignal): Promise<ListingReview | null>;
    passes(details: ListingDetails, review: ListingReview, criteria: Required<CardSearchRequest>, now: number): boolean;
    value(request: AuctionRequest, criteria: Required<CardSearchRequest>, signal: AbortSignal): Promise<CardValue | null>;
    /** Prediction snapshots (snapshots.ts): what was shown, settled later from sold sales. Best effort, never stops a search. */
    snapshots?: { record(catalogId: string, sightings: readonly AuctionSighting[]): Promise<void>; settle(catalogId: string, sales: readonly SoldResult[]): Promise<number> };
    /** The learned model when it is switched on (it beat ×0.91 on the latest settled auctions), else null. */
    learned(): Promise<RangeModel | null>;
    now(): Date;
}

export const LEARNED_METHOD = "history-v1";

const finishOf = (finish: CardSearchRequest["finish"]) => finish === "holo" || finish === "reverse-holo" || finish === "non-holo" ? finish : undefined;

const LIVE: AuctionDependencies = {
    browse: (parameters, signal) => ebayGet(`/buy/browse/v1/item_summary/search?${parameters}`, { signal }),
    remember: items => rememberSearchSummaries(items),
    summary: id => searchSummaryDetails(id),
    sharedGalleries: ambiguousGalleryIds,
    details: getCurrentOfferDetails,
    refresh: (id, signal) => getListingDetails(id, { maxAgeHours: 0, signal }),
    review: (input, signal) => reviewListing(input, signal),
    // It works from this very check, which knows the delivery cost the full listing gave; the saved one doesn't.
    // Photo checks stop at 20 cents to leave room for Find's last steps. Auctions have none after this grade, so it may use that room:
    // each one sets aside about 11 cents and costs about 2, and at 20 cents a Mewtwo search graded two of its six leaders (Dec 26 2026).
    strongGrade: (review, criteria, searchId, signal) => createStrongGrader({ grade: gradeFromReserve, async read() { return { criteria, review }; },
        async save(_search, _criteria, graded) { return graded; } })(searchId, review.listingId, signal),
    passes: passesPhotoChecks,
    async value(request, criteria, signal) {
        if (!request.catalogId?.startsWith("pkmnprices-")) return null;
        const target = criteria.grader === "raw" ? { kind: "raw" as const, condition: "any" as const }
            : { kind: "graded" as const, grader: criteria.grader, grade: criteria.grade, qualifier: null };
        return valueCard({ catalogId: request.catalogId, finish: finishOf(criteria.finish), firstEdition: criteria.edition === "first-edition", target }, signal);
    },
    // SQL joins predictions to paid sales. Do not duplicate marketplace metadata in the permanent file cache.
    async learned() { const fit = await learnedModel.current(); return fit.active ? fit.model : null; },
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
        return { label: `${criteria.grader} ${criteria.grade}`, price: value.estimate.price, salesUsed: value.estimate.salesUsed, windowDays: coveredDays(value, value.estimate.windowDays), others: [] };
    const row = (code: ConditionCode) => value.conditions.find(entry => entry.condition === code);
    const nm = row("NM");
    return { label: CONDITION_NAMES.NM, price: nm?.price ?? null, salesUsed: nm?.salesUsed ?? 0, windowDays: coveredDays(value, nm?.windowDays),
        others: (["LP", "MP"] as const).flatMap(code => { const price = row(code)?.price; return price ? [{ label: CONDITION_NAMES[code], price }] : []; }) };
}

type ShownCard = AuctionCard & { method: string; features: number[] | null };

/** Keep the forecast apart from the sold value driving it. The learned model
 * also sees graph sales from the preceding 90 days, including some not counted
 * in the median. The plain factor only uses the median's sales. */
function auctionQuotes(value: CardValue | null, criteria: Required<CardSearchRequest>, market: AuctionMarket | null,
    shown: Iterable<{ card: ShownCard }>, featureDays: WeakMap<ShownCard, string>) {
    const rows: Record<string, unknown>[] = [];
    if (market && value) rows.push({ ...estimateFacts(value, value.target.kind === "raw" ? "NM" : null),
        role: "market", price: market.price, reason: market.price === null ? "no-sales" : undefined });
    for (const { card } of shown) {
        const raw = criteria.grader === "raw", code = raw ? CONDITION_CODES.find(c => c === card.grade) ?? null : null;
        const worth = card.worth ?? null, day = featureDays.get(card);
        const modelSales = day && value ? value.sales.filter(sale => {
            const age = (Date.parse(day) - Date.parse(sale.soldOn)) / 86_400_000;
            return sale.graph && (!raw || sale.condition === code) && sale.price > 0 && age > 0 && age <= FEATURE_WINDOW_DAYS;
        }).map(sale => sale.id) : undefined;
        const facts = value && (worth !== null || card.evidence?.forecast !== "printing")
            ? estimateFacts(value, code)
            : { printing: null, target: raw ? { kind: "raw", condition: code }
                : { kind: "graded", grader: criteria.grader, grade: criteria.grade, qualifier: null }, basis: null, used: [], salesUsed: 0 };
        rows.push({ ...facts, role: "worth", price: worth, reason: worth === null ? card.evidence?.forecast ?? "unavailable" : undefined,
            forecast: { price: card.predicted, worth, method: card.predicted === null ? null : card.method,
                factor: card.predicted === null ? null : AUCTION_FACTOR, featureDay: day, featureSaleIds: modelSales,
                support: card.evidence?.forecast },
            cost: { nextBid: card.nextBid, shipping: card.shipping } });
    }
    return rows;
}

/**
 * One shown auction. The prediction and range come only from our own data (PKMNPrices sold sales and our
 * photo check), never from the listing's eBay fields: Andrew's rule of Dec 21 2026. eBay's current and next
 * bid are shown beside it as listing facts, and `aboveUsual` only compares the two for the page.
 */
export function auctionCard(details: ListingDetails, review: ListingReview, criteria: Required<CardSearchRequest>, value: CardValue | null,
    learned: { model: RangeModel; today: string } | null = null, today = new Date().toISOString().slice(0, 10)): ShownCard | null {
    if (!details.endTime || details.price === null || !details.url) return null;
    const bids = details.bids ?? 0;
    const currentBid = details.auctionBids?.currentBid ?? details.price;
    const next = nextAuctionBid(details, currentBid);
    const code = criteria.grader === "raw" ? conditionCode(review.conditionAssessment?.condition) : null;
    if (criteria.grader === "raw" && !code) return null;
    const grade = code ?? `${review.slabLabel?.grader ?? criteria.grader} ${review.slabLabel?.grade ?? criteria.grade}`;
    const matches = !!value && copyIsPrinting(review, value.printing, criteria);
    const soldValue = matches ? soldValueFor(value, code) : null;
    const features = soldValue !== null && value ? historyFeatures(value, code, soldValue, criteria.grader !== "raw", learned?.today ?? today) : null;
    const { predicted, range, method } = prediction(soldValue, features, criteria, learned?.model ?? null);
    return { id: details.id, url: details.url, title: details.title, image: details.images[0] ?? null, endTime: details.endTime,
        currentBid, bids, nextBid: next, shipping: details.shipping, seller: details.seller?.username ?? null,
        sellerFeedback: details.seller?.feedbackPercentage ?? null, grade,
        evidence: auctionEvidence(details, review, criteria, value, matches, code),
        predicted, range, aboveUsual: predicted !== null && next > predicted, worth: soldValue, method, features };
}

/** What bidding changed on an auction already shown, from the search result just read. Null when it lacks the bid or the end. */
function bidUpdate(details: ListingDetails): AuctionBid | null {
    const currentBid = details.auctionBids?.currentBid ?? details.price;
    if (!details.endTime || currentBid === null) return null;
    return { id: details.id, endTime: details.endTime, currentBid, bids: details.bids ?? 0, nextBid: nextAuctionBid(details, currentBid), ...bidEvidence(details) };
}

/** The sales-history features (shared/auctions/model.ts) from the PKMNPrices sales Value read, as of today. */
export function historyFeatures(value: CardValue, code: ConditionCode | null, soldValue: number, graded: boolean, today: string): number[] | null {
    const prior = (value.sales ?? []).filter(sale => sale.graph && (graded || sale.condition === code))
        .map(sale => ({ price: sale.price, soldOn: sale.soldOn, auction: sale.saleType === "auction" }));
    return auctionFeatures({ prior, value: soldValue, endsOn: today, graded });
}

/** The learned model's prediction when it is on, else the plain ×0.91 with its backtest range. */
function prediction(soldValue: number | null, features: number[] | null, criteria: Required<CardSearchRequest>, model: RangeModel | null) {
    if (soldValue !== null && Number.isFinite(soldValue) && soldValue > 0 && model && features)
        return { ...predictLearned(model, features, soldValue * AUCTION_FACTOR), method: LEARNED_METHOD };
    return { predicted: predictEnd(soldValue), range: likelyRange(soldValue, criteria.grader !== "raw"), method: CURRENT_METHOD };
}

/** What the snapshot log keeps of a shown auction: our prediction, our features and the item number, no listing fields. */
export function sightingOf(card: ShownCard, criteria: Required<CardSearchRequest>): AuctionSighting | null {
    const itemId = legacyItemId(card.id);
    if (!itemId || card.predicted === null || card.worth == null) return null;
    return { itemId, scope: criteria.grader === "raw" ? card.grade : `${criteria.grader} ${criteria.grade}`, grade: card.grade, endTime: card.endTime,
        soldValue: card.worth, predicted: card.predicted, range: card.range, aboveUsual: card.aboveUsual, method: card.method, features: card.features };
}

const cents = (amount: number) => Math.round(amount * 100);

// A read that leaves the count out but has a current bid (auctionBidTerms drops a starting price) counts as bid on.
function nextAuctionBid(details: ListingDetails, currentBid: number) {
    return nextBid({ currentBid, bids: observedBidCount(details) ?? (details.auctionBids?.currentBid ? 1 : 0),
        minimumBid: details.auctionBids?.minimumBid });
}

// The next bid is actionable now. A prediction above the maximum need not rule it out.
function withinMaximum(details: ListingDetails, maximum: number | null): boolean {
    if (maximum == null) return true;
    const currentBid = details.auctionBids?.currentBid ?? details.price;
    if (currentBid == null || details.shipping == null) return false;
    const next = nextAuctionBid(details, currentBid);
    return cents(next) + cents(details.shipping) <= cents(maximum);
}

/** The most this card's own sales support, or null when they can't say: thin sales of the best condition the
 * search accepts (a played price is no limit for a better copy), or a search that allows any edition or finish,
 * where a copy can be a printing worth far more than the priced one. */
export function priceCeiling(value: CardValue | null, criteria: Required<CardSearchRequest>): number | null {
    if (!value || criteria.edition === "any" || criteria.finish === "any") return null;
    const rows = value.target.kind === "graded" ? [value.estimate] : value.conditions.filter(row => row.condition !== "any");
    const supported = rows.filter(row => !row.estimated && row.salesUsed >= CEILING_MIN_SALES && row.price);
    const best = valueConditionForFilter(criteria.condition) ?? "NM";
    if (value.target.kind === "raw" && !supported.some(row => "condition" in row && row.condition === best)) return null;
    return supported.length ? Math.max(...supported.map(row => row.price!)) : null;
}
const CEILING_MIN_SALES = 5;

/** The search result states another bid, shipping cost, end time or title than this read. What it leaves out says nothing. */
function disagrees(details: ListingDetails, summary: ListingDetails): boolean {
    const differs = (now: unknown, before: unknown) => now !== null && now !== undefined && now !== before;
    return differs(summary.auctionBids?.currentBid ?? summary.price, details.auctionBids?.currentBid ?? details.price) ||
        differs(summary.auctionBids?.minimumBid, details.auctionBids?.minimumBid) ||
        differs(observedBidCount(summary), observedBidCount(details)) || differs(summary.shipping, details.shipping) ||
        differs(summary.endTime && Date.parse(summary.endTime), Date.parse(details.endTime ?? "")) || summary.title.trim() !== details.title.trim();
}
/** When eBay gave this answer, or null when that is missing, unreadable or in the future: such a read has no known age. */
function readAt(details: ListingDetails, now: number): number | null {
    const at = Date.parse(details.retrievedAt ?? "");
    return Number.isFinite(at) && at <= now ? at : null;
}

/** The search result disagrees and isn't provably older: at the same moment, or with no known age, neither can be trusted over the other. */
function contradicts(summary: ListingDetails | null, details: ListingDetails, now: number): boolean {
    const at = readAt(details, now), seen = summary && readAt(summary, now);
    return !!summary && disagrees(details, summary) && !(at !== null && seen !== null && seen < at);
}

/**
 * Whether a reused read must be asked for again before its bid is shown: it has no known age, the search result
 * contradicts it, or it is over five minutes old and the search result doesn't state every bid fact again
 * (getCurrentOfferDetails keeps such a read when only title, price and shipping match). A lowest next bid that
 * only the old read states is not carried forward.
 */
export function needsFreshRead(details: ListingDetails, summary: ListingDetails | null, now: number): boolean {
    const at = readAt(details, now), seen = summary && readAt(summary, now);
    if (at === null || contradicts(summary, details, now)) return true;
    const stated = (fact: unknown) => fact !== null && fact !== undefined && fact !== "";
    const restated = summary && seen !== null && now - seen <= OFFER_QUOTE_MAX_AGE_MS && stated(summary.price) && observedBidCount(summary) !== null && stated(summary.endTime) &&
        (!stated(details.auctionBids?.currentBid) || stated(summary.auctionBids?.currentBid)) &&
        (!stated(details.auctionBids?.minimumBid) || stated(summary.auctionBids?.minimumBid)) &&
        (!stated(details.shipping) || stated(summary.shipping));
    return now - at > OFFER_QUOTE_MAX_AGE_MS && !restated;
}

/** A read just asked for that still has no known age, is old, or that the search result contradicts can't be shown. */
function stillOutdated(details: ListingDetails, summary: ListingDetails | null, now: number): boolean {
    const at = readAt(details, now);
    return at === null || now - at > OFFER_QUOTE_MAX_AGE_MS || contradicts(summary, details, now);
}

/** The photos were really read: not ruled out beforehand, no failed download, and a usable answer. */
const photosChecked = (review: ListingReview) => !review.preflightExcluded && review.photos.length > 0 && (review.analysisOutcome ?? "assessed") === "assessed";

/** The next bid (with shipping, when listed) already costs more than the best copy of this card sells for. */
function pastCeiling(details: ListingDetails, ceiling: number | null): boolean {
    const currentBid = details.auctionBids?.currentBid ?? details.price;
    if (ceiling === null || currentBid == null) return false;
    return cents(nextAuctionBid(details, currentBid)) + cents(details.shipping ?? 0) > cents(ceiling);
}

/** The same check once the full listing gave the delivery cost its search result didn't state. A cost nobody states is shown as "Not listed". */
function delivered(review: ListingReview, details: ListingDetails, now: Date): ListingReview {
    const terms = currentTerms(details, now.toISOString(), configuredShippingZip());
    return terms.price === null ? review : withDelivery(review, { ...terms, total: terms.total ?? terms.price });
}

const worthChecking = (details: ListingDetails, criteria: Required<CardSearchRequest>, now: number) =>
    withinMaximum(details, criteria.maxPrice) && !inspectListingPreflight(details, criteria, now).excluded;

export async function findAuctions(request: AuctionRequest, searchId: string, emit: (event: AuctionEvent) => void, signal: AbortSignal,
    overrides: Partial<AuctionDependencies> = {}): Promise<void> {
    const deps = { ...LIVE, ...overrides };
    const criteria = parseCardSearch(request.criteria);
    // Every auction search, raw or graded, is held to the raw-search AI limits of 25 cents for the search and
    // 20 cents for its photo checks (23.5 with the stronger grade). The scope only tightens (usage-context.ts), so the photo checks keep it.
    await withShippingDestination(() => withAiUsageContext({ searchId, find: true, rawSearch: true }, () => withProviderContext({ searchId, feature: "auctions", listingType: "auction", browseMode: "interactive-card-search" }, async () => {
        const started = deps.now();
        let stopped: AuctionStop | null = null;
        // Prices load beside the eBay work, inside this search's own accounting: Value's PKMNPrices
        // credits are capped at its usual 121 under this search ID, and its AI title reads share the
        // search's ledger entry (the 25-cent ceiling) instead of opening a second one.
        const valued = withProviderContext({ creditCap: CREDIT_CAPS.value }, () => withAiUsageContext({ searchId, rawSearch: true },
            () => withPriceResearchSignal(signal, () => deps.value(request, criteria, signal))))
            .then(candidate => {
                const value = boundValue(candidate, request.catalogId, criteria);
                return { value, stop: null, absence: value ? null : candidate ? "printing"
                    : request.catalogId?.startsWith("pkmnprices-") ? "unavailable" : "unlinked" } as const;
            })
            .catch(error => {
                // A credit cap or a missing price only leaves predictions out. Spending records, storage
                // or the search's used-up AI budget stop the search before any photo check.
                return { value: null, stop: auctionStop(error), absence: "lookup-failed" } as const;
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
        const skip = new Set(request.skip);
        const inWindow = auctionsInWindow(items, started, request.windowHours), running = inWindow.filter(item => !skip.has(item.itemId));
        const eligible: ListingDetails[] = [];
        for (const item of running) {
            const details = await deps.summary(item.itemId);
            if (details && worthChecking(details, criteria, started.getTime())) eligible.push(details);
        }
        emit({ type: "started", searchId, found: Math.min(eligible.length, AUCTION_REVIEW_LIMIT), at: deps.now().toISOString() });
        // "Check more" read every auction's bid again, so the ones already on the page get theirs too.
        const again = await Promise.all(inWindow.filter(item => skip.has(item.itemId)).map(item => deps.summary(item.itemId)));
        const bids = again.flatMap(details => details ? bidUpdate(details) ?? [] : []);
        if (bids.length) emit({ type: "bids", bids });
        const { value, stop: valueStop, absence } = await valued;
        // Photos used on two listings can't show which copy is for sale, so those never get a paid check.
        const shared = criteria.grader === "raw" ? deps.sharedGalleries() : new Set<string>();
        const ceiling = priceCeiling(value, criteria);
        // The limited checks go to likely titles priced within what the searched condition sells for, then to dearer ones.
        const asked = askedWorth(value, criteria);
        const candidates = checkOrder(byTitleHint(eligible, criteria), row =>
            pastCeiling(row, ceiling) ? 3 : !likelyTitle(row.title, criteria) ? 2 : pastCeiling(row, asked) ? 1 : 0)
            .filter(row => !shared.has(row.id));
        stopped ??= valueStop;
        const market = marketOf(value, criteria);
        emit({ type: "market", market });
        // Earlier searches' predictions for this card settle from the sold sales Value just read (no extra calls).
        if (value && request.catalogId) await deps.snapshots?.settle(request.catalogId, value.sales).catch(() => 0);
        const learned = value ? await deps.learned().catch(() => null) : null;
        /** The right copies found: matching already, one condition lower, or waiting for a stronger look at photos that left the grade open. */
        const leaders: { details: ListingDetails; review: ListingReview; card: ShownCard; open: boolean; matches: boolean; best: number | null }[] = [];
        const onPage = new Map<string, { card: ShownCard; seller: ListingDetails["seller"] }>();
        const featureDays = new WeakMap<ShownCard, string>();
        const held = (review: ListingReview, details: ListingDetails) => criteria.grader === "raw" ? forListing(review, details) : review;
        const cardFor = (details: ListingDetails, review: ListingReview) => {
            const today = deps.now().toISOString().slice(0, 10);
            const card = auctionCard(details, review, criteria, value, learned && { model: learned, today }, today);
            if (card?.method === LEARNED_METHOD) featureDays.set(card, today);
            const belowMinimum = card && criteria.minPrice !== null && card.predicted !== null && card.shipping !== null &&
                cents(card.predicted) + cents(card.shipping) < cents(criteria.minPrice);
            return card && !belowMinimum && Date.parse(card.endTime) > deps.now().getTime() ? card : null;
        };
        const lower = criteria.grader === "raw" ? oneLower(criteria.condition) : null;
        /**
         * The card for a checked copy and where it belongs: among the matches, or one condition lower. The lower list only takes a
         * copy that costs less than it is worth in that condition, and passes every check a match passes.
         */
        const standing = (details: ListingDetails, review: ListingReview, asked: Required<CardSearchRequest>) => {
            const now = deps.now().getTime();
            const matches = deps.passes(details, review, asked, now);
            if (!matches) {
                if (!lower || conditionCode(review.conditionAssessment?.condition) !== lower.code ||
                    !deps.passes(details, anyCondition(review), { ...asked, condition: lower.filter }, now)) return null;
            }
            const card = cardFor(details, review);
            if (!card) return null;
            // Marked in place: the record behind its forecast is filed under this very object.
            if (!matches) card.oneLower = true;
            return { card, matches, list: matches || stillLower(card, now) };
        };
        const show = (card: ShownCard, seller: ListingDetails["seller"]) => {
            const { method: _method, features: _features, ...auction } = card;
            // Explain an unavailable price on the event only. Keep prediction records unchanged.
            if (absence && auction.evidence) auction.evidence = { ...auction.evidence, forecast: absence };
            onPage.set(card.id, { card, seller });
            emit({ type: "auction", auction });
        };

        // A slot is spent only when a photo check starts: an auction that ended while it waited gives its slot to the next.
        // `done` is finished slots; `checked` is the copies whose photos really were read.
        let slots = 0, done = 0, checked = 0;
        const taken: string[] = [];
        // Checks that failed or were cut short: still to do, so "Try again" takes them up again.
        const unfinished = new Set<string>();
        const ended = (row: ListingDetails) => !(Date.parse(row.endTime ?? "") > deps.now().getTime());
        const take = () => {
            while (candidates.length && ended(candidates[0]!)) candidates.shift();
            signal.throwIfAborted();
            if (stopped || slots >= AUCTION_REVIEW_LIMIT || !candidates.length) return null;
            slots++;
            const next = candidates.shift()!;
            taken.push(next.id);
            return next;
        };
        const progress = () => {
            const total = Math.min(AUCTION_REVIEW_LIMIT, slots + candidates.filter(row => !ended(row)).length);
            // Nothing left to check is not nothing found: the page keeps the count it was given at the start.
            if (total || !eligible.length) emit({ type: "checking", total, done });
        };
        progress();
        const check = async (summary: ListingDetails) => {
            // The minimum is about what an auction ends at, not today's bid, so it is applied to the forecast below.
            const input = { criteria: { ...criteria, minPrice: null }, listingId: summary.id, searchId };
            const ruledOut = (review: ListingReview) => review.preflightExcluded || review.identityTriage === "rejected" || review.identityStatus === "conflicting";
            // A copy counts once, whichever look was the one that read its photos.
            let counted = false;
            const count = (look: ListingReview) => { if (!counted && photosChecked(look)) { counted = true; checked++; } };
            let review = await deps.review({ ...input, mode: "initial" }, signal);
            count(review);
            // Asked again after every wait: nothing more is spent once the search stopped or the auction ended.
            const over = (row = summary) => { signal.throwIfAborted(); if (stopped) unfinished.add(summary.id); return !!stopped || ended(row); };
            if (ruledOut(review) || over()) return;
            if (criteria.grader === "raw") { review = await deps.review({ ...input, mode: "deep" }, signal); count(review); }
            if (ruledOut(review) || over()) return;
            // Every copy is judged on its full listing, so the seller's own condition notes (ink, creases,
            // damage) can veto it as in Buy now. A listing whose title or photos changed since its photo
            // check is not the copy that was checked, so it is left out.
            let details = await deps.details(summary.id, signal);
            // A read reused from a few minutes ago can be older than the search result that found the auction.
            const latest = await deps.summary(summary.id);
            // Development replay treats saved quotes as current and never asks eBay again.
            if (!replayIgnoresCacheAge() && needsFreshRead(details, latest, deps.now().getTime())) {
                if (over() || details.endTime && ended(details)) return;
                details = await deps.refresh(summary.id, signal);
                if (stillOutdated(details, latest, deps.now().getTime())) return;
            }
            signal.throwIfAborted();
            if (listingSourceFingerprint(details) !== (review.sourceFingerprint ?? listingSourceFingerprint(summary))) return;
            if (!withinMaximum(details, criteria.maxPrice)) return;
            review = delivered(review, details, deps.now());
            const at = standing(details, held(review, details), input.criteria);
            // The right card, only its photos left the grade unsure: a stronger look settles it, as in Buy now.
            const open = !at?.matches && criteria.grader === "raw" && !recommendable(review) && confirmedCard(review, input.criteria) && sellerWordsAllow(details, review);
            if (!at && !open) return;
            const now = deps.now().getTime();
            if (!replayIgnoresCacheAge()) {
                if (needsFreshRead(details, latest, now)) return;
                // A recent summary that restated every quote fact is the source
                // of the bid time. Do not date it to the older photo/notes read.
                if (latest && now - Date.parse(details.retrievedAt!) > OFFER_QUOTE_MAX_AGE_MS) {
                    details = { ...details, retrievedAt: latest.retrievedAt };
                }
            }
            // Built again: the bid's time may just have been restated above.
            const built = cardFor(details, held(review, details));
            if (!built) return;
            if (at && !at.matches) built.oneLower = true;
            const card = built;
            leaders.push({ details, review, card, open, matches: !!at?.matches, best: bestWorth(value, card, criteria, open) });
            if (!open && at?.list) show(card, details.seller);
        };
        /** The stronger grade in place of the first one. Without one the first stands, or what the photos do prove for a copy it left open. */
        let limited = false, looking = 0;
        /** False when it has to wait: money set aside for a look still running can be all that is in the way. */
        const settle = async ({ details, review, open }: typeof leaders[number]): Promise<boolean> => {
            let strong: ListingReview | null = null;
            const asked = { ...criteria, minPrice: null };
            if (!stopped && !limited && !ended(details)) {
                looking++;
                try { strong = await deps.strongGrade(review, asked, searchId, signal); }
                catch (error) {
                    signal.throwIfAborted();
                    // The photo checks are done and stand. Running out of money for a second look isn't a search cut short.
                    if (aiSpendingFailure(error) instanceof SearchCostLimitError) {
                        if (looking > 1) return false;
                        limited = true;
                    } else stopped ??= auctionStop(error);
                } finally { looking--; }
            }
            if (!strong && !open) return true;
            const settled = held(strong ? delivered(strong, details, deps.now()) : withCautiousGrade(review, asked), details);
            const at = standing(details, settled, asked);
            if (at?.list) show(at.card, details.seller);
            else if (onPage.delete(details.id)) emit({ type: "removed", id: details.id });
            return true;
        };
        const worker = async () => {
            for (let summary = take(); summary; summary = take()) {
                try { await check(summary); }
                catch (error) {
                    signal.throwIfAborted();
                    // eBay's limits, the search's AI budget, or a run-wide failure (sign-in, storage, spending
                    // records): no new check starts; what already passed stays. Any other failure leaves
                    // that one auction out and the rest are still checked.
                    stopped ??= auctionStop(error);
                    unfinished.add(summary.id);
                }
                done++;
                progress();
            }
        };
        await Promise.all(Array.from({ length: Math.min(REVIEW_WORKERS, candidates.length) }, worker));
        if (criteria.grader === "raw") {
            const queue = [...leaders];
            let picks = 0;
            /** The most room among the matches on the page now, so the order follows each grade as it comes in. */
            const leading = () => Math.max(0, ...[...onPage.values()].filter(({ card }) => !card.oneLower)
                .map(({ card }) => auctionRoom(card, deps.now().getTime()) ?? 0));
            await Promise.all(Array.from({ length: STRONG_WORKERS }, async () => {
                while (picks < STRONG_GRADES) {
                    const row = gradeNext(queue, leading(), deps.now().getTime());
                    if (!row) return;
                    queue.splice(queue.indexOf(row), 1);
                    picks++;
                    if (!await settle(row)) { queue.push(row); picks--; return; }
                }
            }));
            limited = true;
            for (const row of queue) if (row.open) await settle(row);
        }
        const sightings: AuctionSighting[] = [];
        for (const { card, seller } of onPage.values()) {
            const sighting = sightingOf(card, criteria);
            if (!sighting) continue;
            sightings.push(sighting);
            if (request.catalogId) recordPrediction(searchId, request.catalogId, seller, sighting);
        }
        if (request.catalogId) await deps.snapshots?.record(request.catalogId, sightings).catch(() => {});

        // Nothing to show: say when the next auction for this card ends (one more call, only in this case).
        let nextEndTime: string | null = null;
        if (!eligible.length && !skip.size && !stopped && request.windowHours < NEXT_LOOKAHEAD_HOURS) {
            try {
                const later = await deps.browse(auctionParameters(criteria, started, NEXT_LOOKAHEAD_HOURS, 0), signal);
                const upcoming = auctionsInWindow(later.itemSummaries ?? [], started, NEXT_LOOKAHEAD_HOURS)
                    .filter(item => Date.parse(item.itemEndDate!) > started.getTime() + request.windowHours * 3_600_000 && titleNamesCard(item.title ?? "", criteria));
                await deps.remember(later.itemSummaries ?? []);
                // Nobody has looked at its photos, so only an auction whose title names this very card is announced.
                for (const item of upcoming) {
                    const details = await deps.summary(item.itemId);
                    if (details && worthChecking(details, criteria, started.getTime())) { nextEndTime = item.itemEndDate!; break; }
                }
            } catch (error) { signal.throwIfAborted(); stopped = auctionStop(error) ?? "interrupted"; }
        }
        emit({ type: "coverage", checked: taken.filter(id => !unfinished.has(id)), left: candidates.filter(row => !ended(row)).length + unfinished.size });
        emit({ type: "done", shown: [...onPage.values()].filter(({ card }) => !card.oneLower).length, checked, nextEndTime, stopped });
        saveFlowQuotes("auctions", () => auctionQuotes(value, criteria, market, onPage.values(), featureDays), deps.saveQuotes);
    })));
}
