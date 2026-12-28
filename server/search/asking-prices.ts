import type { CardSearchResponse } from "../../shared/card-search.ts";
import type { WorkflowOutcome } from "../../shared/search-pipeline.ts";
import type { CardPrinting } from "../../shared/market-value.ts";
import { CONDITION_OUTSIDE_SEARCH, PRICE_OUTSIDE_SEARCH, type ListingReview } from "../../shared/listing-review.ts";
import { sellerConditionClass, sellerDamageWarning } from "../../shared/condition-wording.ts";
import { conditionCode } from "../../shared/photo-grade.ts";
import { observe } from "../db/observations.ts";
import { ambiguousGalleryIds, searchSummaryDetails } from "../ebay/listings.ts";
import { configuredShippingZip, withShippingDestination } from "../ebay/shipping-destination.ts";
import { getProviderContext, withProviderContext } from "../lib/provider-context.ts";
import { withPriceResearchSignal } from "../pricing/research-budget.ts";
import { askDayObservation, summarizeAsks, type AskSummary } from "../value/ask-day.ts";
import type { ObservedAsk } from "../value/ask-evidence.ts";
import { parseCardSearch } from "./card-search.ts";
import { current, finalOffers, marketPrinting, type Candidate } from "./deal-evaluation.ts";
import { resolvePkmnPricesCatalog } from "./catalog/pkmnprices-catalog.ts";
import { pricedPrinting } from "./catalog/priced-printing.ts";

const CATALOG_BUDGET_MS = 30_000;
const defaults = { destination: configuredShippingZip, now: () => new Date(), summary: searchSummaryDetails, ambiguous: ambiguousGalleryIds,
    catalog: resolvePkmnPricesCatalog, save: (row: AskSummary) => observe(() => askDayObservation(row)) };

/** A copy the shopper's own condition or price choice left out still asks a real price. Any other open question keeps it out. */
function openToAnyBuyer(review: ListingReview): ListingReview {
    const open = review.remainingQuestions ?? [];
    return !review.eligibleForComparison && open.length && open.every(question => question === CONDITION_OUTSIDE_SEARCH || question === PRICE_OUTSIDE_SEARCH)
        ? { ...review, eligibleForComparison: true } : review;
}

/** Saves the day's asking prices from every copy whose photos a finished search checked, whether or not it had a pick.
 * It reads no listing again: the offers are the search's own, and a finalist's is the one read last. */
export function createAskSaver(overrides: Partial<typeof defaults> = {}) {
    const deps = { ...defaults, ...overrides };
    return (searchId: string, outcome: Pick<WorkflowOutcome, "criteria" | "reviews" | "evaluation">, data: CardSearchResponse): Promise<void> =>
        withShippingDestination(() => withProviderContext({ searchId, feature: "find" }, async () => {
            const asked = parseCardSearch(outcome.criteria), destination = deps.destination();
            if (asked.grader !== "raw" || !destination) return;
            const criteria = { ...asked, condition: "any" as const, minPrice: null, maxPrice: null };
            const now = deps.now(), asOf = now.toISOString(), final = outcome.evaluation ? finalOffers.get(outcome.evaluation) : undefined;
            const ambiguous = deps.ambiguous(), rows: Candidate[] = [];
            for (const [id, entry] of Object.entries(outcome.reviews)) {
                if (!entry.result || entry.offerChecked === false || ambiguous.has(id)) continue;
                // A finalist that failed its last price check is left out, because its older price no longer holds.
                if (final?.attempted.has(id)) {
                    const checked = final.checked.get(id);
                    if (checked) rows.push(checked);
                    continue;
                }
                const details = await deps.summary(id);
                const row = details && { details, review: openToAnyBuyer(entry.result), held: true };
                if (row && current(row, criteria, destination, now.getTime(), true)) rows.push(row);
            }
            const listings = new Set([...data.verified, ...data.candidates].map(row => row.id));
            const supply = { found: data.totalFound, loaded: data.searched,
                unchecked: [...listings].filter(id => !outcome.reviews[id]?.result && !outcome.reviews[id]?.screened).length };
            const limits = asked.minPrice === null && asked.maxPrice === null ? null : { min: asked.minPrice, max: asked.maxPrice };
            for (const [printing, asks] of await byPrinting(rows, criteria, destination, asOf)) {
                for (const band of new Set(asks.map(ask => ask.band)))
                    // Near Mint includes the Mint copies, as sales do. Mint also gets a row of its own.
                    for (const condition of band === "NM" ? ["NM", "Mint"] as const : [band]) {
                        // Copies whose seller states another condition stay out of the day's row. They get their own, under our grade.
                        const differing = asks.map(ask => ({ ...ask, photoVerified: !ask.photoVerified }));
                        for (const [kind, copies] of [["ask-day", asks], ["differing-ask-day", differing]] as const) {
                            const row = summarizeAsks({ mode: "market", printing, condition, destination, asOf, asks: copies });
                            if (row) deps.save({ ...row, kind, supply, ...(limits && { limits }) });
                        }
                    }
            }
        }));

    async function byPrinting(rows: Candidate[], criteria: ReturnType<typeof parseCardSearch>, destination: string, asOf: string) {
        const printings = new Map<string, CardPrinting | null>(), groups = new Map<CardPrinting, ObservedAsk[]>();
        const signal = AbortSignal.timeout(CATALOG_BUDGET_MS);
        for (const { details, review } of rows) {
            // Photos that couldn't be graded get a stand-in condition. It is safe to show, but it isn't what the copy is.
            if (review.cautiousGrade) continue;
            const exact = marketPrinting(criteria, review);
            const terms = review.refreshedTerms, band = conditionCode(review.conditionAssessment?.condition ?? null);
            if (!exact || !terms || !band || details.buyingOption !== "FIXED_PRICE" || !details.seller?.username ||
                terms.price === null || terms.total === null || !review.conditionAssessment?.coverage.front || !review.conditionAssessment.coverage.back) continue;
            const key = `${exact.edition} ${exact.finish}`;
            if (!printings.has(key)) printings.set(key, await find(exact, criteria, signal));
            const printing = printings.get(key);
            if (!printing) continue;
            const languages = [details.aspects?.Language, ...review.resolvedIdentity?.filter(f => f.field === "language").map(f => f.value) ?? []].filter(Boolean);
            const sellerBand = sellerConditionClass(details.cardCondition);
            const agrees = (!sellerBand || conditionCode(sellerBand) === band) &&
                (!sellerDamageWarning(details.title, details.cardCondition) || band === "HP" || band === "DMG");
            const asks = groups.get(printing) ?? [];
            groups.set(printing, asks);
            asks.push({ id: details.id, seller: details.seller.username, printing, band, photos: review.photos.map(f => f.url),
                mint: review.conditionAssessment.condition === "mint",
                price: terms.price, total: terms.total, shipping: terms.shipping, eligible: true, available: terms.availability === "ACTIVE",
                language: languages.length && languages.every(l => /^(?:en|english)$/i.test(l)) ? "en" : "unknown",
                photoVerified: agrees, format: "fixed", source: details.fromSearchSummary ? "summary" : "final-read", currency: "USD", destination,
                quotedAt: terms.checkedAt, observedAt: asOf, listedAt: details.listedAt ?? details.createdAt ?? null });
        }
        return groups;
    }
    async function find(exact: ReturnType<typeof parseCardSearch>, criteria: ReturnType<typeof parseCardSearch>, signal: AbortSignal): Promise<CardPrinting | null> {
        try {
            const priced = await withPriceResearchSignal(signal, () => pricedPrinting(exact, criteria, signal, deps.catalog));
            // Only the record's own label can name the row. A default one could belong to another printing.
            if (!priced?.labeled || exact.finish === "any" || exact.edition === "any") return null;
            const { card, variant } = priced;
            return { catalogId: card.catalogId, cardId: Number(card.catalogId.slice("pkmnprices-".length)), name: card.name, set: card.set, number: card.number,
                edition: exact.edition, finish: exact.finish, variant, image: null };
        } catch (error) {
            // A missing price key or a stopped price service would otherwise look like a card nobody is selling.
            console.warn("Asking prices not saved: the card's price record couldn't be looked up", { searchId: getProviderContext().searchId, error: error instanceof Error ? error.message : "UnknownError" });
            return null;
        }
    }
}
export const saveAskingPrices = createAskSaver();
