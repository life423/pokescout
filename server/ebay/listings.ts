import { listingSourceFingerprint } from "../search/listing-source.ts";
import { benchmarkEvidence } from "../search/benchmark-evidence.ts";
import { saysOtherCopy } from "../search/exact-copy.ts";

import { structuralDamage } from "../search/structural-damage.ts";
import { stripInspectionAdvice, sellerDisclosesCardTape, sellerDisclosesCardInk, sellerDisclosesCardCrease, sellerDisclosesCardPeel, sellerDisclosesDamagedCondition, sellerDisclosesSevereDamage } from "./card-damage.ts";
import { AsyncResource } from "node:async_hooks";
import { configuredShippingZip, ebayGet, EbayError } from "./api.ts";
import { getProviderContext } from "../lib/provider-context.ts";
import { withShippingDestination } from "./shipping-destination.ts";
import { readCache, writeCache } from "../lib/cache.ts";
import { replayIgnoresCacheAge } from "../lib/dev-replay.ts";
import { ebayUsage, EbayBudgetError } from "./usage.ts";
import { createSharedWork } from "../lib/shared-work.ts";
import { normalizedPhoto, photoEvidenceKey, searchPhotosFitDetails } from "../../shared/listing-evidence.ts";
import type { BuyingOption, Seller } from "../../shared/types.ts";
import { money } from "../../shared/money.ts";
import { SELLER_NOTE, englishCondition, sellerNotes } from "../../shared/ebay-condition-notes.ts";
import { withoutConditionWording } from "../../shared/condition-wording.ts";
import { sellerImageUrls } from "./image-urls.ts";
import { sellerHolderIssue } from "./holder.ts";
import { createHash } from "node:crypto";
import path from "node:path";
import { DATA_DIR } from "../lib/paths.ts";
import { withFileLease } from "../lib/file-lease.ts";
import { createKeyedLock } from "../lib/keyed-lock.ts";

// Preserve the existing cache lifetime and destination-specific keys.
export const DETAILS_MAX_AGE_HOURS = 24 * 7;

const shareDetails = createSharedWork();

// Quotes are destination-specific. Adding/changing a ZIP must not reuse a
// quote (or a missing quote) fetched for another destination.
export function shippingCacheScope(): string {
    const zip = configuredShippingZip();
    return zip ? `:ship-to:${encodeURIComponent(zip)}` : "";
}
export const listingCacheKey = (itemId: string, shippingScope = shippingCacheScope()) => `ebay:item:${itemId}${shippingScope}`;

// The item's legacy cache key already encoded the destination used to quote it.
// Reattach it on read so the accepted quote can still be used for that ZIP.
function cachedShippingDestination<T extends { shippingDestination?: string | null }>(listing: T): T {
    return listing.shippingDestination === undefined ? { ...listing, shippingDestination: configuredShippingZip() } : listing;
}

interface Amount {
    value: string;
    currency: string;
    convertedFromCurrency?: string;
}

// The parts of an eBay item this app reads, from search or getItem.
interface EbayItem {
    estimatedAvailabilities?: { estimatedAvailabilityStatus?: string; estimatedAvailableQuantity?: number; availabilityThreshold?: number }[];
    itemId: string;
    title: string;
    itemWebUrl: string;
    itemGroupType?: string;
    buyingOptions?: string[];
    price?: Amount;
    currentBidPrice?: Amount;
    minimumPriceToBid?: Amount;
    bidCount?: number;
    uniqueBidderCount?: number;
    itemEndDate?: string;
    itemOriginDate?: string;
    itemCreationDate?: string;
    conditionId?: string;
    condition?: string;
    conditionDescription?: string;
    description?: string;
    image?: { imageUrl: string };
    additionalImages?: { imageUrl: string }[];
    returnTerms?: { returnsAccepted?: boolean; returnPeriod?: { value?: number; unit?: string } };
    shippingOptions?: { shippingCost?: Amount; shippingCostType?: string; minEstimatedDeliveryDate?: string; maxEstimatedDeliveryDate?: string;
        shipToLocationUsedForEstimate?: { country?: string; postalCode?: string } }[];
    categories?: { categoryId: string }[];
    seller?: { username?: string; feedbackPercentage?: string; feedbackScore?: number };
    authenticityGuarantee?: { description?: string; termsWebUrl?: string };
    qualifiedPrograms?: string[];
    localizedAspects?: { name: string; value: string }[];
    conditionDescriptors?: { name: string; values?: { content: string }[] }[];
}

// Full details for analysis.
export interface ListingDetails {
    /** Built from a search result page, not getItem: no item specifics or availability. */
    fromSearchSummary?: boolean;
    shippingDestination?: string | null;
    listedAt?: string | null;
    createdAt?: string | null;
    itemGroupType?: string;
    retrievedAt?: string;
    availability?: "ACTIVE" | "UNAVAILABLE" | "UNKNOWN";
    bestOffer?: boolean;
    // Search snapshot used to validate this cache without requesting eBay again.
    searchPhotoKey?: string;
    id: string;
    title: string;
    url: string;
    images: string[];
    price: number | null;
    auctionBids?: { currentBid: number | null; minimumBid: number | null };
    // null when eBay does not supply a usable delivery quote.
    shipping: number | null;
    /** When the quoted delivery should arrive, and how long the buyer can send it back (0: no returns). Details saved before these were read have neither. */
    arrives?: { from: string | null; to: string };
    returnDays?: number;
    /** How many the seller has, when it is more than one. eBay's search results don't say, so only a listing read by itself has it. */
    copies?: number;
    /** The seller's notes or description say the photos may not show the card the buyer gets. */
    otherCopy?: true;
    buyingOption: BuyingOption;
    bids: number;
    /** Older snapshots stored an omitted bid count as zero. New auction reads preserve its provenance. */
    bidCountKnown?: boolean;
    endTime: string | null;
    seller: Seller | null;
    authenticityGuarantee?: boolean;
    // eBay's condition: "Ungraded" or "Graded".
    condition: string | null;
    // The seller's card condition for a raw card, and its notes.
    cardCondition: string | null;
    conditionNotes: string[];
    // Item specifics, plus eBay's structured grader, grade, and cert.
    aspects: Record<string, string>;
}

function toAmount(amount: Amount | undefined): number | null {
    if (!amount || amount.currency !== "USD" || typeof amount.value !== "string" || !amount.value.trim()) return null;
    const value = Number(amount.value);
    return Number.isFinite(value) && value >= 0 ? value : null;
}

function toSeller(seller: EbayItem["seller"]): Seller | null {
    if (!seller) return null;

    return {
        username: seller.username ?? null,
        feedbackPercentage: seller.feedbackPercentage == null || !seller.feedbackPercentage.trim() || !Number.isFinite(Number(seller.feedbackPercentage))
            ? null : Number(seller.feedbackPercentage),
        feedbackScore: seller.feedbackScore ?? null,
    };
}

function photosOf(item: EbayItem): string[] {
    // Browse's listing image/additionalImages are seller gallery sources.
    // Product images and search thumbnails must not substitute for this copy.
    return sellerImageUrls([item.image?.imageUrl, ...(item.additionalImages ?? []).map(image => image.imageUrl)]);
}

function listingDates(item: EbayItem) {
    const validDate = (value: unknown): string | null => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
    const listedAt = validDate(item.itemOriginDate);
    const createdAt = validDate(item.itemCreationDate);
    // First available to buy and created can differ; never substitute one for
    // the other or use our retrieval time to make old inventory look new.
    return { ...(listedAt ? { listedAt } : {}), ...(createdAt ? { createdAt } : {}) };
}

const validDay = (value: unknown): string | null => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString().slice(0, 10) : null;
/** Delivery dates of the option the shipping price comes from, and the return window. What eBay leaves out stays out. */
export function deliveryTerms(item: Pick<EbayItem, "shippingOptions" | "returnTerms">, zip: string | null): Pick<ListingDetails, "arrives" | "returnDays"> {
    const option = item.shippingOptions?.find(option => shippingQuote({ shippingOptions: [option] }, zip) !== null);
    const from = validDay(option?.minEstimatedDeliveryDate), to = validDay(option?.maxEstimatedDeliveryDate);
    const { returnsAccepted, returnPeriod } = item.returnTerms ?? {};
    const days = returnsAccepted === false ? 0 : returnsAccepted && returnPeriod?.unit === "CALENDAR_DAY" && Number.isInteger(returnPeriod.value) && returnPeriod.value! > 0 ? returnPeriod.value : undefined;
    return { ...(to && { arrives: { from: from && from < to ? from : null, to } }), ...(days !== undefined && { returnDays: days }) };
}

type ShippingDrop = "none" | "calculated-no-echo" | "calculated-no-zip" | "non-US" | "postal-no-zip" | "postal-mismatch" | "non-USD" | "invalid-cost";
export function shippingQuote(item: Pick<EbayItem, "shippingOptions"> & { buyingOptions?: string[] }, zip: string | null,
    dropped?: (reason: ShippingDrop, firstDigitMatches?: boolean) => void): number | null {
    if (!item.shippingOptions?.length) dropped?.("none");
    for (const option of item.shippingOptions ?? []) {
        if (option.shippingCostType === "CALCULATED" && !zip) { dropped?.("calculated-no-zip"); continue; }
        const destination = option.shipToLocationUsedForEstimate;
        if (destination?.country && destination.country !== "US") { dropped?.("non-US"); continue; }
        const echoed = destination?.postalCode?.split("-")[0];
        if (option.shippingCostType === "CALCULATED" && (!echoed || !/\d/.test(echoed))) {
            dropped?.("calculated-no-echo"); continue;
        }
        // A flat or free rate is the same for every US ZIP, so only a calculated quote has to be for ours. Bids stay strict.
        const flat = option.shippingCostType === "FIXED" && !item.buyingOptions?.includes("AUCTION");
        if (!flat && echoed && !zip) { dropped?.("postal-no-zip"); continue; }
        if (!flat && echoed && zip && (echoed.length !== 5 || ![...echoed].every((digit, i) => digit === "*" || digit === zip[i]))) {
            dropped?.("postal-mismatch", echoed[0] === "*" ? undefined : echoed[0] === zip[0]);
            continue;
        }
        if (option.shippingCost?.currency && option.shippingCost.currency !== "USD") { dropped?.("non-USD"); continue; }
        const amount = toAmount(option.shippingCost);
        if (amount !== null) return amount;
        dropped?.("invalid-cost");
    }
    return null;
}
export function quotedShipping(item: Pick<EbayItem, "shippingOptions"> & { buyingOptions?: string[] }): number | null {
    return shippingQuote(item, configuredShippingZip());
}

/** Bids on an auction, or null when eBay doesn't say. A search result states zero bids as bidCount 0;
 * a full read leaves bidCount out and states zero bidders instead. */
function bidCountOf(item: Pick<EbayItem, "bidCount" | "uniqueBidderCount">): number | null {
    if (item.bidCount === undefined) return item.uniqueBidderCount === 0 ? 0 : null;
    return Number.isSafeInteger(item.bidCount) && item.bidCount >= 0 ? item.bidCount : null;
}

// eBay sets the opening minimum even before the first bid, and gives that starting price as
// currentBidPrice too. On mixed-format auctions the ordinary price can be the Buy It Now price.
export function auctionBidTerms(item: Pick<EbayItem, "currentBidPrice" | "minimumPriceToBid" | "bidCount" | "uniqueBidderCount">) {
    const nativeBid = (amount?: Amount) => {
        if (amount?.convertedFromCurrency && amount.convertedFromCurrency !== "USD") return null;
        const price = toAmount(amount);
        return price !== null && price > 0 && money(price) === price ? price : null;
    };
    return {
        currentBid: bidCountOf(item) === 0 ? null : nativeBid(item.currentBidPrice),
        minimumBid: nativeBid(item.minimumPriceToBid),
    };
}

/** The same terms for a listing we show. Search results leave the minimum out: before the first bid it is the starting price. */
function shownBidTerms(item: EbayItem) {
    const terms = auctionBidTerms(item);
    if (terms.minimumBid !== null || bidCountOf(item) !== 0) return terms;
    return { ...terms, minimumBid: auctionBidTerms({ minimumPriceToBid: item.currentBidPrice }).minimumBid };
}

// What buying it costs right now: the current bid for an auction, the
// price otherwise, and the quoted shipping.
function priceDetails(item: EbayItem) {
    const isAuction = item.buyingOptions?.includes("AUCTION") ?? false;
    const buyingOption: BuyingOption = isAuction ? "AUCTION" : "FIXED_PRICE";

    return {
        price: toAmount(isAuction ? (item.currentBidPrice ?? item.price) : item.price),
        shipping: quotedShipping(item),
        buyingOption,
        bestOffer: item.buyingOptions?.includes("BEST_OFFER") ?? false,
        bids: item.bidCount ?? 0,
        ...(isAuction && { bidCountKnown: bidCountOf(item) !== null }),
        // Fixed-price listings usually have no end date.
        endTime: item.itemEndDate ?? null,
    };
}

const CONDITION_HEADINGS: [string, RegExp][] = [["mint", /^(?:gem )?mint\b/i], ["nm", /^(?:nm|near[ -]?mint)\b/i], ["lp", /^(?:lp|light(?:ly)?[ -]?play(?:ed)?|excellent)\b/i],
    ["mp", /^(?:mp|moderate(?:ly)?[ -]?play(?:ed)?)\b/i], ["hp", /^(?:hp|heav(?:y|ily)[ -]?play(?:ed)?)\b/i], ["dmg", /^(?:dmg|damaged|poor)\b/i]];
/** "The following imperfections are acceptable" opens a list of what the card's grade allows. */
const ALLOWED_FLAWS = /\b(?:following|these|such) (?:[a-z]+ ){0,2}(?:imperfections|flaws|defects|wear|issues)\b.{0,20}\b(?:acceptable|allowed|allowable|permitted|tolerated)\b/i;
/** Where a seller starts explaining what conditions mean: what one of them allows, or three or more of them, each opening a line.
 * "DMG = Damaged: major creases, tears" describes a grade, not this card. Infinity when there is no such list. */
function conditionGuideStart(parts: string[]): number {
    const found = new Map<string, number>();
    parts.forEach((part, index) => {
        const line = part.replace(/^[^a-z]+/i, "");
        for (const [name, heading] of CONDITION_HEADINGS) if (heading.test(line) && /^[^=:\u2013\u2014]{0,40}(?:[=:\u2013\u2014]|\s-|$)/.test(line) && !found.has(name)) found.set(name, index);
    });
    const allowed = parts.findIndex(part => ALLOWED_FLAWS.test(part) && !/\bnot (?:acceptable|allowed|allowable|permitted|tolerated)\b/i.test(part));
    return Math.min(allowed < 0 ? Infinity : allowed, found.size >= 3 ? Math.min(...found.values()) : Infinity);
}
/** Words that tie a line to the copy for sale, not to a grade. */
const OF_THIS_COPY = /\b(?:this|the card|your card|see|shown|pictured|there (?:is|are|was)|has|have|front|back|top|bottom|left|right|middle|cent(?:er|re)|actual)\b|^\W*(?:card )?condition\b/i;

/** Accented letters written out in a description, such as "H&uuml;lle". Left alone, their semicolon cuts the word in two. */
const ACCENTS: Record<string, string> = { uml: "\u0308", grave: "\u0300", acute: "\u0301", circ: "\u0302", cedil: "\u0327", tilde: "\u0303" };

/** Seller HTML as lines of plain text. */
const plainLines = (source: string) => source.slice(0, 200_000).replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<\/?(?:br|p|div|li)\b[^>]*>/gi, "\n").replace(/<[^>]*>/g, " ")
    .replace(/&([a-z])(uml|grave|acute|circ|cedil|tilde);/gi, (_, letter, mark) => (letter + ACCENTS[mark.toLowerCase()]).normalize("NFC"))
    .replace(/&(?:nbsp|amp|quot|apos|#39|#160);/gi, " ");

// Only retain short condition statements. Seller HTML also contains policies,
// shipping instructions, templates and sometimes an entire grading guide.
export function sellerDescriptionNotes(item: EbayItem): string[] {
    const notes = new Set<string>(), priority = new Set<string>();
    for (const [source, conditionField] of [[item.conditionDescription, true], [item.description, false]] as const) {
        if (!source) continue;
        const plain = plainLines(source);
        const includesGuide = /\bflaws may include\b/i.test(plain);
        const parts = plain.split(/[.!?;\n]+/).map(part => part.trim()).filter(Boolean), guide = conditionField ? Infinity : conditionGuideStart(parts);
        for (const [index, part] of parts.entries()) {
            if (index >= guide && !OF_THIS_COPY.test(part)) continue;
            const note = stripInspectionAdvice(part.replace(/\s+/g, " ").trim());
            if (/^(?:we (?:will )?request photos of (?:the )?)?damaged or incorrect items?(?: to expedite the process)?\s*:?$/i.test(note)) continue;
            if (/^(?:(?:slam|teleport blast|mind shock)\s*[-:\u2013\u2014]\s*\d+\s*[x\u00d7]?\s*damage|this attack does \d+ damage times the number of heads|\(?do the damage before switching the pok[e\u00e9]mon\)?)$/i.test(note)) continue;
            // A generic grade definition is not a finding on this individual copy.
            if (/^(?:MP|HP|LP|NM|DMG)\s*[-:\u2013\u2014]\s*[a-z ]{2,30} cards will have\b/i.test(note) &&
                !/\b(?:this|actual|specific|listed) (?:card|copy)\b/i.test(note)) continue;
            // Nor is a list of what a grade allows, such as "major edge chipping, tears, or paper loss".
            if (/,.*\bor\b/i.test(note) && !/\b(?:cards?|copy|this|it|has|have|with|shows?|there|front|back|corners?|see|note)\b/i.test(note)) continue;
            // "Creases or bends" on a line of its own is the rest of "no ..." or a list. A flaw this card has is never one or the other.
            if (/^(?:(?:any|major|visible|noticeable|heavy)\s+)*(?:creas(?:es|ing)|bends|dents|tears|scratches|stains|folds|scuffs|whitening)(?:\s*,?\s*or\s+(?:(?:any|major|visible|noticeable|heavy)\s+)*(?:creas(?:es|ing)|bends|dents|tears|scratches|stains|folds|scuffs|whitening))+$/i.test(note)) continue;
            // Extract direct disclosures before dropping routine return or shipping
            // text. Keep the note limit but reserve space for buyer protections.
            if (note && note.length <= 600 && !includesGuide) {
                const disclosure = note.replace(/^no returns?\s*[,\-:]\s*/i, "")
                    .replace(/,\s*(?:no returns?\b|shipped in a sleeve\b).*$/i, "");
                if (disclosure && !/\b(?:during shipping|in transit|shipping damage|prevent damage|protect(?:ed|ion)? (?:against|from))\b/i.test(disclosure) &&
                    [sellerDisclosesCardCrease, sellerDisclosesCardPeel, sellerDisclosesDamagedCondition,
                        sellerDisclosesSevereDamage, sellerDisclosesCardTape, sellerDisclosesCardInk].some(check => check([disclosure]))) {
                    priority.add(SELLER_NOTE + disclosure);
                    if (priority.size === 8) return [...priority];
                    continue;
                }
            }
            if (!note || notes.size >= 8 || note.length > 600 || /\b(?:refund|returns?|policy|during (?:shipping|transit)|in transit|shipping damage|prevent damage|protect(?:ed|ion)? (?:against|from))\b/i.test(note)) continue;
            const hasCardSubject = /\b(?:card|copy)\b/i.test(note);
            const holderDisclosure = !includesGuide && (item.conditionId === "2750" || /^graded$/i.test(item.condition ?? "")) && sellerHolderIssue([note]);
            if (!conditionField && !holderDisclosure && (!structuralDamage(note) && !sellerDisclosesCardTape([note]) && !sellerDisclosesCardInk([note]) && !/\b(?:creas\w*|dent(?:ed|s)?|scratch\w*|whiten\w*|(?:corner|edge|surface) wear|chipping|scuff\w*|tear(?:ing)?|torn|damag\w*)\b/i.test(note) ||
                /\b(?:may|might|could|possible|possibly|if|guidelines?|some cards|all cards|cards (?:can|have))\b/i.test(note) ||
                !hasCardSubject && (includesGuide || /\b(?:sleeve|holder|case|toploader|packaging)\b/i.test(note)))) continue;
            notes.add(SELLER_NOTE + note);
        }
    }
    return [...priority, ...notes].slice(0, 8);
}

function structuredCondition(item: EbayItem) {
    const fields = Object.fromEntries((item.conditionDescriptors ?? []).flatMap(({ name, values }) => {
        const content = values?.[0]?.content;
        return typeof content === "string" && content.trim() ? [englishCondition(name, content)] : [];
    }));
    return { fields, cardCondition: fields["Card Condition"] ?? null, conditionNotes: sellerDescriptionNotes(item) };
}

export const OFFER_QUOTE_MAX_AGE_MS = 5 * 60_000;

/** A rewritten cache entry can be newer than the eBay quote it contains. */
export async function getCurrentOfferDetails(id: string, signal?: AbortSignal): Promise<ListingDetails> {
    const details = await getListingDetails(id, { maxAgeHours: OFFER_QUOTE_MAX_AGE_MS / 3_600_000, signal });
    const age = Date.now() - Date.parse(details.retrievedAt ?? "");
    // Development replay treats the saved quote as current: it never asks eBay again.
    if (age >= 0 && age <= OFFER_QUOTE_MAX_AGE_MS || replayIgnoresCacheAge()) return details;
    // A search result from the last five minutes showing the same price and
    // shipping is itself a current eBay quote, so the saved details still hold.
    const quoted = await searchSummaryDetails(id);
    const entry = quoted ? { at: Date.parse(quoted.retrievedAt ?? ""), details: quoted } : null;
    if (entry && Date.now() - entry.at <= OFFER_QUOTE_MAX_AGE_MS && quoted!.title.trim() === details.title.trim() &&
        quoted!.price === details.price && quoted!.shipping !== null && quoted!.shipping === details.shipping && details.availability === "ACTIVE") return details;
    return getListingDetails(id, { maxAgeHours: 0, signal });
}

export function getListingDetails(...args: Parameters<typeof getListingDetailsAtDestination>): Promise<ListingDetails> {
    return withShippingDestination(() => getListingDetailsAtDestination(...args));
}

/** Saved before eBay's stock condition text was left out. */
const hasStockText = ({ conditionNotes = [] }: Partial<ListingDetails>) => sellerNotes(conditionNotes).length < conditionNotes.length;

async function getListingDetailsAtDestination(
    itemId: string,
    { maxAgeHours = DETAILS_MAX_AGE_HOURS, keepReserve = false, expectedPhotos, expectedTitle, allowEndedCache = false, signal }: {
        maxAgeHours?: number; keepReserve?: boolean; expectedPhotos?: readonly string[]; expectedTitle?: string; allowEndedCache?: boolean; signal?: AbortSignal;
    } = {}
): Promise<ListingDetails> {
    signal?.throwIfAborted();
    const key = listingCacheKey(itemId);

    if (maxAgeHours > 0) {
        const saved = await readCache<ListingDetails>(key, maxAgeHours);
        // Older details discarded seller descriptions and stored the category
        // examples as disclosures. Verify active items before making a decision.
        if (saved && (allowEndedCache || !hasStockText(saved)) && (allowEndedCache || saved.availability !== "UNAVAILABLE" || await readCache(key, 1 / 60)) && (expectedTitle === undefined || expectedTitle.trim() === saved.title.trim()) &&
            (expectedPhotos === undefined || (saved.searchPhotoKey !== undefined
                ? saved.searchPhotoKey === photoEvidenceKey(expectedPhotos)
                : searchPhotosFitDetails(expectedPhotos, saved.images)))) {
            signal?.throwIfAborted();
            if (expectedPhotos !== undefined && saved.searchPhotoKey === undefined) {
                saved.searchPhotoKey = photoEvidenceKey(expectedPhotos);
                await writeCache(key, saved);
            }
            signal?.throwIfAborted();
            return cachedShippingDestination(hasStockText(saved) ? { ...saved, conditionNotes: sellerNotes(saved.conditionNotes) } : saved);
        }
    }

    signal?.throwIfAborted();
    const evidence = expectedPhotos === undefined ? "" : photoEvidenceKey(expectedPhotos);
    return shareDetails(JSON.stringify([key, expectedTitle, evidence, keepReserve]), async workSignal => {
        const usage = keepReserve ? await ebayUsage() : null;
        workSignal.throwIfAborted();
        if (usage?.braking) throw new EbayBudgetError("Saving the rest of today's eBay allowance.", "QUOTA");
        let details: ListingDetails;
        try { details = await fetchListingDetails(itemId, keepReserve, workSignal); }
        catch (error) {
            if (error instanceof EbayError && [404, 410].includes(error.status)) {
                const previous = await readCache<ListingDetails>(key, DETAILS_MAX_AGE_HOURS);
                if (previous) await writeCache(key, { ...previous, availability: "UNAVAILABLE" }).catch(() => {});
            }
            throw error;
        }
        if (expectedPhotos !== undefined) details.searchPhotoKey = evidence;
        await writeCache(key, details);
        return details;
    }, signal);
}

async function fetchListingDetails(itemId: string, keepReserve: boolean, signal: AbortSignal): Promise<ListingDetails> {
    // Automation that keeps the reserve reads one item; searches share batched reads.
    if (!keepReserve) return toListingDetails(await batchedItem(itemId, signal));
    return toListingDetails(await ebayGet<EbayItem>(`/buy/browse/v1/item/${encodeURIComponent(itemId)}`, { keepReserve, signal }));
}

/** Browse getItems returns up to 20 items in one call, from its own daily bucket
 * (buy.browse.item.bulk), where getItem spends one buy.browse call per listing. Reads that arrive together
 * from the same search and destination share one call. An item the batch does
 * not return (ended, removed) is read alone, so its 404 handling is unchanged. */
export const DETAILS_BATCH_SIZE = 20;
const DETAILS_BATCH_WAIT_MS = 25;
interface Waiter { id: string; signal: AbortSignal; resolve: (item: EbayItem) => void; reject: (error: unknown) => void }
const pendingBatches = new Map<string, { waiters: Waiter[]; timer: ReturnType<typeof setTimeout>; scope: AsyncResource }>();
// getItems is a Limited Release method: a keyset without access gets 403. That
// denial is remembered for the process and every read goes out alone.
let bulkDenied = false;
const singleItem = (id: string, signal: AbortSignal) => ebayGet<EbayItem>(`/buy/browse/v1/item/${encodeURIComponent(id)}`, { signal });
function batchedItem(itemId: string, signal: AbortSignal): Promise<EbayItem> {
    signal.throwIfAborted();
    if (bulkDenied) return singleItem(itemId, signal);
    const key = JSON.stringify([getProviderContext().searchId ?? null, configuredShippingZip()]);
    return new Promise<EbayItem>((resolve, reject) => {
        let batch = pendingBatches.get(key);
        if (!batch) {
            // The first reader's search and destination context carries the shared call.
            const scope = new AsyncResource("pokescout.listing-details-batch");
            batch = { waiters: [], scope, timer: setTimeout(() => flush(key), DETAILS_BATCH_WAIT_MS) };
            pendingBatches.set(key, batch);
        }
        batch.waiters.push({ id: itemId, signal, resolve, reject });
        if (batch.waiters.length >= DETAILS_BATCH_SIZE) { clearTimeout(batch.timer); flush(key); }
    });
}
function flush(key: string) {
    const batch = pendingBatches.get(key);
    if (!batch) return;
    pendingBatches.delete(key);
    batch.scope.runInAsyncScope(() => { void readBatch(batch.waiters).finally(() => batch.scope.emitDestroy()); });
}
async function readBatch(waiters: Waiter[]) {
    const live = waiters.filter(waiter => { if (!waiter.signal.aborted) return true; waiter.reject(waiter.signal.reason); return false; });
    if (!live.length) return;
    const ids = [...new Set(live.map(waiter => waiter.id))];
    // The call serves every waiter, so it stops only when all of them have.
    const signal = AbortSignal.any([AbortSignal.timeout(30_000), anyLeft(live)]);
    let items: EbayItem[] = [];
    try {
        items = ids.length === 1 || bulkDenied ? [] : (await ebayGet<{ items?: EbayItem[] }>(`/buy/browse/v1/item/?item_ids=${ids.map(encodeURIComponent).join(",")}`, { signal })).items ?? [];
    } catch (error) {
        if (error instanceof EbayError && [401, 403].includes(error.status)) {
            if (!bulkDenied) console.error("eBay denied getItems for this keyset; listing details are read one at a time.");
            bulkDenied = true;
        } else if (!(error instanceof EbayBudgetError)) {
            for (const waiter of live) waiter.reject(error);
            return;
        }
        // A full, unreported or unverifiable bulk bucket can still fall back to
        // independently metered getItem calls, which check their own quota.
        // Unlike a denial, these holds can clear, so the next batch tries again.
    }
    const found = new Map(items.filter(item => item?.itemId).map(item => [item.itemId, item]));
    for (const waiter of live) {
        const item = found.get(waiter.id);
        if (item) waiter.resolve(item);
        else singleItem(waiter.id, waiter.signal).then(waiter.resolve, waiter.reject);
    }
}
function anyLeft(waiters: Waiter[]): AbortSignal {
    const controller = new AbortController();
    let left = waiters.length;
    for (const waiter of waiters) waiter.signal.addEventListener("abort", () => { if (--left === 0) controller.abort(waiter.signal.reason); }, { once: true });
    return controller.signal;
}

/** Search result pages already carry each listing's full photo gallery, price, quoted
 * shipping and seller. An ungraded copy's first look, full check, offer check and
 * comparison read those instead of spending a getItem call; finalist re-grades read
 * the listing. A result is held for an hour, long enough for one search to finish. */
export const SUMMARY_MAX_AGE_MS = 60 * 60_000;
const searchSummaries = new Map<string, { details: ListingDetails; at: number }>();
const summaryScope = () => getProviderContext().searchId ?? "";
const summaryKey = (scope: string, id: string) => `${scope}\0${id}`;
const summaryCacheKey = (scope: string) => `raw-search-summaries:v1:${scope}`;
const summaryLease = (scope: string) => path.join(DATA_DIR, "summary-leases", `${createHash("sha256").update(scope).digest("hex")}.json`);
const restoring = new Map<string, Promise<void>>();
const summaryWrites = createKeyedLock();
type SummaryPage = Record<string, { details: ListingDetails; at: number }>;

// Page discovery and quote recovery replace the same per-search document.
// Queue local writers before touching the shared lease. Retry a missing
// path once, only for storage, never the provider request or a new quote.
function updateSummaries<T>(scope: string, update: (save: (rows: SummaryPage) => Promise<void>) => Promise<T>, signal?: AbortSignal) {
    const file = summaryLease(scope);
    return summaryWrites(file, async () => {
        let retried = false, entered = false;
        async function once<R>(phase: "lease" | "save", operation: () => Promise<R>): Promise<R> {
            try { return await operation(); }
            catch (error) {
                if (retried || (phase === "lease" && entered) || (error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
                signal?.throwIfAborted();
                retried = true;
                const call = (error as NodeJS.ErrnoException).syscall;
                console.warn("Retrying listing summary storage", { phase,
                    operation: call === "rename" || call === "open" || call === "mkdir" ? call : "other" });
                return operation();
            }
        }
        // A save retry must retain both the lease and the merged snapshot.
        const acquire = () => withFileLease(file, () => {
            entered = true;
            return update(rows => once("save", () => writeCache(summaryCacheKey(scope), rows)));
        }, { signal, independentWork: true, timeoutError: () => new Error("The search's saved listing summaries are busy.") });
        return once("lease", acquire);
    });
}
/** Copies whose search result came without photos. */
const unpictured = new Set<string>();
export async function rememberSearchSummaries(items: readonly unknown[] | undefined) {
    const at = Date.now();
    const scope = summaryScope(), added: SummaryPage = {};
    for (const [id, entry] of searchSummaries) if (at - entry.at > SUMMARY_MAX_AGE_MS) searchSummaries.delete(id);
    for (const item of items ?? []) {
        const value = item as EbayItem;
        if (typeof value?.itemId !== "string" || !/^v1\|\d{9,15}\|0$/.test(value.itemId) || !value.title) continue;
        if (!photosOf(value).length) { if (scope) unpictured.add(summaryKey(scope, value.itemId)); continue; }
        // Browse search returns live listings only; getItem confirms availability before any pick.
        try {
            const details = toListingDetails(value);
            const entry = { details: { ...details, availability: details.availability === "UNAVAILABLE" ? "UNAVAILABLE" as const : "ACTIVE" as const, fromSearchSummary: true }, at };
            if (!scope) searchSummaries.set(summaryKey(scope, value.itemId), entry);
            added[value.itemId] = entry;
        } catch { /* a malformed summary keeps the getItem path */ }
    }
    if (!scope || !Object.keys(added).length) return;
    await updateSummaries(scope, async save => {
        const held = await readCache<SummaryPage>(summaryCacheKey(scope), 1) ?? {};
        for (const [id, next] of Object.entries(added)) {
            const prior = held[id];
            if (prior && validRecovery(next.details, prior.details, configuredShippingZip()) &&
                (next.details.shipping == null || next.details.shipping === prior.details.shipping)) added[id] = prior;
            else if (next.details.buyingOption === "FIXED_PRICE" && prior?.details.fromSearchSummary && prior.details.shipping != null && next.details.shipping == null &&
                prior.details.shippingDestination === next.details.shippingDestination && prior.details.price === next.details.price &&
                prior.details.availability === next.details.availability && prior.details.buyingOption === next.details.buyingOption &&
                prior.details.itemGroupType === next.details.itemGroupType && at - prior.at <= SUMMARY_MAX_AGE_MS &&
                listingSourceFingerprint(prior.details) === listingSourceFingerprint(next.details)) added[id] = prior;
        }
        await save({ ...held, ...added });
        for (const [id, entry] of Object.entries(added)) searchSummaries.set(summaryKey(scope, id), entry);
    });
}
export async function searchSummaryDetails(itemId: string): Promise<ListingDetails | null> {
    const scope = summaryScope(), key = summaryKey(scope, itemId);
    let entry = searchSummaries.get(key);
    if (!entry && scope) {
        let load = restoring.get(scope);
        if (!load) {
            load = (async () => {
                const held = await readCache<Record<string, { details: ListingDetails; at: number }>>(summaryCacheKey(scope), 1);
                if (held) for (const [id, value] of Object.entries(held)) {
                    const existing = searchSummaries.get(summaryKey(scope, id));
                    if (value?.details?.id === id && Number.isFinite(value.at) && value.at <= Date.now()
                        && Date.now() - value.at <= SUMMARY_MAX_AGE_MS && (!existing || value.at > existing.at))
                        searchSummaries.set(summaryKey(scope, id), value);
                }
            })().finally(() => restoring.delete(scope));
            restoring.set(scope, load);
        }
        await load;
        entry = searchSummaries.get(key);
    }
    if (!entry || Date.now() - entry.at > SUMMARY_MAX_AGE_MS) return null;
    return entry.details;
}

/** Search summaries include copies that never reached condition review.
 * A whole gallery reused for different offers cannot identify the physical
 * copy. Neither price nor a more favorable grade can resolve that ambiguity. */
export function ambiguousGalleryIds(): Set<string> {
    const scope = summaryScope(), excluded = new Set<string>();
    if (!scope) return excluded;
    const prefix = summaryKey(scope, ""), now = Date.now();
    const first = new Map<string, string>();
    for (const [key, { at, details }] of searchSummaries) {
        if (!key.startsWith(prefix) || now - at > SUMMARY_MAX_AGE_MS || details.availability === "UNAVAILABLE") continue;
        const photos = [...new Set(details.images.map(normalizedPhoto))];
        if (photos.length < 2) continue;
        const gallery = JSON.stringify(photos.sort());
        const previous = first.get(gallery);
        if (previous) { excluded.add(previous); excluded.add(details.id); }
        else first.set(gallery, details.id);
    }
    return excluded;
}

export async function getFinalistDetails(id: string, signal: AbortSignal) {
    const saved = await searchSummaryDetails(id);
    const benchmark = benchmarkEvidence();
    if (saved && !saved.fromSearchSummary && validRecovery(saved, saved, configuredShippingZip())) {
        benchmark?.receipt(id, saved, "reused-getItem", "finalist");
        return saved;
    }
    const read = getListingDetails(id, { maxAgeHours: 0, keepReserve: true, signal });
    if (!benchmark) return read;
    try {
        const details = await read;
        benchmark.receipt(id, details, "getItem", "finalist");
        return details;
    } catch (error) {
        benchmark.failedFinalist(id, error instanceof EbayError ? error.status : null);
        throw error;
    }
}
function validRecovery(held: ListingDetails, live: ListingDetails, zip: string | null) {
    const age = Date.now() - Date.parse(live.retrievedAt ?? "");
    return zip && held.availability === "ACTIVE" && held.buyingOption === "FIXED_PRICE" && !held.itemGroupType && held.shippingDestination === zip && live.shippingDestination === zip && live.id === held.id &&
        live.availability === "ACTIVE" && live.buyingOption === "FIXED_PRICE" && !live.itemGroupType &&
        !live.fromSearchSummary && age >= 0 && age <= OFFER_QUOTE_MAX_AGE_MS &&
        live.price === held.price && live.price != null && live.price > 0 && live.shipping != null &&
        Number.isFinite(live.shipping) && live.shipping >= 0 && listingSourceFingerprint(live) === listingSourceFingerprint(held);
}

/** The whole listing of a copy whose search result came without photos. It shares the delivery lookups' allowance, and stands in for
 * the search result from then on. Null for any other copy, and when no call is left for it. */
export async function photosFromListing(id: string, signal?: AbortSignal): Promise<ListingDetails | null> {
    const scope = summaryScope();
    if (!unpictured.delete(summaryKey(scope, id)) || replayIgnoresCacheAge() || (await ebayUsage())?.braking) return null;
    let live: ListingDetails;
    try { live = toListingDetails(await ebayGet<EbayItem>("/buy/browse/v1/item/" + encodeURIComponent(id), { signal, recoveryId: id })); }
    catch (error) {
        signal?.throwIfAborted();
        if (error instanceof EbayBudgetError && error.reason === "QUOTA" || error instanceof EbayError && [404, 410].includes(error.status)) return null;
        throw error;
    }
    await updateSummaries(scope, async save => {
        const rows = await readCache<SummaryPage>(summaryCacheKey(scope), 1) ?? {};
        rows[id] = { details: live, at: Date.now() };
        await save(rows);
        searchSummaries.set(summaryKey(scope, id), rows[id]);
    }, signal);
    return live;
}

/** Seller pages one search may open to settle copies its photos left open. They share the delivery lookups'
 * allowance, so most of that still goes to delivery costs. */
export const SELLER_PAGE_CAP = 4;
const sellerPages = new Map<string, number>();
/** The seller's description as plain text, without markup or condition words. */
export function sellerWords(description: string | undefined): string {
    return withoutConditionWording((description ?? "").slice(0, 200_000).replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
        .replace(/<[^>]*>/g, " ").replace(/&(?:nbsp|amp|quot|apos|#39|#160);/gi, " ").replace(/\s+/g, " ")).slice(0, 1500);
}
/** The full eBay page of a copy a raw search left open: its item specifics and description. Null when this search has no
 * call left for it, or the page now shows other photos. A delivery cost on the page is kept for the search. */
export async function readSellerPage(id: string, fingerprint: string, signal?: AbortSignal): Promise<{ details: ListingDetails; words: string } | null> {
    const scope = summaryScope(), zip = configuredShippingZip();
    if (!scope || replayIgnoresCacheAge()) return null;
    const held = await searchSummaryDetails(id);
    if (!held || listingSourceFingerprint(held) !== fingerprint) return null;
    if (!held.fromSearchSummary) return { details: held, words: "" };
    const opened = sellerPages.get(scope) ?? 0;
    if (opened >= SELLER_PAGE_CAP) return null;
    if (sellerPages.size > 200) sellerPages.delete(sellerPages.keys().next().value!);
    sellerPages.set(scope, opened + 1);
    if ((await ebayUsage())?.braking) return null;
    const item = await ebayGet<EbayItem>("/buy/browse/v1/item/" + encodeURIComponent(id), { signal, recoveryId: id });
    const live = toListingDetails(item);
    signal?.throwIfAborted();
    if (listingSourceFingerprint(live) !== fingerprint) return null;
    if (held.shipping == null && validRecovery(held, live, zip)) await updateSummaries(scope, async save => {
        const rows = await readCache<SummaryPage>(summaryCacheKey(scope), 1), latest = rows?.[id]?.details;
        if (!rows || !latest || latest.shipping != null || !validRecovery(latest, live, zip)) return;
        rows[id] = { details: live, at: Date.now() };
        await save(rows);
        searchSummaries.set(summaryKey(scope, id), rows[id]);
    }, signal);
    return { details: live, words: sellerWords(item.description) };
}

/** Only invoked by the raw workflow after a copy's condition check. Persist attempts before
 * dispatch so retries, workers and continuations share the same lookups. `open` reads the listing even when its delivery cost is known. */
export async function recoverFinalistQuote(id: string, fingerprint: string, signal: AbortSignal, open = false) {
    const scope = summaryScope(), zip = configuredShippingZip();
    if (!scope || !zip || replayIgnoresCacheAge()) return null;
    const held = await searchSummaryDetails(id);
    if (!held || held.shippingDestination !== zip || held.availability !== "ACTIVE" ||
        held.images.length < 2 || held.buyingOption !== "FIXED_PRICE" || listingSourceFingerprint(held) !== fingerprint) return null;
    if (held.shipping != null && !(open && held.fromSearchSummary)) return held;
    if ((await ebayUsage())?.braking) return null;
    const live = toListingDetails(await ebayGet<EbayItem>("/buy/browse/v1/item/" + encodeURIComponent(id), { signal, recoveryId: id }));
    benchmarkEvidence()?.receipt(id, live, "getItem", "quote-recovery");
    signal.throwIfAborted();
    if (!validRecovery(held, live, zip)) return null;
    return updateSummaries(scope, async save => {
        const rows = await readCache<SummaryPage>(summaryCacheKey(scope), 1);
        const latest = rows?.[id]?.details;
        if (!rows || !latest || latest.shipping != null && !open || !validRecovery(latest, live, zip)) return null;
        signal.throwIfAborted();
        rows[id] = { details: live, at: Date.now() };
        await save(rows);
        searchSummaries.set(summaryKey(scope, id), rows[id]);
        return live;
    }, signal);
}

/** A seller can hide the exact number above ten, and eBay then gives only that threshold. */
/** eBay names a card's condition in the seller's language ("Nicht bewertet"), beside an ID that is the same in all of them. */
const conditionLabel = ({ condition, conditionId }: EbayItem) => !condition || /^very good$/i.test(condition) ? condition ?? null
    : { 2750: "Graded", 4000: "Ungraded" }[Number(conditionId)] ?? condition;
const copiesForSale = (item: EbayItem) => Math.max(0, ...(item.estimatedAvailabilities ?? []).map(entry => Number(entry.estimatedAvailableQuantity ?? entry.availabilityThreshold) || 0));
function toListingDetails(item: EbayItem): ListingDetails {
    const { fields, cardCondition, conditionNotes } = structuredCondition(item);

    return {
        retrievedAt: new Date().toISOString(),
        shippingDestination: configuredShippingZip(),
        itemGroupType: item.itemGroupType,
        availability: item.itemEndDate && Date.parse(item.itemEndDate) <= Date.now() || item.estimatedAvailabilities?.some((entry) => entry.estimatedAvailabilityStatus === "OUT_OF_STOCK")
            ? "UNAVAILABLE" : item.estimatedAvailabilities?.some((entry) => ["IN_STOCK", "LIMITED_STOCK"].includes(entry.estimatedAvailabilityStatus ?? "")) ? "ACTIVE" : "UNKNOWN",
        id: item.itemId,
        title: item.title,
        url: item.itemWebUrl,
        images: photosOf(item),
        ...priceDetails(item),
        ...(copiesForSale(item) > 1 && { copies: copiesForSale(item) }),
        ...([item.conditionDescription, item.description].some(text => text && saysOtherCopy(plainLines(text))) && { otherCopy: true as const }),
        ...deliveryTerms(item, configuredShippingZip()),
        ...(item.buyingOptions?.includes("AUCTION") ? { auctionBids: shownBidTerms(item) } : {}),
        ...listingDates(item),
        seller: toSeller(item.seller),
        // authenticityVerification refers to the seller, not an inspection of this card.
        authenticityGuarantee: Boolean(item.qualifiedPrograms?.includes("AUTHENTICITY_GUARANTEE") ||
            item.authenticityGuarantee?.description || item.authenticityGuarantee?.termsWebUrl),
        condition: conditionLabel(item),
        cardCondition,
        conditionNotes,
        aspects: {
            ...Object.fromEntries((item.localizedAspects ?? []).map((aspect) => [aspect.name, aspect.value])),
            ...fields,
        },
    };
}
