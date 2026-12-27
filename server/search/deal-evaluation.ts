import type { RawOffer } from "./raw-rank.ts";
import { titleCondition } from "../value/condition.ts";
import { trackMarket } from "../value/market-calibration.ts";
import { agreeingNotes, knownBox, SELLER_CREASE, sellerDamageWarning, withinSellerCeiling, withinSeveralCopies } from "../../shared/condition-wording.ts";
import { observe, type Observation } from "../db/observations.ts";
import { finalistForecast, rememberPaidPage, type VerifiedPeer } from "../value/market-evidence.ts";
import { droppedFinalists, sentComparisons } from "../db/search-audit.ts";
import { PHOTO_GRADES_SHOWN } from "../../shared/photo-grades.ts";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import { photosShowNoStamp, type ListingReview } from "../../shared/listing-review.ts";
import { dealCriteriaKey, dealEvidenceKey, supportedReview, unresolvedRefreshReasons,
    type DealEvaluation, type DealRecommendation, type MarketComparison, type MarketSale } from "../../shared/deals.ts";
import { settledText } from "../../shared/copy-evidence.ts";
import { compareCardNumbers, normalizeCardNumber } from "../../shared/card-number.ts";
import { SEARCH_POOL_SIZE } from "../../shared/search-candidates.ts";
import { isModernSet, setKey } from "../../shared/sets.ts";
import { isOneEditionSet } from "../../shared/catalog-photo.ts";
import { STRONGER_VERIFY } from "../ai/text.ts";
import { aiSpendingFailure, SearchCostLimitError } from "../ai/spending.ts";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { ambiguousGalleryIds, getCurrentOfferDetails, getFinalistDetails, OFFER_QUOTE_MAX_AGE_MS, SUMMARY_MAX_AGE_MS, searchSummaryDetails, type ListingDetails } from "../ebay/listings.ts";
import { damagingWords, gradeEveryPhoto, sawEveryPhoto, sellerWordsAllow, unseenCrease } from "./strong-grade.ts";
import { observedCrease, recommendable } from "./listing-condition.ts";
import { finalOrder, mostItCanBe, shownOf, type ConditionPrices } from "./final-order.ts";
import { conditionPrices, pricesFromSales } from "./condition-prices.ts";
import { pickWording } from "./pick-wording.ts";
import { replayIgnoresCacheAge, replaySavedAiOnly } from "../lib/dev-replay.ts";
import { EbayAuthenticationError, ebayRateLimited } from "../ebay/api.ts";
import { SpendingLeaseError } from "../lib/spending-lease.ts";
import { ebayBudgetFailure } from "../ebay/daily-budget.ts";
import { searchCapReached } from "../ebay/search-budget.ts";
import { configuredShippingZip, withShippingDestination } from "../ebay/shipping-destination.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { createLimiter } from "../lib/concurrency.ts";
import { assertSqlStorageReady, StorageUnavailableError } from "../storage/index.ts";
import { readReviewContext, type ReviewContext } from "./review-context.ts";
import { aboutSamePrice, rankSlabs } from "./graded/rank.ts";
import { createListingReviewer, currentTerms } from "./listing-review.ts";
import { inspectDetails, inspectDetailsForReview, parseCardSearch, SearchInputError } from "./card-search.ts";
import { listingSourceFingerprint } from "./listing-source.ts";
import { resolvePkmnPricesCatalog } from "./catalog/pkmnprices-catalog.ts";
import { DEFAULT_VARIANT, pricedPrinting, type PricedPrinting } from "./catalog/priced-printing.ts";
import { pkmnPricesGet } from "../pricing/pkmnprices.ts";
import { PriceResearchBudgetError, withPriceResearchSignal } from "../pricing/research-budget.ts";

export const MARKET_CONTEXT_BUDGET_MS = 15_000;
export const VERIFY_ROUNDS = 10, VERIFY_MAX_COPIES = 60;
/** Copies re-graded by the stronger model before the picks are chosen (December 18 decision). */
export const VERIFY_FRONT_COUNT = 20;
const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === "object" && !Array.isArray(value);
export class DealEvaluationError extends Error {}
/** `held`: the offer is this search's own saved copy, a delivery quote recovered along the way included. It can be
 * compared for as long as the search keeps it, so a long search doesn't drop it: picks are read live before they show. */
export type Candidate = { details: ListingDetails; review: ListingReview; held?: boolean };
/** The offers whose price was read again before the picks were shown. The day's asking prices use them; the page never sees them. */
export const finalOffers = new WeakMap<DealEvaluation, { attempted: ReadonlySet<string>; checked: ReadonlyMap<string, Candidate> }>();
interface Dependencies {
    ready(): Promise<void>;
    context(searchId: string, listingId: string): Promise<ReviewContext | null>;
    details(listingId: string, signal?: AbortSignal): Promise<ListingDetails>;
    /** A finalist must be checked with getItem, not the held search page. */
    finalist(listingId: string, signal?: AbortSignal): Promise<ListingDetails>;
    verifyEnabled: boolean;
    /** This search's own result for a raw copy, read instead of one getItem per compared copy. */
    summary(listingId: string): ListingDetails | null | Promise<ListingDetails | null>;
    market(criteria: Required<CardSearchRequest>, reviews: readonly ListingReview[], signal?: AbortSignal): Promise<MarketComparison[]>;
    /** What one printing sells for in each condition. */
    prices(exact: Required<CardSearchRequest>, criteria: Required<CardSearchRequest>, signal?: AbortSignal): Promise<ConditionPrices | null>;
    marketDeadline(milliseconds: number): AbortSignal;
    destination(): string | null;
    now(): Date;
    verify(input: { searchId: string; listingId: string; criteria: Required<CardSearchRequest>; mode: "verify" }, signal?: AbortSignal): Promise<ListingReview>;
    /** The strong grade of a copy from all its photos. Null when there is no new one. */
    everyPhoto(searchId: string, listingId: string, signal: AbortSignal): Promise<ListingReview | null>;
}
/** How many copies in one search get that look. Each costs about five cents, and most searches need two or three. */
const PHOTO_LOOKS = 10;
const MOST_PICKS = 5, ROUNDS = 30;
function input(value: unknown) {
    if (!object(value) || Object.keys(value).some(key => !["searchId", "criteria", "listingIds"].includes(key)) ||
        typeof value.searchId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.searchId) ||
        !Array.isArray(value.listingIds) || value.listingIds.length < 1 || value.listingIds.length > SEARCH_POOL_SIZE ||
        value.listingIds.some(id => typeof id !== "string" || !/^v1\|\d{9,15}\|0$/.test(id)) || new Set(value.listingIds).size !== value.listingIds.length)
        throw new SearchInputError("Choose reviewed listings from the same current search to compare.");
    return { searchId: value.searchId as string, criteria: parseCardSearch(value.criteria), listingIds: value.listingIds as string[] };
}
/** The photo and seller checks a copy must pass to be shown, apart from its offer and quote.
 * The auctions search (server/auctions) shows an auction only when it passes these too. */
export function passesPhotoChecks(details: ListingDetails, review: ListingReview, criteria: Required<CardSearchRequest>, now: number): boolean {
    if (criteria.grader === "raw") {
        const assessment = review.conditionAssessment;
        if (!recommendable(review) || assessment?.findings.some(observedCrease) && assessment.condition !== "damaged") return false;
        // Check the held title before choosing, and the full seller disclosure on the fresh finalist details.
        if (!sellerWordsAllow(details, review)) return false;
    }
    if (!supportedReview(review, criteria, true) || details.id !== review.listingId) return false;
    const checked = inspectDetailsForReview(details, criteria, now, review.resolvedIdentity, photosShowNoStamp(review.printingAssessment, review.photos));
    return !checked.excluded && !unresolvedRefreshReasons(review, checked.reasons).some(reason =>
        /below 95|disagree|special printing|qualifier|premium grading|availability|printing is not confirmed|requested year is not confirmed/i.test(reason));
}
export function current(candidate: Candidate, criteria: Required<CardSearchRequest>, destination: string | null, clock: number, allowHeldSummary = false): boolean {
    const { details, review } = candidate, terms = review.refreshedTerms;
    const quoteTime = Date.parse(details.retrievedAt ?? terms?.checkedAt ?? "");
    // Development replay judges each saved quote at the moment eBay gave it.
    const now = replayIgnoresCacheAge() && Number.isFinite(quoteTime) ? quoteTime : clock;
    if (!terms ||
        listingSourceFingerprint(details) !== review.sourceFingerprint || details.shippingDestination !== destination || terms.shippingDestination !== destination ||
        terms.availability !== "ACTIVE" || details.availability !== "ACTIVE" ||
        !Number.isFinite(quoteTime) || now - quoteTime > (allowHeldSummary && candidate.held ? SUMMARY_MAX_AGE_MS : OFFER_QUOTE_MAX_AGE_MS) || quoteTime > now + 30_000 ||
        details.price !== terms.price || details.shipping !== terms.shipping || terms.price === null || terms.shipping === null || terms.total === null ||
        !Number.isFinite(terms.price) || !Number.isFinite(terms.shipping) || !Number.isFinite(terms.total) || terms.price <= 0 || terms.shipping < 0 ||
        Math.round((terms.price + terms.shipping) * 100) !== Math.round(terms.total * 100) ||
        criteria.minPrice !== null && terms.total < criteria.minPrice || criteria.maxPrice !== null && terms.total > criteria.maxPrice) return false;
    return passesPhotoChecks(details, review, criteria, now);
}
/** Why a copy failed `current`, for the server log. */
function leftOutReason({ details, review }: Candidate, criteria: Required<CardSearchRequest>, now: number): string {
    const terms = review.refreshedTerms;
    if (listingSourceFingerprint(details) !== review.sourceFingerprint) return "listing changed";
    if (details.price !== terms?.price || details.shipping !== terms?.shipping) return `price changed: ${terms?.price} + ${terms?.shipping} to ${details.price} + ${details.shipping}`;
    if (details.availability !== "ACTIVE") return "not for sale";
    if (criteria.grader === "raw") {
        const { confidence, coverage } = review.conditionAssessment ?? {};
        if (!recommendable(review)) return `unsure grade: confidence ${confidence}, front ${coverage?.front}, back ${coverage?.back}`;
        if (!sellerWordsAllow(details, review)) return `seller's words: ${damagingWords([details.title, ...details.conditionNotes])}`;
    }
    if (!supportedReview(review, criteria, true)) return "photo check";
    const { excluded, reasons } = inspectDetailsForReview(details, criteria, now, review.resolvedIdentity, photosShowNoStamp(review.printingAssessment, review.photos));
    return excluded || reasons.length ? `listing details: ${reasons.join(" ")}`.slice(0, 300) : "quote";
}
/** The review with its condition decided on the live listing: its seller's word there, and several copies for sale.
 * Search results give neither. Machamp 8/102, December 25: the best pick said "Moderately played" beside its seller's "Heavily played". */
export function forListing(review: ListingReview, details: ListingDetails): ListingReview {
    const shown = review.conditionAssessment;
    // Words that rule a copy out are judged against the condition its photos earned.
    if (!shown || !sellerWordsAllow(details, review)) return review;
    // The photos are held to today's words, not to what an older or shorter version of the listing had already made of them.
    const seen = review.photoAssessment ?? shown, box = knownBox([details.cardCondition, review.listingSnapshot?.condition], shown.summary);
    const sellers = withinSellerCeiling(seen, details.title, box), capped = sellers === seen ? seen : agreeingNotes(sellers);
    const told = unseenCrease([details.title, ...details.conditionNotes], capped) && !capped.summary.includes(SELLER_CREASE)
        ? { ...capped, summary: `${capped.summary} ${SELLER_CREASE}`.trim() } : capped;
    const held = withinSeveralCopies(told, details.copies, details.title, box);
    if (JSON.stringify(held) === JSON.stringify(shown)) return review;
    // The word is kept with the check, so opening it again later comes to the same condition.
    const { photoAssessment: _, ...rest } = review, listingSnapshot = review.listingSnapshot && box ? { ...review.listingSnapshot, condition: box } : review.listingSnapshot;
    return { ...rest, ...(listingSnapshot && { listingSnapshot }), conditionAssessment: held, ...(capped !== seen && { photoAssessment: seen }) };
}
const dollars = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
const conditionText = (candidate: Candidate) => candidate.review.conditionAssessment!.condition!.replace(/-/g, " ");
const gradeAndPrice = (candidate: Candidate, total: number) => !PHOTO_GRADES_SHOWN ? `Its condition is ${conditionText(candidate)}, at ${dollars(total)} delivered.` : `Our photo grade is ${rawGradeText(candidate)}, ${candidate.review.conditionAssessment!.condition!.replace(/-/g, " ")}, at ${dollars(total)} delivered.`;
/** "PSA 8". Older saved checks gave one grade out of 10 for no company. Always said with "our photo grade": PSA never saw the card. */
const rawGradeText = (candidate: Candidate) => { const { grade } = candidate.review.conditionAssessment!; return Object.hasOwn(candidate.review.conditionAssessment!, "cgcGrade") ? `PSA ${grade}` : `${grade}/10`; };
const wear = { "none-visible": 0, trace: 0.5, minor: 1, moderate: 2, major: 3, unassessable: Infinity };
function visibleWear(row: Pick<Candidate, "review">, area: string) {
    const a = row.review.conditionAssessment!;
    if (area === "surface" && !a.coverage.surface) return Infinity;
    const cited = a.findings.filter(f => f.area === area && f.photoIndices.some(i => row.review.photos.some(p => p.index === i)));
    return cited.length ? Math.max(...cited.map(f => wear[f.severity])) : Infinity;
}

export function rawOffer(review: ListingReview, seller = review.refreshedTerms?.seller?.username): RawOffer | null {
    const a = review.conditionAssessment, t = review.refreshedTerms;
    if (!seller || !a?.condition || !t?.price || !t.total || t.shipping == null ||
        !recommendable(review) || a.findings.some(observedCrease) || a.condition === "damaged") return null;
    const band = ({ "near-mint": "NM", mint: "NM", "lightly-played": "LP", "moderately-played": "MP", "heavily-played": "HP" } as const)[a.condition];
    const level = (area: string) => {
        const value = visibleWear({ review }, area);
        return Number.isFinite(value) ? value : null;
    };
    const cited = new Set(a.findings.filter(f => f.severity !== "unassessable").flatMap(f => f.photoIndices));
    const views = review.photos.filter(photo => cited.has(photo.index)).length;
    return { id: review.listingId, seller: seller.toLowerCase(), price: t.price, shipping: t.shipping, total: t.total,
        band, mint: a.condition === "mint", limitedViews: !!review.backBorderRisk || !a.coverage.surface ||
            (a.confidence !== "high" && views <= 2), surface: level("surface"), corners: level("corners"), edges: level("edges") };
}

function usableConditionText(value: string | undefined): string | null {
    const detail = value?.trim().replace(/[.!?]+$/, "");
    return detail && detail.length <= 400 && !/\$|\b(?:usd|worth|profit|guarantee|guaranteed|resale|psa|cgc|bgs)\b/i.test(detail) ? detail : null;
}
function citedCondition(candidate: Candidate): string {
    const assessment = candidate.review.conditionAssessment!;
    // The best-supported finding (most cited photos, stable source order), never the most flattering severity.
    const [selected] = assessment.findings.map(finding => ({ finding, text: usableConditionText(finding.detail) }))
        .filter(row => row.finding.severity !== "unassessable" && row.text).sort((a, b) => b.finding.photoIndices.length - a.finding.photoIndices.length);
    return settledText(selected?.text ?? "") || settledText(usableConditionText(assessment.summary) ?? "") || `Assessed condition: ${assessment.condition!.replace(/-/g, " ")}`;
}
/** What supports a pick: a finding from its photos, what its seller says against it, and its price. */
function reasonFor(candidate: Candidate, total: number, only = false): string {
    const { summary, confidence } = candidate.review.conditionAssessment!, told = summary.includes(SELLER_CREASE) ? ` ${SELLER_CREASE}` : "";
    return `${citedCondition(candidate)}.${told} ${gradeAndPrice(candidate, total)}${only ? " The only fully reviewed option in this search." : ""}${confidence === "low" ? " Assessment confidence is low." : ""}`;
}
/** The copies to show, best buy first (final-order.ts), and every compared copy in that order. `lost`: how many of the shown ones turned
 * out to be gone. Their places stay empty, so a weaker copy never fills in for a better one. */
export function recommendations(pool: readonly Candidate[], criteria: Required<CardSearchRequest>,
    pricesOf: (candidate: Candidate) => ConditionPrices | null = () => null, lost = 0): { picks: DealRecommendation[]; order: string[] } {
    const order = finalOrder(pool, pricesOf, isModernSet(criteria.set)).map(({ row }) => row);
    const picks = shownOf(order, Math.max(1, MOST_PICKS - lost)).map((candidate, index): DealRecommendation => {
        const total = candidate.review.refreshedTerms!.total!;
        return { listingId: candidate.details.id, label: index ? "good-deal" : "best-overall", reason: reasonFor(candidate, total, pool.length === 1),
            sourceFingerprint: candidate.review.sourceFingerprint!, total };
    });
    return { picks, order: order.map(row => row.details.id) };
}

let gradeVerifier: ReturnType<typeof createListingReviewer> | undefined;
export function createDealEvaluator(overrides: Partial<Dependencies> = {}) {
    const deps: Dependencies = { ready: assertSqlStorageReady, context: readReviewContext,
        details: getCurrentOfferDetails, finalist: overrides.details ?? getFinalistDetails, verifyEnabled: STRONGER_VERIFY, summary: searchSummaryDetails,
        market: loadDealMarketComparisons, prices: conditionPrices, marketDeadline: AbortSignal.timeout, destination: configuredShippingZip, now: () => new Date(),
        verify: (input, signal) => (gradeVerifier ??= createListingReviewer())(input, signal), everyPhoto: gradeEveryPhoto, ...overrides };
    return async (value: unknown, signal?: AbortSignal): Promise<DealEvaluation> => {
        const { searchId, criteria, listingIds } = input(value);
        signal?.throwIfAborted();
        return withShippingDestination(() => withProviderContext({ searchId, feature: "find" }, () => withAiUsageContext({ searchId, rawSearch: criteria.grader === "raw" }, async () => {
            await deps.ready(); signal?.throwIfAborted();
            const destination = deps.destination(), now = deps.now();
            let cursor = 0, failure: unknown;
            const accepted: Candidate[] = [];
            const leftOut = (listingId: string, why: string) => console.info("copy-left-out", { searchId, listingId, why });
            const gradedOffers: NonNullable<DealEvaluation["gradedOffers"]> = [];
            // Trusted receipts first, then cached current details; client grades,
            // descriptions and prices never enter the selection authority.
            async function worker() {
                while (!failure && cursor < listingIds.length) {
                    try {
                        signal?.throwIfAborted();
                        const id = listingIds[cursor++]!, saved = await deps.context(searchId, id);
                        signal?.throwIfAborted();
                        if (failure || !saved || dealCriteriaKey(saved.criteria) !== dealCriteriaKey(criteria) || !supportedReview(saved.review, criteria, true)) continue;
                        let details: ListingDetails;
                        let held = false;
                        try {
                            const summary = criteria.grader === "raw" ? await deps.summary(id) : null;
                            held = Boolean(summary);
                            details = summary ?? await deps.details(id, signal);
                        }
                        catch (error) {
                            signal?.throwIfAborted();
                            // At the search's eBay call cap, a copy without a held result is left out of the comparison.
                            if (searchCapReached(error)) continue;
                            if (error instanceof SpendingLeaseError || error instanceof StorageUnavailableError || error instanceof EbayAuthenticationError || ebayRateLimited(error) || ebayBudgetFailure(error)) throw error;
                            // A removed/unavailable copy must not cancel comparison of other current copies.
                            continue;
                        }
                        signal?.throwIfAborted();
                        const candidate: Candidate = { details, review: saved.review, held };
                        if (criteria.grader !== "raw") {
                            const prior = saved.review.refreshedTerms;
                            if (!prior || prior.shippingDestination !== destination || details.id !== id || saved.review.listingId !== id) continue;
                            const changed = details.price !== prior.price || details.shipping !== prior.shipping;
                            // Reuse the label only if the same listing evidence passes current()
                            // with the new quote. Never promote an older or undated price change.
                            const terms = currentTerms(details, prior.checkedAt, destination);
                            const dated = (!changed || !!details.retrievedAt) && Date.parse(terms.checkedAt) >= Date.parse(prior.checkedAt);
                            candidate.review = { ...saved.review, refreshedTerms: terms };
                            const offerAvailable = dated && current(candidate, criteria, destination, now.getTime());
                            gradedOffers.push({ listingId: id, sourceFingerprint: listingSourceFingerprint(details),
                                refreshedTerms: dated ? terms : prior, offerAvailable,
                                reasons: offerAvailable ? [] : [changed ? "The price changed and the new offer could not be verified within your search limits."
                                    : "This offer could not be confirmed at the final price check."] });
                            if (offerAvailable) accepted.push(candidate);
                        } else if (current(candidate, criteria, destination, now.getTime(), true)) accepted.push(candidate);
                        else leftOut(id, leftOutReason(candidate, criteria, now.getTime()));
                    } catch (error) { failure ??= error; }
                }
            }
            await Promise.all(Array.from({ length: Math.min(4, listingIds.length) }, worker));
            if (failure) throw failure;
            signal?.throwIfAborted();
            const ambiguous = criteria.grader === "raw" ? ambiguousGalleryIds() : null;
            const candidates = accepted.filter(row => !ambiguous?.has(row.details.id)).sort((a, b) => a.details.id.localeCompare(b.details.id));
            const result: DealEvaluation = { status: "insufficient-evidence", searchId, criteriaKey: dealCriteriaKey(criteria), shippingDestination: destination,
                checkedAt: now.toISOString(), basis: "current-offer-comparison", recommendations: [],
                ...(gradedOffers.length && { gradedOffers }),
                evaluatedListingIds: candidates.map(row => row.details.id), excludedListingIds: listingIds.filter(id => !candidates.some(row => row.details.id === id)),
                evidence: candidates.map(row => ({ listingId: row.details.id, key: dealEvidenceKey(row.review) })), marketComparisons: [],
                notice: "No fully reviewed matching offers have current usable terms yet." };
            if (!candidates.length) return result;
            const reviews = candidates.map(row => row.review);
            // Retain every validated offer for repricing, but only look up sales
            // for the graded printing the buyer will actually see.
            if (criteria.grader !== "raw") result.recommendations = rankSlabs(reviews);
            const marketReviews = criteria.grader === "raw" ? reviews
                : reviews.filter(row => row.listingId === result.recommendations[0]?.listingId);
            let marketUnavailable = false;
            /** What each copy's own printing sells for in each condition. */
            const pricesOf = new Map<string, ConditionPrices | null>(), printingOf = (review: ListingReview) => {
                const exact = marketPrinting(criteria, review);
                return exact && { exact, key: `${exact.edition}|${exact.finish}` };
            };
            const lookUpPrices = async (signal: AbortSignal) => {
                const printings = new Map(criteria.grader === "raw" ? reviews.flatMap(review => { const found = printingOf(review); return found ? [[found.key, found.exact] as const] : []; }) : []);
                await Promise.all([...printings].map(async ([key, exact]) => pricesOf.set(key, await deps.prices(exact, criteria, signal).catch(error => {
                    if (error instanceof StorageUnavailableError || error instanceof PriceResearchBudgetError && error.reason !== "LIMIT" && error.reason !== "ACCOUNT") throw error;
                    // The usual gaps between conditions still order the copies.
                    console.warn("condition-prices-missing", { searchId, error: error instanceof Error ? error.name : "unknown" });
                    return null;
                }))));
            };
            try {
                // Load deduplicated, optional sale context before the decision.
                // Await cleanup/accounting instead of abandoning provider work.
                const deadline = deps.marketDeadline(MARKET_CONTEXT_BUDGET_MS);
                const marketSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
                marketSignal.throwIfAborted();
                const [market, prices] = await Promise.allSettled([deps.market(criteria, marketReviews, marketSignal), lookUpPrices(marketSignal)]);
                if (prices.status === "rejected") throw prices.reason;
                if (market.status === "rejected") throw market.reason;
                result.marketComparisons = market.value;
                marketUnavailable = marketSignal.aborted;
            } catch (error) {
                if (error instanceof StorageUnavailableError || (error instanceof PriceResearchBudgetError &&
                    error.reason !== "LIMIT" && error.reason !== "ACCOUNT")) throw error;
                signal?.throwIfAborted();
                marketUnavailable = true;
            }
            signal?.throwIfAborted();
            if (criteria.grader !== "raw") {
                // How far this slab's own sales spread says which prices are about the same, and so when a clean case comes first.
                const market = result.marketComparisons.find(row => row.applicability === "certified-grade");
                if (market) result.recommendations = rankSlabs(reviews, aboutSamePrice(market.sales, market.median));
                result.status = "complete";
                result.notice = "The best deal and any runner-up share the same printing, grader and grade." +
                    (marketUnavailable ? " Some recorded sales are unavailable." : "");
                return result;
            }
            // Phase 3: order the assessed copies by what each is likely worth for its cost.
            const sold = (key: string) => pricesFromSales(result.marketComparisons.find(row => row.grader === "raw" && `${row.identity.edition}|${row.identity.finish}` === key), isModernSet(criteria.set));
            const lost = new Set<string>();
            const choose = (pool: Candidate[]) => {
                const chosen = recommendations(pool, criteria, row => { const key = printingOf(row.review)?.key; return key ? pricesOf.get(key) ?? sold(key) : null; }, lost.size);
                sentComparisons.set(result, [...sentComparisons.get(result) ?? [], { order: chosen.order, copies: pool.map(row => ({ id: row.details.id,
                    total: row.review.refreshedTerms!.total, psa: row.review.conditionAssessment!.grade, cgc: row.review.conditionAssessment!.cgcGrade ?? null })) }]);
                return chosen;
            };
            // Second opinion: the stronger model re-grades the copies that lead the order,
            // and its grades replace the first ones. The first model grades generously, so re-graded copies often fall and
            // unchecked ones rise into the front: the front is ranked again until its copies are
            // all re-graded. The picks are then chosen, and any unchecked pick is re-graded too.
            const checked = new Set<string>(), verifiedReviews: ListingReview[] = [];
            let pool = candidates;
            // Measurement overrides; the defaults are the December 18 decision.
            const frontCount = !STRONGER_VERIFY ? 0 : Number(process.env.POKESCOUT_VERIFY_FRONT) || VERIFY_FRONT_COUNT, maxCopies = Number(process.env.POKESCOUT_VERIFY_MAX) || VERIFY_MAX_COPIES;
            const front = () => choose(pool).order.slice(0, frontCount);
            let selected: ReturnType<typeof choose> | null = null;
            for (let round = 0; deps.verifyEnabled && round < VERIFY_ROUNDS && checked.size < maxCopies; round++) {
                const fresh = (selected ? selected.picks.map(pick => pick.listingId) : front()).filter(id => !checked.has(id))
                    .slice(0, maxCopies - checked.size);
                if (!fresh.length) {
                    if (selected) break;
                    selected = choose(pool);
                    continue;
                }
                fresh.forEach(id => checked.add(id));
                const corrected = (await Promise.all(fresh.map(listingId => deps.verify({ searchId, listingId, criteria, mode: "verify" }, signal)
                    .catch(error => {
                        if (signal?.aborted) throw error;
                        const guard = aiSpendingFailure(error);
                        if (guard instanceof SearchCostLimitError) result.verificationLimited = true;
                        else if (guard) throw guard;
                        else result.verificationLimited = true;
                        return null;
                    }))))
                    .filter((review): review is ListingReview => {
                        if (!review) return false;
                        const before = pool.find(row => row.details.id === review.listingId)?.review;
                        return Boolean(before && dealEvidenceKey(review) !== dealEvidenceKey(before));
                    });
                signal?.throwIfAborted();
                if (corrected.length) {
                    verifiedReviews.push(...corrected);
                    pool = pool.map(row => ({ ...row, review: corrected.find(review => review.listingId === row.details.id) ?? row.review }))
                        .filter(row => current(row, criteria, destination, now.getTime(), true));
                }
                if (selected && corrected.length) selected = choose(pool);
            }
            selected ??= choose(pool);
            // The live reads share the original 30-call budget. Never present a search-page snapshot as a current offer.
            const limitFinalists = createLimiter(4);
            const checkedOffers = new Map<string, Candidate>();
            const attemptedFinalists = new Set<string>();
            /** Each finalist is read live once, whatever is compared again afterwards. */
            const liveReads = new Map<string, { details: ListingDetails; receivedAt: Date } | null>();
            let finalReadsBlocked = false;
            /** Copies whose price, shipping or seller's word changed since they were compared. They are compared again. */
            const changedNow = new Map<string, Candidate>();
            const verifyPick = async (pick: DealRecommendation) => {
                // A copy already read live needs no further call.
                if (finalReadsBlocked && !liveReads.get(pick.listingId)) return null;
                attemptedFinalists.add(pick.listingId);
                const prior = pool.find(row => row.details.id === pick.listingId);
                if (!prior || liveReads.get(pick.listingId) === null) return null;
                try {
                    const read = liveReads.get(pick.listingId) ?? { details: await deps.finalist(pick.listingId, signal), receivedAt: deps.now() };
                    signal?.throwIfAborted();
                    liveReads.set(pick.listingId, read);
                    const { details, receivedAt } = read;
                    if (details.fromSearchSummary) { leftOut(pick.listingId, "no live read"); return null; }
                    const terms = currentTerms(details, receivedAt.toISOString(), destination);
                    // A price change needs a new comparison, not an old place
                    // at new terms. Changed photos also need review.
                    const review = criteria.grader === "raw" ? forListing(prior.review, details) : prior.review;
                    const moved = { ...prior, held: undefined, details, review: { ...review, refreshedTerms: terms } };
                    const before = prior.review.refreshedTerms, repriced = terms.price !== before?.price || terms.shipping !== before?.shipping;
                    if (review !== prior.review) console.info("listing-lowers-grade", { searchId, listingId: details.id, copies: details.copies, seller: details.cardCondition, before: conditionText(prior), after: conditionText(moved) });
                    // A search result doesn't always say what the listing does about the card's condition.
                    const told = [prior.details, details].map(row => mostItCanBe({ details: row, review: prior.review }));
                    if ((repriced || review !== prior.review || told[0] !== told[1]) && current(moved, criteria, destination, receivedAt.getTime())) {
                        changedNow.set(pick.listingId, moved);
                        return null;
                    }
                    if (repriced) { leftOut(pick.listingId, leftOutReason(moved, criteria, receivedAt.getTime())); return null; }
                    const candidate = { details, review: { ...review, refreshedTerms: terms } };
                    if (!current(candidate, criteria, destination, receivedAt.getTime())) { leftOut(pick.listingId, leftOutReason(candidate, criteria, receivedAt.getTime())); return null; }
                    checkedOffers.set(pick.listingId, candidate);
                    if (details.cardCondition) pick.sellerCondition = details.cardCondition;
                    return pick;
                } catch (error) {
                    signal?.throwIfAborted();
                    if (error instanceof SpendingLeaseError) {
                        finalReadsBlocked = true;
                        throw error;
                    }
                    if (error instanceof StorageUnavailableError || error instanceof EbayAuthenticationError || ebayBudgetFailure(error)?.reason === "ACCOUNTING") throw error;
                    if (ebayBudgetFailure(error) || ebayRateLimited(error)) finalReadsBlocked = true;
                    leftOut(pick.listingId, `live read failed: ${error instanceof Error ? error.name : "unknown"}`);
                    return null;
                }
            };
            // Every shown copy is read live and graded from all its photos before the order is final: a crease often shows only in a photo
            // beyond the front and back. Whatever that changes, the copies are ordered again, until five stand with nothing left unread.
            const looked = new Set<string>(), looksAgain = !replaySavedAiOnly();
            /** Whether the copy can still be bought as compared. A copy that can isn't a finalist yet. */
            const stillThere = async (pick: DealRecommendation) => {
                if (await verifyPick(pick)) { attemptedFinalists.delete(pick.listingId); checkedOffers.delete(pick.listingId); return true; }
                if (changedNow.has(pick.listingId)) attemptedFinalists.delete(pick.listingId);
                else if (!finalReadsBlocked) liveReads.set(pick.listingId, null);
                return false;
            };
            const unseenPhotos = ({ review, details }: Candidate) => looksAgain && !review.cautiousGrade && !(review.strongGrade && sawEveryPhoto(review)) && !looked.has(details.id);
            /** Grades a pick from all its photos. The copy with its new grade, when that changed it. */
            const lookAgain = async (row: Candidate): Promise<Candidate | null> => {
                const graded = await deps.everyPhoto(searchId, row.details.id, signal ?? new AbortController().signal).catch(error => {
                    signal?.throwIfAborted();
                    if (!(aiSpendingFailure(error) instanceof SearchCostLimitError)) throw error;
                    // At the search's cost limit the picks stand on the photos already read.
                    result.verificationLimited = true;
                    return null;
                });
                signal?.throwIfAborted();
                console.info("best-deal-photos", { searchId, listingId: row.details.id, best: row.details.id === selected!.picks[0]?.listingId,
                    before: conditionText(row), after: graded?.conditionAssessment?.condition ?? null, photos: graded?.strongGradePhotos?.length });
                // The saved check still holds the price from before the last live read.
                const seen = graded && forListing({ ...graded, refreshedTerms: row.review.refreshedTerms }, row.details);
                return seen && dealEvidenceKey(seen) !== dealEvidenceKey(row.review) ? { ...row, review: seen } : null;
            };
            const update = (rows: readonly Candidate[]) => {
                const changed = new Map(rows.map(row => [row.details.id, row]));
                verifiedReviews.push(...rows.map(row => row.review));
                for (const row of rows) if (!current(row, criteria, destination, Math.max(now.getTime(), Date.parse(row.details.retrievedAt ?? "") || 0), true)) lost.add(row.details.id);
                pool = pool.map(row => changed.get(row.details.id) ?? row).filter(row => !lost.has(row.details.id));
            };
            // Each round reads a listing or a gallery it hasn't read before, so the rounds end. The eBay and cost limits end them sooner,
            // and ROUNDS stops a listing whose facts never settle.
            for (let round = 0; round < ROUNDS && selected.picks.length; round++) {
                const gone: string[] = [];
                await Promise.all(selected.picks.map(pick => limitFinalists(async () => {
                    if (!await stillThere(pick) && !changedNow.has(pick.listingId) && !finalReadsBlocked) gone.push(pick.listingId);
                })));
                if (changedNow.size || gone.length) {
                    for (const { details, review } of changedNow.values()) console.info("copy-changed", { searchId, listingId: details.id, total: review.refreshedTerms!.total });
                    gone.forEach(id => lost.add(id));
                    update([...changedNow.values()]);
                    changedNow.clear();
                    selected = choose(pool);
                    continue;
                }
                const shown = new Set(selected.picks.map(pick => pick.listingId));
                const unseen = result.verificationLimited ? [] : pool.filter(row => shown.has(row.details.id) && unseenPhotos(row)).slice(0, PHOTO_LOOKS - looked.size);
                if (!unseen.length) break;
                unseen.forEach(row => looked.add(row.details.id));
                const regraded = (await Promise.all(unseen.map(row => limitFinalists(() => lookAgain(row))))).filter(row => row !== null);
                if (!regraded.length) continue;
                update(regraded);
                selected = choose(pool);
            }
            const recordPool = () => {
                result.verifiedReviews = verifiedReviews;
                result.evaluatedListingIds = pool.map(row => row.details.id);
                result.excludedListingIds = listingIds.filter(id => !pool.some(row => row.details.id === id));
                result.evidence = pool.map(row => ({ listingId: row.details.id, key: dealEvidenceKey(row.review) }));
            };
            if (verifiedReviews.length || lost.size) recordPool();
            const checkedPicks = await Promise.all(selected.picks.map(pick => limitFinalists(() => verifyPick(pick))));
            // A recovered quote may expire while slower reads finish.
            // Recheck locally at one decision time, without opening more reads.
            const finalAt = deps.now();
            finalOffers.set(result, { attempted: attemptedFinalists, checked: checkedOffers });
            for (const [id, candidate] of checkedOffers) {
                if (current(candidate, criteria, destination, finalAt.getTime())) continue;
                checkedOffers.delete(id);
            }
            const verified = checkedPicks.filter((pick): pick is DealRecommendation => pick !== null && checkedOffers.has(pick.listingId));
            const confirmedIds = new Set(verified.map(pick => pick.listingId));
            const lostFinalist = lost.size > 0 || verified.length !== checkedPicks.length;
            if (lostFinalist) {
                // The client uses the evaluated pool for "Cheapest that passed".
                const passed = (id: string) => !attemptedFinalists.has(id) || confirmedIds.has(id);
                result.evaluatedListingIds = result.evaluatedListingIds.filter(passed);
                result.evidence = result.evidence.filter(item => passed(item.listingId));
                const dropped = [...attemptedFinalists].filter(id => !passed(id));
                droppedFinalists.set(result, dropped);
                result.excludedListingIds.push(...dropped.filter(id => !result.excludedListingIds.includes(id)));
            }
            const assessments = new Map(pool.map(row => [row.details.id, row.review.conditionAssessment!]));
            result.recommendations = verified.map((pick, index) => ({ ...pick, label: index === 0 ? "best-overall" : "good-deal" }));
            // Compare against the actual winner, after withdrawals and verification.
            const winner = result.recommendations[0];
            if (winner) for (const pick of result.recommendations) {
                Object.assign(pick, pickWording(assessments.get(pick.listingId)!, dollars(pick.total),
                    pick === winner ? undefined : assessments.get(winner.listingId)));
            }
            result.checkedAt = finalAt.toISOString();
            if (winner && criteria.grader === "raw") {
                // Only rechecked recommendations. Rejected alternates cannot move the estimate.
                const asOf = result.checkedAt;
                trackMarket(result, miss => {
                    if (!destination) return miss("no-reliable-subject");
                    const peers: VerifiedPeer[] = [];
                    for (const pick of result.recommendations) {
                        const row = checkedOffers.get(pick.listingId);
                        if (!row || !row.details.seller?.username || row.details.buyingOption !== "FIXED_PRICE") continue;
                        const exact = marketPrinting(criteria, row.review);
                        const a = row.review.conditionAssessment;
                        const offer = rawOffer(row.review, row.details.seller.username);
                        if (!exact || exact.edition === "any" || exact.finish === "any" ||
                            !a?.coverage.front || !a.coverage.back || !offer || offer.total !== pick.total) continue;
                        const cited = new Set(a.findings.filter(f => f.severity !== "unassessable").flatMap(f => f.photoIndices));
                        const twoViews = a.confidence === "medium" && !row.review.backBorderRisk && a.coverage.surface &&
                            new Set(row.review.photos.filter(photo => cited.has(photo.index)).map(photo => photo.index)).size === 2;
                        peers.push({ ...offer, twoViews, eligible: true, destination, quotedAt: row.review.refreshedTerms!.checkedAt,
                            sellerWarning: sellerDamageWarning(row.details.title, row.details.cardCondition),
                            identity: { name: exact.name, set: exact.set, number: exact.number, edition: exact.edition, finish: exact.finish } });
                    }
                    const subject = peers.find(o => o.id === winner.listingId);
                    if (!subject) return miss("no-reliable-subject");
                    return finalistForecast(asOf, result.marketComparisons, subject, peers, miss);
                });
            }
            // What each compared copy cost and was graded, and the place it took in the order, so a cheaper copy that wasn't picked can be explained later.
            if (criteria.grader === "raw") console.info("final-comparison", JSON.stringify({ searchId, order: selected.order, copies: pool.map(row => ({ id: row.details.id, total: row.review.refreshedTerms!.total,
                condition: row.review.conditionAssessment!.condition, ...(row.review.backBorderRisk && { backEdge: "hard to see" }),
                pick: result.recommendations.findIndex(pick => pick.listingId === row.details.id) + 1 || undefined })) }));
            result.status = result.recommendations.length ? "complete" : "insufficient-evidence";
            result.notice = result.recommendations.length ? "These picks compare the supported condition and current total of the checked offers. This is a relative buying choice within the search sample, not a resale valuation."
                : "No matching offers passed the final price and availability check.";
            if (lostFinalist && result.recommendations.length) result.notice += " Some selected offers were left out after the final check.";
            if (marketUnavailable) result.notice += " Some matched recorded-sale context is unavailable for this search.";
            signal?.throwIfAborted();
            return result;
        })));
    };
}

type SaleGroup = { grader: "raw" | "PSA" | "CGC" | "BGS"; grade: string | null };
// Bind the catalog row privately. The displayed comparison's name and set
// come from the search form and must not be copied into observations.
export const comparisonPrintings = new WeakMap<readonly MarketComparison[], Map<string, PricedPrinting>>();

/** Official contract: https://www.pkmnprices.com/docs/ebay-listings. A recorded
 * sale is not a shipped asking total; uncertain attribution/price/tier is excluded. */
export function parseDealSales(value: unknown, group: SaleGroup, criteria: Required<CardSearchRequest>, checkedAt: string,
    catalogVariant?: string): MarketComparison | null {
    if (!object(value) || !Array.isArray(value.data) || value.data.length > 8 || !criteria.set || !criteria.number.includes("/") ||
        criteria.finish === "any" || criteria.edition === "any") return null;
    const seen = new Set<number>(), now = Date.parse(checkedAt), sales: MarketSale[] = [];
    const expectedVariant = (catalogVariant ?? DEFAULT_VARIANT[criteria.finish]).toLowerCase();
    for (const row of value.data) {
        if (!object(row) || !Number.isSafeInteger(row.id) || row.id <= 0 || seen.has(row.id) || row.attribution !== "exact" || row.currency !== "USD" ||
            typeof row.price !== "number" || !Number.isFinite(row.price) || !Number.isSafeInteger(Math.round(row.price * 100)) || row.price <= 0 ||
            !["auction", "fixed_price", "best_offer_accepted"].includes(row.sale_type) || row.grade_qualifier !== null ||
            typeof row.title !== "string" || row.title.length > 500 || typeof row.sold_at !== "string" || !Number.isFinite(Date.parse(row.sold_at)) ||
            Date.parse(row.sold_at) > now || now - Date.parse(row.sold_at) > 90 * 86_400_000 ||
            typeof row.variant !== "string" || !expectedVariant || row.variant.toLowerCase() !== expectedVariant ||
            (group.grader === "raw" ? row.grader !== null || row.grade !== null : row.grader !== group.grader || String(row.grade) !== group.grade)) continue;
        const numbers = row.title.match(/\b[a-z]*\d+[a-z]*\s*\/\s*[a-z]*\d+[a-z]*\b/ig) ?? [];
        if (!numbers.some((number: string) => compareCardNumbers(number, criteria.number) === true) ||
            numbers.some((number: string) => compareCardNumbers(number, criteria.number) === false) ||
            /\b(lot|bundle|proxy|replica|custom|reprint|anniversary|celebrations|pristine|black label|qualifier|autograph|signed|stamped)\b/i.test(row.title)) continue;
        const titleEdition = /\b(?:1st|first)[ -]edition\b/i.test(row.title) ? "first-edition" : /\bshadowless\b/i.test(row.title) ? "shadowless" : /\bunlimited\b/i.test(row.title) ? "unlimited" : null;
        if ((titleEdition ?? (isOneEditionSet(criteria.set) ? "unlimited" : null)) !== criteria.edition || criteria.year && !new RegExp(`\\b${criteria.year}\\b`).test(row.title)) continue;
        const titleGrades = [...row.title.matchAll(/\b(PSA|CGC|BGS)\s*(?:grade\s*)?(\d{1,2}(?:\.5)?)\b/ig)];
        if (group.grader === "raw" ? titleGrades.length > 0 || /\b(?:psa|cgc|bgs|graded|slab)\b/i.test(row.title) && !/\bungraded\b/i.test(row.title) :
            !titleGrades.length || titleGrades.some(match => match[1]!.toUpperCase() !== group.grader || Number(match[2]) !== Number(group.grade))) continue;
        let url: URL;
        try { url = new URL(row.listing_url); } catch { continue; }
        if (url.protocol !== "https:" || !["www.ebay.com", "ebay.com"].includes(url.hostname) || url.username || url.password || url.port ||
            !/^\/itm\/(?:[^/]+\/)?\d{9,15}\/?$/.test(url.pathname)) continue;
        // Reuse deterministic title identity rules without treating a sale as an
        // active offer. These synthetic transport fields are never returned.
        const identity = inspectDetails({ id: `v1|${url.pathname.match(/\d{9,15}\/?$/)![0].replace(/\/$/, "")}|0`, title: row.title,
            url: url.href, images: [], price: row.price, shipping: null, buyingOption: "FIXED_PRICE", bids: 0, endTime: null,
            availability: "ACTIVE", seller: null, condition: group.grader === "raw" ? "Ungraded" : "Graded", cardCondition: null,
            conditionNotes: [], aspects: group.grader === "raw" ? {} : { "Professional Grader": group.grader, Grade: group.grade! } },
            { ...criteria, condition: "any", grader: group.grader, grade: group.grade ?? "" }, now);
        if (identity.excluded || identity.reasons.some(reason => /disagree|special printing|qualifier|premium grading/i.test(reason))) continue;
        seen.add(row.id);
        sales.push({ id: row.id, title: row.title, price: row.price, currency: "USD", soldAt: row.sold_at, url: url.href, saleType: row.sale_type,
            ...(group.grader === "raw" && { condition: titleCondition(row.title, [criteria.name, criteria.set]) }) });
    }
    if (!sales.length) return null;
    const sorted = sales.map(row => row.price).sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
    return { source: "PKMNPrices", basis: "recorded-sales", identity: { name: criteria.name, number: criteria.number, set: criteria.set,
            finish: criteria.finish as MarketComparison["identity"]["finish"], edition: criteria.edition as MarketComparison["identity"]["edition"] },
        attribution: "exact", applicability: criteria.grader !== "raw" && criteria.grader === group.grader && criteria.grade === group.grade ? "certified-grade" : "reference-only",
        label: group.grader === "raw" ? "Ungraded sales · condition unverified" : `${group.grader} ${group.grade} recorded sales`,
        grader: group.grader, grade: group.grade, condition: null, gradeQualifier: null, currency: "USD", median: Math.round(median * 100) / 100,
        sampleSize: sales.length, periodDays: 90, checkedAt, sales,
        note: group.grader === "raw" ? "Recorded sale prices; shipping and condition are not verified. These do not appraise the offered copy." :
            "Certified cards only, excluding named premium tiers. A raw photo estimate is not this certified grade or a prediction of resale value. Shipping is not established by these prices." };
}

export function marketPrinting(criteria: Required<CardSearchRequest>, review: ListingReview): Required<CardSearchRequest> | null {
    const resolved = (field: "edition" | "finish") => review.resolvedIdentity?.find(value => value.field === field)?.value.toLowerCase().replace(/\s+/g, "-");
    const observedEdition = review.slabLabel?.edition ?? resolved("edition") ?? review.resolvedCriteria?.edition ?? review.printingAssessment?.edition ?? review.identifiedCard?.edition;
    const edition = criteria.edition !== "any" ? criteria.edition : observedEdition === "1st-edition" ? "first-edition"
        // Later sets have one edition, so photos of their cards rarely name it.
        : observedEdition ?? (isOneEditionSet(criteria.set) ? "unlimited" : undefined);
    const finish = criteria.finish !== "any" ? criteria.finish : review.slabLabel?.finish ?? resolved("finish") ?? review.resolvedCriteria?.finish;
    // The selected exact target and an accepted observation are authoritative.
    // Seller titles and an unrestricted edition are not enough for price joins.
    if (!criteria.number.includes("/") || !criteria.set || !["unlimited", "first-edition", "shadowless"].includes(edition ?? "") ||
        !["holo", "reverse-holo", "non-holo"].includes(finish ?? "")) return null;
    return { ...criteria, edition: edition as Required<CardSearchRequest>["edition"], finish: finish as Required<CardSearchRequest>["finish"] };
}

export async function loadDealMarketComparisons(criteria: Required<CardSearchRequest>, reviews: readonly ListingReview[], signal?: AbortSignal,
    dependencies: { catalog: typeof resolvePkmnPricesCatalog; get: typeof pkmnPricesGet; now: () => Date;
        saveSales?: (rows: Observation[]) => void } = {
        catalog: resolvePkmnPricesCatalog, get: pkmnPricesGet, now: () => new Date(), saveSales: rows => observe(() => rows)
    }): Promise<MarketComparison[]> {
    return withPriceResearchSignal(signal, async () => {
        signal?.throwIfAborted();
        const printings = new Map<string, { criteria: Required<CardSearchRequest>; groups: Map<string, SaleGroup> }>();
        for (const review of reviews) {
            const exact = marketPrinting(criteria, review), grade = Number(criteria.grade);
            if (!exact || (criteria.grader === "raw" ? !review.conditionAssessment?.condition : !grade || grade < 1 || grade > 10)) continue;
            const key = JSON.stringify([exact.name.toLowerCase(), normalizeCardNumber(exact.number), setKey(exact.set), exact.edition, exact.finish, exact.year]);
            let plan = printings.get(key);
            if (!plan) { plan = { criteria: exact, groups: new Map() }; printings.set(key, plan); }
            // Sales are shown as context only, never sent to the deal picker: raw
            // searches get raw sales, slab searches the exact company and grade.
            const groups: SaleGroup[] = criteria.grader === "raw" ? [{ grader: "raw", grade: null }] : [{ grader: criteria.grader, grade: criteria.grade }];
            for (const group of groups) plan.groups.set(`${group.grader}:${group.grade}`, group);
        }
        const results: MarketComparison[] = [];
        const bindings = new Map<string, PricedPrinting>();
        comparisonPrintings.set(results, bindings);
        const pages = new Map<string, Promise<unknown>>();
        const preserveFatalFailure = (error: unknown) => {
            if (error instanceof StorageUnavailableError || error instanceof PriceResearchBudgetError) throw error;
        };
        for (const plan of printings.values()) {
            if (signal?.aborted) break;
            const exact = plan.criteria;
            let priced: PricedPrinting | null;
            try { priced = await pricedPrinting(exact, criteria, signal, dependencies.catalog); }
            catch (error) { preserveFatalFailure(error); continue; }
            if (signal?.aborted) break;
            if (!priced || exact.finish === "any" || exact.edition === "any") continue;
            bindings.set(`${exact.edition}:${exact.finish}`, priced);
            const { card, variant } = priced;
            for (const group of plan.groups.values()) {
                if (signal?.aborted) break;
                const query = new URLSearchParams({ graded: String(group.grader !== "raw"), period: "90d", sort: "date_desc", limit: "8",
                    variant, sale_type: "auction,fixed_price,best_offer_accepted", grade_qualifier: "none" });
                if (group.grader !== "raw") { query.set("grader", group.grader); query.set("grade", group.grade!); }
                const path = `/cards/${card.catalogId.slice(11)}/listings/ebay?${query}`;
                try {
                    // Existing transport persists and coalesces these pages;
                    // this map also avoids repeated calls for overlapping plans.
                    let page = pages.get(path);
                    if (!page) { page = dependencies.get(path, 6); pages.set(path, page); }
                    const value = await page;
                    const now = dependencies.now().toISOString();
                    const parsed = parseDealSales(value, group, exact, now, variant);
                    if (parsed) results.push(parsed);
                    if (group.grader === "raw") {
                        rememberPaidPage(results, { catalogId: card.catalogId, name: exact.name, set: exact.set, number: exact.number,
                            edition: exact.edition, finish: exact.finish, variant }, value, now, dependencies.saveSales);
                    }
                } catch (error) { preserveFatalFailure(error); }
            }
        }
        // Return accepted partial context after the optional deadline. The
        // evaluator separately propagates user cancellation before any AI call.
        return results;
    });
}
export const evaluateCurrentDeals = createDealEvaluator();
