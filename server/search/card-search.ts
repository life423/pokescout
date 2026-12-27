import { printedName } from "../identity/catalog-name.ts";
import { rawConditionFilters } from "../../shared/card-search.ts";
import { plainText } from "../../shared/text.ts";
import { foreignLanguageTitle, numberInTitle } from "./listing-title.ts";
import { createHash, randomUUID } from "node:crypto";
import { readCache, writeCache } from "../lib/cache.ts";
import { labelGrades, type CardSearchRequest, type CardSearchResponse, type SearchListing } from "../../shared/card-search.ts";
import type { IdentityField, ResolvedListingIdentity } from "../../shared/listing-review.ts";
import { compareCardNumbers, normalizeCardNumber } from "../../shared/card-number.ts";
import { catalogSetName, knownExpansionName, promoWords, reverseIsOnlyFoil, sellerSetName, setKey, setsAgree, titleNamesPromo } from "../../shared/sets.ts";
import { cents, money } from "../../shared/money.ts";
import { normalizedPhoto } from "../../shared/listing-evidence.ts";
import { ebayBudgetFailure } from "../ebay/daily-budget.ts";
import { StorageUnavailableError } from "../storage/config.ts";
import { EbayError, EbayAuthenticationError, ebayGet, ebayRateLimited, configuredShippingZip, type BrowseStage } from "../ebay/api.ts";
import { ProviderError, ProviderTimeoutError } from "../lib/http.ts";
import { getCurrentOfferDetails, getListingDetails, quotedShipping, shippingQuote, rememberSearchSummaries, searchSummaryDetails, type ListingDetails } from "../ebay/listings.ts";
import { getProviderContext, withProviderContext } from "../lib/provider-context.ts";
import { withShippingDestination } from "../ebay/shipping-destination.ts";
import { createLimiter } from "../lib/concurrency.ts";
import { listingSourceFingerprint } from "./listing-source.ts";
import { normalizeObservedFinish } from "./identity-values.ts";
import { identityCandidateIds, meetsSellerFeedbackFloor, SEARCH_POOL_SIZE } from "../../shared/search-candidates.ts";
import { usesGradedQueue } from "../../shared/graded-queue.ts";
import { saveSearchInventory, saveSearchWorkPlan } from "./search-work-plan.ts";
import { loadListingImages, FULL_LISTING_PHOTO_LIMIT } from "./listing-images.ts";
import { sellerImageUrls as sellerImages } from "../ebay/image-urls.ts";
import { benchmarkEvidence } from "./benchmark-evidence.ts";
import { sharedGalleries, unprovenCopy } from "./exact-copy.ts";

// Three Browse pages (600 listings) form the retrieval pool: one call per 200 listings.
// Every request also counts toward the search's hard cap (EBAY_SEARCH_CALL_CAP).
export const SEARCH_PAGE_SIZE = 200;
export const SEARCH_QUERY_LIMIT = 3;
/** An ungraded search whose words match more than those pages hold reads this many: with the lookups and final checks it stays within the call cap. */
export const CROWDED_QUERY_LIMIT = 6;
export const DETAIL_CONCURRENCY = 60;
export const limitSearchDetails = createLimiter(DETAIL_CONCURRENCY);

interface Amount { value: string; currency: string }
export interface SearchItem {
    itemId: string; title: string; itemGroupType?: string; buyingOptions?: string[];
    price?: Amount; image?: { imageUrl: string }; condition?: string;
    additionalImages?: { imageUrl: string }[];
    shippingOptions?: { shippingCost?: Amount; shippingCostType?: string; shipToLocationUsedForEstimate?: { country?: string; postalCode?: string } }[];
    seller?: { username?: string; feedbackPercentage?: string; feedbackScore?: number };
    itemEndDate?: string;
}
type PageStage = "prepare" | "cache" | "summaries" | BrowseStage;
const safeFailureCodes = new Set(["ECONNRESET", "EPIPE", "ETIMEDOUT", "EAI_AGAIN", "ENOTFOUND", "ECONNREFUSED",
    "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
    "EIO", "EACCES", "EPERM", "EBUSY", "EEXIST", "ENOENT", "ESTALE", "EMFILE", "ENOSPC", "EAGAIN"]);
function pageFailureCode(error: unknown) {
    for (let depth = 0; depth < 3 && error instanceof Error; depth++, error = error.cause) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code && safeFailureCodes.has(code)) return code;
    }
    return null;
}

export interface SearchDependencies {
    search: (parameters: URLSearchParams, signal?: AbortSignal, onStage?: (stage: PageStage) => void) => Promise<{
        itemSummaries?: SearchItem[]; total?: number;
        benchmarkOrigin?: { source: "ebay-browse" | "browse-cache"; retrievedAt: string | null };
    }>;
    /** The running photo queue can establish enough matching copies from the focused page. */
    shouldBroaden?: () => Promise<boolean>;
    destination: () => string | null;
    now: () => Date;
    searchId: () => string;
    quoteShipping: (item: SearchItem) => number | null;
}

export class SearchInputError extends Error {}

/** Seller condition claims are context. Only photographic condition applies the filter. */
const phrase = (haystack: string, needle: string) => (` ${plainText(haystack)} `).includes(` ${plainText(needle)} `);
const validId = (id: string) => /^v1\|\d{9,15}\|0$/.test(id);
const amount = (value: Amount | undefined) => value?.currency === "USD" && typeof value.value === "string" && value.value.trim() && Number.isFinite(Number(value.value)) && Number(value.value) >= 0 ? money(Number(value.value)) : null;
const safePrice = (value: number | null) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? money(value) : null;

export function parseCardSearch(input: unknown): Required<CardSearchRequest> {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new SearchInputError("Enter a Pokémon card name.");
    const body = input as Record<string, unknown>;
    const field = (name: string, max: number) => {
        if (body[name] == null) return "";
        if (typeof body[name] !== "string" || body[name].length > max || /[\u0000-\u001f]/.test(body[name])) throw new SearchInputError(`Check the ${name} field.`);
        // Phones and many keyboards type curly quotes; the catalogs and eBay titles use straight ones.
        return body[name].trim().replace(/\s+/g, " ").replace(/[\u2018\u2019\u201a\u201b\u02bc\u0060\u00b4]/g, "'").replace(/[\u201c\u201d\u201e]/g, '"');
    };
    const number = field("number", 25), set = field("set", 80), grade = field("grade", 4);
    // A card picked from the catalog can carry its label, "(Full Art)". The number already says which
    // printing it is, and neither the card nor most eBay titles show the label.
    const typedName = field("name", 60), name = number ? printedName(typedName) : typedName;
    const priceBound = (key: "minPrice" | "maxPrice") => {
        const value = body[key];
        if (value == null || typeof value === "string" && !value.trim()) return null;
        const spelling = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
        const parsed = Number(spelling);
        if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(spelling) || !Number.isFinite(parsed) || parsed < 0 || !Number.isSafeInteger(cents(parsed)))
            throw new SearchInputError(`Enter a ${key === "minPrice" ? "minimum" : "maximum"} price of $0 or more with up to two decimal places.`);
        return parsed;
    };
    const minPrice = priceBound("minPrice"), maxPrice = priceBound("maxPrice");
    if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) throw new SearchInputError("The minimum total price cannot exceed the maximum total price.");
    const year = body.year ?? 0;
    if (typeof year !== "number" || !Number.isInteger(year) || year !== 0 && (year < 1996 || year > 2100)) throw new SearchInputError("Choose a valid card year.");
    if (plainText(name).length < 2) throw new SearchInputError("Enter a Pokémon card name of at least two characters.");
    if (number && !/^#?[a-zA-Z-]*\d+[a-zA-Z]*(?:\s*\/\s*[a-zA-Z-]*\d+[a-zA-Z]*)?$/.test(number)) throw new SearchInputError("Enter a card number such as 4/102 or GG44/GG70.");
    const choice = <T extends string>(key: string, options: readonly T[], fallback: T): T => {
        const value = body[key] ?? fallback;
        if (typeof value !== "string" || !options.includes(value as T)) throw new SearchInputError(`Choose a valid ${key}.`);
        return value as T;
    };
    const finish = choice("finish", ["any", "holo", "reverse-holo", "non-holo"], "any");
    const condition = choice("condition", rawConditionFilters, "any");
    const grader = choice("grader", ["raw", "PSA", "CGC", "BGS"], "raw");
    const edition = choice("edition", ["any", "unlimited", "first-edition", "shadowless"], "any");
    if (grader !== "raw" && !labelGrades(grader).includes(grade)) throw new SearchInputError(`Choose a ${grader} grade under Card type.`);
    return { name, year, number, set, grade: grader === "raw" ? "" : grade, finish, condition: grader === "raw" ? condition : "any", grader, edition, minPrice, maxPrice };
}

export function excludedTitle(title: string): boolean {
    const normalized = plainText(title);
    return /\b(lot|lots|bundle|bundles|bulk|proxy|proxies|replica|custom|orica|novelty|repack|mystery|random|digital|sticker|stickers|plush|poster|posters|keychain|playmat)\b/.test(normalized)
        || /\b(code|codes|ptcgo|ptcgl|you pick|pick your|choose your|select your|tcg pocket|no card|empty slab|case only|slab only|label only|art print|fan art|fan made|display art|art card|metal card|gold plated|art case|display case|acrylic case|acrylic display|display stand|card not included|card is not included|no card included|without card)\b/.test(normalized)
        || /\b(?:[2-9]|\d{2,})\s*(?:x|cards)\b|\bx\s*[2-9]\b/.test(normalized)
        || /\bbinder\b/.test(normalized) && !/\bbinder (?:copy|card)\b/.test(normalized)
        || /\b(?:booster pack|booster box|elite trainer box|sealed pack|sealed box)\b/.test(normalized) && !/\bpromo\b/.test(normalized);
}
const FORM_WORDS = ["dark", "light", "radiant", "shining", "alolan", "galarian", "hisuian", "paldean", "mega", "m", "ex", "gx", "v", "vmax", "vstar", "lv x", "break"];
// A name alone is discovery across printings. Keep explicitly requested forms
// and owners precise, while plain species names can discover ex/V/etc. cards.
const isDiscovery = (request: Required<CardSearchRequest>) => !request.number && !request.set;
const allowsRelatedForms = (request: Required<CardSearchRequest>) => isDiscovery(request)
    && !FORM_WORDS.some(form => phrase(request.name, form))
    && !/\b[a-z]+ s\b|\d/.test(plainText(request.name));
export function wrongForm(title: string, name: string) {
    const normalized = plainText(title), wanted = plainText(name);
    return FORM_WORDS.some(form => !phrase(name, form) && (phrase(title, `${name} ${form}`) || phrase(title, `${form} ${name}`)))
        || new RegExp(`\\b(?:[a-z]+ s|team rocket s|team rockets|rockets) ${wanted}\\b`).test(normalized);
}
const nameMatches = (title: string, request: Required<CardSearchRequest>) => phrase(title, request.name)
    && (allowsRelatedForms(request) || !wrongForm(title, request.name));
const photosIn = (item: SearchItem) => sellerImages([item.image?.imageUrl, ...(item.additionalImages ?? []).map(image => image.imageUrl)]);
function summaryExclusion(item: SearchItem, now: number, ungraded: boolean): string | null {
    if (!validId(item.itemId)) return "invalid-listing-id";
    if (typeof item.title !== "string") return "missing-title";
    if (item.itemGroupType) return "variation-group";
    if (!item.buyingOptions?.includes("FIXED_PRICE") || item.buyingOptions.includes("AUCTION")) return "not-fixed-price";
    if (excludedTitle(item.title)) return "excluded-title";
    if (item.itemEndDate && !(Date.parse(item.itemEndDate) > now)) return "ended-or-invalid-end-time";
    if (ungraded && unprovenCopy({ images: photosIn(item), buyingOption: "FIXED_PRICE", title: item.title })) return photosIn(item).length === 1 ? "one-photo" : "photos-of-another-copy";
    return null;
}
function aspect(details: ListingDetails, ...names: string[]): string | null {
    for (const name of names) {
        const entry = Object.entries(details.aspects).find(([key]) => plainText(key) === plainText(name));
        if (entry && entry[1].trim()) return entry[1].trim();
    }
    return null;
}
function finishOf(value: string | null): CardSearchRequest["finish"] | null {
    if (!value) return null;
    const normalized = plainText(value).replace(/\b(?:normal|regular) wear(?: and tear)?\b/g, "");
    if (/\breverse\b/.test(normalized) && /\b(?:holo|holofoil|holographic|foil)\b/.test(normalized)) return "reverse-holo";
    return normalizeObservedFinish(normalized) ?? null;
}
function editionOf(value: string): CardSearchRequest["edition"] | null {
    const normalized = plainText(value);
    if (/\b(?:1st|first) edition\b/.test(normalized)) return "first-edition";
    if (/\bshadowless\b/.test(normalized)) return "shadowless";
    if (/\bunlimited\b/.test(normalized)) return "unlimited";
    return null;
}
const normalizedName = (value: string) => plainText(value).replace(/^pokemon /, "");
function cardNameWithoutNumber(value: string, requestedNumber: string): string {
    if (!requestedNumber) return value;
    const suffix = value.match(/(?:\s+|\s*[-–—:#]\s*)(#?(?:[a-z]+-?)?\d+[a-z]*(?:\s*\/\s*(?:[a-z]+-?)?\d+[a-z]*)?)$/i);
    if (!suffix) return value;
    const candidate = normalizeCardNumber(suffix[1]), requested = normalizeCardNumber(requestedNumber);
    // A missing/different denominator or prefix is not the same printed number.
    if (!candidate || !requested || candidate.number === null || candidate.number !== requested.number || candidate.numberPrefix !== requested.numberPrefix
        || candidate.total !== requested.total || candidate.totalPrefix !== requested.totalPrefix) return value;
    return value.slice(0, suffix.index).replace(/[\s\-–—:#]+$/, "").trim();
}
const SET_ALIASES: Record<string, string> = {
    base: "base set", "scarlet violet 151": "151", "sv 151": "151", "sv3 5 151": "151",
};
const normalizedSet = (value: string) => {
    const key = setKey(catalogSetName(value));
    return knownExpansionName(value) ?? SET_ALIASES[key] ?? key;
};
function speciesOf(name: string) {
    let result = plainText(name).replace(/^(?:team )?[a-z]+ s /, "");
    for (const form of FORM_WORDS) result = result.replace(new RegExp(`\\b${form}\\b`, "g"), " ");
    return result.replace(/\s+/g, " ").trim();
}
function titleGrades(title: string) {
    return [...title.matchAll(/\b(PSA|CGC|BGS|SGC|TAG|ACE|BECKETT)\s*(\d{1,2}(?:\.5)?)(?:\b|$)/gi)].map(match => ({ grader: match[1].toUpperCase() === "BECKETT" ? "BGS" : match[1].toUpperCase(), grade: Number(match[2]) }));
}
const conflictLabels: Record<IdentityField, string> = { name: "card name", number: "card number", set: "set", language: "language", finish: "finish",
    edition: "edition", year: "year", grader: "card type (raw or graded)", grade: "grade" };
/** The seller's wording disagrees with the request and the photos did not settle it. */
export const sellerConflict = (field: IdentityField) =>
    `The seller's listing disagrees with your selected ${conflictLabels[field]}, and the photos did not settle it.`;

/** Seller-stated metadata matching; this does not authenticate the physical card. */
export function inspectDetails(details: ListingDetails, request: Required<CardSearchRequest>, now: number): { excluded: boolean; reasons: string[] } {
    return inspectListingEvidence(details, request, now);
}

/** Candidate discovery cannot decide a photographed identity from seller text. */
export function inspectListingPreflight(details: ListingDetails, request: Required<CardSearchRequest>, now: number): { excluded: boolean; reasons: string[] } {
    const checked = inspectListingEvidence(details, request, now, new Map(), true);
    return checked.excluded ? checked : { ...checked, reasons: [...checked.reasons, "Card identity awaits photo review."] };
}

/** Only call with server-derived evidence from this unchanged listing version.
 * Seller corrections do not change the original listing or its fingerprint. */
export function inspectDetailsForReview(details: ListingDetails, request: Required<CardSearchRequest>, now: number,
    resolvedIdentity: ResolvedListingIdentity[] = [], noStampSeen = false): { excluded: boolean; reasons: string[] } {
    const resolved = new Map<IdentityField, string>();
    for (const identity of resolvedIdentity) {
        if (!identity.value.trim() || !identity.evidence.trim() || !identity.photoIndices.length || identity.photoIndices.some(index => !Number.isInteger(index) || index < 1) ||
            !(identity.source === "photo" && identity.field !== "year" || identity.source === "catalog" && ["year", "set", "finish"].includes(identity.field))) continue;
        const prior = resolved.get(identity.field);
        if (prior !== undefined && plainText(prior) !== plainText(identity.value)) return { excluded: true, reasons: ["The photo evidence conflicts about the card identity."] };
        resolved.set(identity.field, identity.value);
    }
    return inspectListingEvidence(details, request, now, resolved, false, noStampSeen);
}

/** Buy It Now, except inside the auctions search (server/auctions), which checks auctions the same way. */
const wantedBuyingOption = () => getProviderContext().listingType === "auction" ? "AUCTION" : "FIXED_PRICE";

function inspectListingEvidence(details: ListingDetails, request: Required<CardSearchRequest>, now: number,
    resolved?: Map<IdentityField, string>, preflight = false, noStampSeen = false): { excluded: boolean; reasons: string[] } {
    const has = (field: IdentityField) => preflight || resolved?.has(field) === true;
    const identity = (field: IdentityField, ...names: string[]) => resolved?.get(field) ?? aspect(details, ...names);
    const reasons: string[] = [];
    if (details.seller?.feedbackPercentage !== null && details.seller?.feedbackPercentage !== undefined && details.seller.feedbackPercentage < 95)
        reasons.push("Seller feedback is below 95%; review their history before considering this listing.");
    if (!validId(details.id) || details.itemGroupType || details.buyingOption !== wantedBuyingOption() || details.availability === "UNAVAILABLE" || details.endTime && !(Date.parse(details.endTime) > now)
        || excludedTitle(details.title)) return { excluded: true, reasons: [] };
    const unproven = request.grader === "raw" ? unprovenCopy(details) : null;
    if (unproven) return { excluded: true, reasons: [unproven] };
    if (!has("name") && !nameMatches(details.title, request)) reasons.push(sellerConflict("name"));
    if (details.availability !== "ACTIVE") reasons.push("Availability was not confirmed by eBay.");
    // Before any AI, code decides only eBay facts (offer type, availability, seller feedback)
    // and drops obvious lots and proxies. The photos decide everything about the card.
    if (preflight) return { excluded: false, reasons };
    // Seller wording never excludes a card: only photo or catalog evidence can. When the
    // photos did not settle a field and the seller's listing contradicts the request, the
    // copy stays out of recommendations instead of being thrown out.
    const contradicts = (field: IdentityField) => {
        if (resolved?.has(field)) return true;
        reasons.push(sellerConflict(field));
        return false;
    };
    const statedName = identity("name", "Card Name", "Pokemon Name"), character = aspect(details, "Character");
    const cardName = statedName ? cardNameWithoutNumber(statedName, request.number) : null;
    if (cardName && normalizedName(cardName) !== normalizedName(request.name)) {
        if (!nameMatches(cardName, request)) { if (contradicts("name")) return { excluded: true, reasons: [] }; }
        else if (!allowsRelatedForms(request)) reasons.push("The seller’s card name includes extra details that need review.");
    }
    if (!cardName && (!character || normalizedName(character) !== speciesOf(request.name))) reasons.push("The exact card name is not confirmed in item specifics.");
    const language = identity("language", "Language");
    if (language && plainText(language) !== "english" && contradicts("language")) return { excluded: true, reasons: [] };
    if (!has("language") && foreignLanguageTitle(details.title)) reasons.push(sellerConflict("language"));
    if (!language) reasons.push("English language is not confirmed in item specifics.");
    // A set and collector number already fix the release, so a seller's missing or different year
    // (often the copyright year) must not hide the card. The year only narrows searches without them.
    if (request.year && !(request.set && request.number)) {
        const statedYear = identity("year", "Year Manufactured", "Year");
        if (statedYear && /^\d{4}$/.test(statedYear.trim()) && Number(statedYear) !== request.year && contradicts("year")) return { excluded: true, reasons: [] };
        if (Number(statedYear) !== request.year) reasons.push("The requested year is not confirmed in item specifics.");
    }
    const cardNumber = identity("number", "Card Number"), titleNumbers = has("number") ? [] : numberInTitle(details.title);
    if (request.number) {
        if (cardNumber && compareCardNumbers(cardNumber, request.number) === false && contradicts("number")) return { excluded: true, reasons: [] };
        if (titleNumbers.length && !titleNumbers.some(number => compareCardNumbers(number, request.number) === true)) reasons.push(sellerConflict("number"));
        const wanted = normalizeCardNumber(request.number)!;
        const supported = [cardNumber, ...titleNumbers].some(number => {
            const candidate = normalizeCardNumber(number);
            return compareCardNumbers(number, request.number) === true && (wanted.total === null || candidate?.total === wanted.total && candidate.totalPrefix === wanted.totalPrefix);
        });
        if (!supported) reasons.push("The exact card number is not confirmed.");
    } else reasons.push("Add a card number to compare the same printing.");
    const cardSet = identity("set", "Set");
    if (request.set) {
        if (cardSet && normalizedSet(cardSet) !== normalizedSet(request.set) && !setsAgree(cardSet, request.set) && !titleNamesPromo(details.title, cardSet, request.set) && contradicts("set")) return { excluded: true, reasons: [] };
        if (!cardSet) reasons.push("The set is not confirmed in item specifics.");
    } else reasons.push("Add the set to compare the same printing.");
    const statedFinish = (words: string | null) => {
        const finish = finishOf(words);
        return finish === "holo" && reverseIsOnlyFoil(request.set, normalizeCardNumber(request.number)?.number) ? "reverse-holo" : finish;
    };
    const declaredFinish = statedFinish(identity("finish", "Finish")), titleFinish = has("finish") ? null : statedFinish(details.title);
    if (declaredFinish && titleFinish && declaredFinish !== titleFinish) reasons.push("The title and item specifics disagree about the finish.");
    if (request.finish === "any") {
        if (request.grader === "raw" || !has("finish") || !declaredFinish) reasons.push("Choose a finish to compare the same printing.");
    }
    else if (declaredFinish && declaredFinish !== request.finish && contradicts("finish")) return { excluded: true, reasons: [] };
    else if (!declaredFinish) reasons.push("The finish is not confirmed in item specifics.");
    const editions = (has("edition") ? [resolved!.get("edition")] : [aspect(details, "Edition"), aspect(details, "Features"), aspect(details, "Set"), details.title]).filter((value): value is string => Boolean(value)).map(editionOf).filter((value): value is NonNullable<typeof value> => value !== null);
    const editionConflict = new Set(editions).size > 1;
    const declaredEdition = editions[0] ?? null;
    if (editionConflict) reasons.push("The title and item specifics disagree about the printing.");
    const vintage = /^(?:base set(?: 2)?|jungle|fossil|team rocket|gym heroes|gym challenge|neo genesis|neo discovery|neo revelation|neo destiny)$/.test(normalizedSet(request.set));
    // Any edition deliberately includes the seller's stated editions. It
    // does not waive contradictory evidence or an explicitly selected edition.
    if (request.edition !== "any") {
        if (!editionConflict && declaredEdition && declaredEdition !== request.edition && contradicts("edition")) return { excluded: true, reasons: [] };
        if (!declaredEdition && (vintage || request.edition !== "unlimited")) reasons.push("The selected printing is not confirmed.");
    }
    const resolvedRaw = has("grader") && /^(?:raw|ungraded)$/i.test(resolved!.get("grader")!);
    const gradingCompany = resolvedRaw ? null : identity("grader", "Professional Grader", "Grading Company"), grade = resolvedRaw ? null : identity("grade", "Grade");
    const raw = has("grader") ? resolvedRaw : /\bungraded\b/i.test(details.condition ?? "") || plainText(aspect(details, "Graded") ?? "") === "no";
    const gradedTitles = has("grader") && has("grade") ? [] : titleGrades(details.title), gradedTitle = gradedTitles.length > 0 && !resolvedRaw;
    if (request.grader === "raw") {
        // Photos showing a slab rule the copy out; seller grading words alone only hold it back.
        if (has("grader") && !resolvedRaw) return { excluded: true, reasons: [] };
        if (!has("grader") && (gradingCompany || grade || gradedTitle || /^graded$/i.test(details.condition ?? ""))) reasons.push(sellerConflict("grader"));
        else if (!raw) reasons.push("The seller has not confirmed that the card is ungraded.");
    } else {
        if (raw && contradicts("grader")) return { excluded: true, reasons: [] };
        const aliases = { PSA: /\b(?:psa|professional sports authenticator)\b/i, CGC: /\bcgc\b/i, BGS: /\b(?:bgs|beckett)\b/i };
        if (gradingCompany && !aliases[request.grader].test(gradingCompany) && contradicts("grader")) return { excluded: true, reasons: [] };
        if (!gradingCompany) reasons.push("The grading company is not confirmed in item specifics.");
        const declaredGrade = grade?.match(/^(\d{1,2}(?:\.5)?)(?:\s|$)/)?.[1];
        if (declaredGrade && Number(declaredGrade) !== Number(request.grade) && contradicts("grade")) return { excluded: true, reasons: [] };
        if (!declaredGrade) reasons.push("The exact grade is not confirmed in item specifics.");
        if (gradedTitles.some(value => !has("grader") && value.grader !== request.grader || !has("grade") && value.grade !== Number(request.grade))) reasons.push("The title and item specifics disagree about the slab’s grader or grade.");
        if (/\b(?:qualifier|altered|authentic only|oc|mc|st|mk|pd)\b/i.test([details.title, grade].join(" "))) reasons.push("The listing may have a grading qualifier; review the label.");
        if (["CGC", "BGS"].includes(request.grader) && /\b(?:pristine|perfect|black label)\b/i.test([details.title, grade, aspect(details, "Grade Description")].join(" "))) reasons.push("This premium grading label needs a separate comparison.");
    }
    const printing = [details.title, aspect(details, "Features"), aspect(details, "Edition"), aspect(details, "Finish")].filter(Boolean).join(" ");
    // A slab label that settled the set and finish outranks seller wording ("Cosmos Holo" on a plain holo).
    const labelSettled = request.grader !== "raw" && resolved?.has("set") === true && resolved.has("finish");
    if (labelSettled) return { excluded: false, reasons };
    const words = plainText(printing);
    // On a raw card the photos answer some of these words. A clear view with no stamp answers the stamp words. A card
    // photographed as non-holo has no foil pattern, and cosmos foil is the ordinary holo on these older sets.
    const seenFinish = request.grader === "raw" && has("finish") ? declaredFinish : null;
    if (!(request.grader === "raw" && noStampSeen) && /\b(?:stamped|staff|prerelease|pokemon center)\b/i.test(words) ||
        !(seenFinish === "non-holo" || seenFinish === "holo" && vintage) && /\b(?:cosmos|cosmic)\b/i.test(words) ||
        seenFinish !== "non-holo" && /\b(?:cracked ice|master ball|pokeball|poke ball)\b/i.test(words) ||
        /\b(?:misprint|autograph|autographed|signed)\b/i.test(words) ||
        !has("set") && /\b(?:anniversary|celebrations|reprint|reproduction)\b/i.test(words) || /^(?:yes|true)$/i.test(aspect(details, "Autographed") ?? "")) reasons.push("This special printing needs a separate comparison.");
    return { excluded: false, reasons };
}

export function pageQuoteStats(items: SearchItem[], zip: string | null) {
    const dropped: Record<string, number> = {};
    let priced = 0;
    for (const item of items) {
        const shipping = shippingQuote(item, zip, (reason, firstDigit) => {
            const key = reason === "postal-mismatch" ? reason + (firstDigit == null ? "-masked" : firstDigit ? "-same-first" : "-different-first") : reason;
            dropped[key] = (dropped[key] ?? 0) + 1;
        });
        if (shipping != null && amount(item.price) != null) priced++;
    }
    return { summaries: items.length, priced, unpriced: items.length - priced, dropped };
}

function fromSummary(item: SearchItem, checkedAt: string, quoteShipping: SearchDependencies["quoteShipping"]): SearchListing {
    const price = amount(item.price), shipping = safePrice(quoteShipping(item));
    const images = photosIn(item);
    return { id: item.itemId, title: item.title, url: `https://www.ebay.com/itm/${item.itemId.split("|")[1]}`, image: images[0] ?? null, images,
        price, shipping, total: price !== null && shipping !== null ? money(price + shipping) : null, condition: item.condition ?? null,
        seller: item.seller ? { username: item.seller.username ?? null, feedbackPercentage: item.seller.feedbackPercentage?.trim() && Number.isFinite(Number(item.seller.feedbackPercentage)) ? Number(item.seller.feedbackPercentage) : null, feedbackScore: item.seller.feedbackScore ?? null } : null,
        checkedAt, detailStatus: "summary", detailsCheckedAt: null, match: "candidate", reasons: ["Listing details have not been refreshed."] };
}
export function searchListingFromDetails(details: ListingDetails, checkedAt: string, reasons: string[]): SearchListing {
    const price = safePrice(details.price), shipping = safePrice(details.shipping);
    if (price === null || price <= 0) reasons.push("A usable Buy It Now price is missing.");
    if (shipping === null) reasons.push("Delivery cost is not confirmed for your destination.");
    const images = sellerImages(details.images), detailsCheckedAt = details.retrievedAt ?? checkedAt;
    return { id: details.id, title: details.title, url: `https://www.ebay.com/itm/${details.id.split("|")[1]}`, image: images[0] ?? null, images, price, shipping,
        total: price !== null && shipping !== null ? money(price + shipping) : null,
        ...(details.arrives && { arrives: details.arrives }), ...(details.returnDays !== undefined && { returnDays: details.returnDays }), condition: details.cardCondition ?? details.condition,
        seller: details.seller, checkedAt: detailsCheckedAt, detailsCheckedAt, detailStatus: "refreshed", sourceFingerprint: listingSourceFingerprint(details),
        match: reasons.length ? "candidate" : "verified", reasons };
}

/** The ways a collector number is written, the printed way first. Catalogs pad some
 * numbers (H01/H32, 002/102) that the card and most sellers write without zeros (H1/H32, 2/102),
 * while newer sets print the zeros themselves (006/165). eBay matches whole words. */
export function numberSpellings(number: string): string[] {
    const plain = number.replace(/(^|[^\d])0+(?=\d)/g, "$1");
    return [...new Set([plain, number])].filter(Boolean);
}

export async function runCardSearch(request: Required<CardSearchRequest>, dependencies: SearchDependencies, signal?: AbortSignal, onBatch?: (batch: CardSearchResponse) => Promise<void>, byCardNumber = false): Promise<CardSearchResponse> {
    const started = performance.now();
    signal?.throwIfAborted();
    // Graded copies are compared for one exact printing, chosen in the catalog picker.
    if (request.grader !== "raw" && !usesGradedQueue(request))
        throw new SearchInputError("Choose the exact printing first. Graded searches need the set and card number.");
    const discovery = isDiscovery(request);
    // Keep the full printed fraction and selected finish in the buyer's search description.
    const baseSet = normalizedSet(request.set) === "base set";
    const number = baseSet
        ? request.number.replace(/^#?0+(\d+)\s*\/\s*102$/, "$1/102") : request.number;
    const query = [request.name, number, request.set, request.finish === "any" ? "" : request.finish.replace("-", " "), ["any", "unlimited"].includes(request.edition) ? "" : request.edition.replace("first-edition", "1st edition"), request.grader === "raw" ? "" : `${request.grader} ${request.grade}`].filter(Boolean).join(" ");
    // Slab labels and short titles often use "#4" instead of "4/102" and omit
    // the finish and edition. Only shorten discovery. Photo review gets the full target.
    const graded = usesGradedQueue(request);
    // Sellers often transcribe "1999 Pokemon Game" from the original English
    // Base Set slab without naming the set. Browse accepts comma-separated
    // alternatives in parentheses. Keep the name, short number, grader and grade.
    const baseLabel = baseSet && (!request.year || request.year === 1999);
    const printing = baseLabel ? "(Base Set,1999)" : promoWords(request.set) ? `(${promoWords(request.set)!.join(",")})` : sellerSetName(request.set);
    // Browse requires every word, so graded queries name only what nearly every
    // seller writes. The card number ("#2", "2/102"), the year and "pokemon" are left out:
    // the category already limits results to Pokemon cards and photos check the rest.
    // Ungraded titles are just as varied ("Venusaur Base Set Holo", "Venusaur
    // 15/102 1999"), and every word is required, so the query names the card and
    // either its number or its set. A first-edition search can lead with a
    // focused page. The broad query still admits titles that omit the edition.
    const spellings = numberSpellings(number);
    const ungradedPrinting = [...spellings, request.set && sellerSetName(request.set)].filter(Boolean);
    const browseQuery = graded
        ? [request.name, byCardNumber ? number : printing, request.grader, request.grade].join(" ")
        : [request.name, ungradedPrinting.length > 1 ? `(${ungradedPrinting.join(",")})` : ungradedPrinting[0] ?? ""].filter(Boolean).join(" ");
    const holder = request.grader === "raw" ? "4000" : "2750";
    const parameters = new URLSearchParams({ q: browseQuery, category_ids: "183454", filter: `buyingOptions:{FIXED_PRICE},deliveryCountry:US,conditionIds:{${holder}}`, limit: String(SEARCH_PAGE_SIZE) });
    // Browse orders by item + shipping with the destination header. Finish
    // the full comparison because quotes and photographed grades can differ.
    const lowestFirst = request.grader !== "raw" && !discovery;
    // Keep broad relevance coverage while spending the third raw Browse call
    // on the cheapest delivered offers that relevance may otherwise miss.
    const mixedRaw = request.grader === "raw" && !byCardNumber;
    const firstEdition = mixedRaw && request.edition === "first-edition";
    if (lowestFirst) parameters.set("sort", "price");
    // Discovery must also admit omitted or incorrectly entered Language.
    // The photo identity stage establishes language before recommendation.
    const hasPriceRange = request.minPrice != null || request.maxPrice != null;
    // eBay's price filter excludes delivery. An item-price ceiling is necessary
    // for a total-price ceiling; a total-price floor is never an item-price floor.
    if (request.maxPrice != null) parameters.set("filter", `${parameters.get("filter")},price:[..${request.maxPrice.toFixed(2)}],priceCurrency:USD`);
    const unique = new Map<string, SearchItem>();
    let pages = 0, attempts = 0, totalFound = 0, partial = false;
    let partialReason: CardSearchResponse["partialReason"];
    const searchId = dependencies.searchId();
    const snapshot = (): CardSearchResponse => {
    const summariesMs = Math.round(performance.now() - started);
    const at = dependencies.now(), checkedAt = at.toISOString();
    const all = [...unique.values()];
    // An ended listing must never take the place of its seller's active one. Any other refused listing, such as one with stock photos,
    // still shows that the photos it shares prove nothing.
    const unfit = new Map(all.map(item => [item.itemId, summaryExclusion(item, at.getTime(), request.grader === "raw")]));
    const shared = request.grader === "raw" ? sharedGalleries(all.filter(item => unfit.get(item.itemId) !== "ended-or-invalid-end-time" && validId(item.itemId) && typeof item.title === "string").map(item => ({ id: item.itemId, refused: Boolean(unfit.get(item.itemId)), images: photosIn(item), title: item.title, condition: item.condition ?? null,
        seller: item.seller?.username ?? null, buyingOption: item.buyingOptions?.includes("AUCTION") ? "AUCTION" as const : "FIXED_PRICE" as const, price: amount(item.price), shipping: safePrice(dependencies.quoteShipping(item)) }))) : null;
    const excluded = (item: SearchItem) => unfit.get(item.itemId) ?? (shared?.has(item.itemId) ? "photos-of-another-copy" : null);
    const summaries = all.filter(item => !excluded(item))
        .map(item => fromSummary(item, checkedAt, dependencies.quoteShipping));
    const ids = identityCandidateIds(summaries, summaries.map(listing => listing.id), request);
    const admitted = new Set(ids);
    const candidates = summaries.filter(item => admitted.has(item.id));
    const benchmark = benchmarkEvidence();
    benchmark?.record("admission", () => {
        const byId = new Map(summaries.map(listing => [listing.id, listing]));
        return { byCardNumber, checkedAt, matches: Math.max(all.length, totalFound),
            retrieved: all.length, candidates: candidates.length, partial, rows: all.map(item => {
                const summary = byId.get(item.itemId);
                const reason = !summary ? excluded(item) : admitted.has(item.itemId) ? "candidate"
                    : meetsSellerFeedbackFloor(summary) ? "candidate-limit" : "seller-feedback-floor";
                return { listingId: item.itemId, reason, candidateTotal: summary?.total ?? null };
            }) };
    });
    // Return discovery immediately so review can overlap later pages.
    // Unknown/stale summary quotes and missing thumbnails cannot discard a copy.
    const notice = [
        `Searched ${pages} eBay ${lowestFirst ? "price-sorted" : mixedRaw && pages >= 3 ? "relevance and price-sorted" : "relevance"} page${pages === 1 ? "" : "s"} and found ${all.length} unique listings (up to ${(crowded ? CROWDED_QUERY_LIMIT : SEARCH_QUERY_LIMIT) * SEARCH_PAGE_SIZE}). Results cover a sample of eBay.`,
        request.grader === "raw" ? "Automatic review checks seller photos and condition; final picks receive a current offer check."
            : "We check delivered prices first, then verify grading labels in seller photos for offers that could make the picks.",
        hasPriceRange ? "Your price range applies to the refreshed item price plus quoted destination shipping, before tax." : "",
        "Summary prices are preliminary; recommendations require a current delivery quote and photo assessment.",
        partial ? "A later eBay page was unavailable; earlier listings were retained." : ""
    ].filter(Boolean).join(" ");

    return { mode: discovery ? "discovery" : "comparison", searchId, query, checkedAt, shippingDestination: dependencies.destination(), totalFound: Math.max(all.length, totalFound),
        searched: all.length, detailChecks: 0, detailAttempts: 0, searchesCompleted: pages, searchesAttempted: attempts,
        ...(partial && { partialReason }),
        timings: { summariesMs, detailsMs: 0, totalMs: Math.round(performance.now() - started) },
        excluded: all.length - candidates.length, verified: [], candidates, best: null, notice,
        identityCandidateIds: ids,
        ...(hasPriceRange && { priceRange: { minPrice: request.minPrice ?? null, maxPrice: request.maxPrice ?? null }, priceExcluded: 0 }) };
    };
    // Graded searches are price-sorted: later pages only matter when the cheaper ones hold
    // too few genuine copies, and the queue never checks a listing priced above the picks.
    // When a card's name with its number or its set matches more than three pages hold, the second page on asks for all three words.
    // Scyther 10/64, December 26: of 1,719 matches we read 471, and the clean copy a careful shopper found was not among them.
    let crowded = false, preciseTotal = 0;
    for (let page = 0; page < (byCardNumber ? 1 : crowded ? CROWDED_QUERY_LIMIT : SEARCH_QUERY_LIMIT); page++) {
        signal?.throwIfAborted();
        const pageParameters = new URLSearchParams(parameters);
        const focusedPage = firstEdition && page === 0;
        const pricePage = mixedRaw && page === SEARCH_QUERY_LIMIT - 1;
        if (focusedPage) pageParameters.set("q", `${browseQuery} (1st,first) edition`);
        if (pricePage) {
            pageParameters.set("sort", "price");
            // Keep two broad pages for shorthand titles. On a saturated holo
            // search, cheaper non-holo printings can fill the broad price page.
            if (!firstEdition && request.finish === "holo" && number && request.set && totalFound > SEARCH_PAGE_SIZE * SEARCH_QUERY_LIMIT)
                pageParameters.set("q", [request.name, spellings.length > 1 ? `(${spellings.join(",")})` : number, sellerSetName(request.set), "holo"].join(" "));
        }
        const precisePage = crowded && !pricePage && page > 0;
        if (precisePage) pageParameters.set("q", [request.name, spellings.length > 1 ? `(${spellings.join(",")})` : number, sellerSetName(request.set)].join(" "));
        const broadPage = firstEdition && !focusedPage ? page - 1 : precisePage ? page === 1 ? 0 : page - SEARCH_QUERY_LIMIT + 1 : page;
        pageParameters.set("offset", String(pricePage ? 0 : broadPage * SEARCH_PAGE_SIZE));
        attempts++;
        let response: Awaited<ReturnType<SearchDependencies["search"]>>;
        let stage: PageStage = "prepare";
        const timings: Partial<Record<PageStage | "publish", number>> = {};
        let since = performance.now();
        const finish = (name: PageStage | "publish") => {
            const now = performance.now();
            timings[name] = (timings[name] ?? 0) + Math.round(now - since);
            since = now;
        };
        try { response = await dependencies.search(pageParameters, signal, next => { finish(stage); stage = next; }); }
        catch (error) {
            signal?.throwIfAborted();
            if (!pages) throw error;
            // Do not log arbitrary error names, messages, request URLs or response bodies.
            const kind = error instanceof StorageUnavailableError ? "storage" : ebayBudgetFailure(error) ? "budget" :
                error instanceof EbayAuthenticationError ? "authentication" : error instanceof EbayError ? "http" :
                error instanceof ProviderTimeoutError || (error instanceof DOMException && error.name === "TimeoutError") ? "timeout" :
                error instanceof ProviderError ? "response" : "unknown";
            const status = error instanceof EbayError && Number.isInteger(error.status) &&
                error.status >= 400 && error.status <= 599 ? error.status : null;
            console.error("Listing page failed", JSON.stringify({ page: page + 1, sort: pageParameters.get("sort") === "price" ? "price" : "default",
                stage, kind, status, code: pageFailureCode(error) }));
            partial = true;
            partialReason = error instanceof StorageUnavailableError ? "storage" : ebayRateLimited(error) ? "ebay-rate-limited" : ebayBudgetFailure(error) ? "ebay-budget" : "ebay-page-failed";
            break;
        }
        signal?.throwIfAborted();
        finish(stage);
        pages++;
        const items = (response.itemSummaries ?? []).slice(0, SEARCH_PAGE_SIZE);
        benchmarkEvidence()?.record("browse-page", () => {
            const destination = dependencies.destination();
            return { byCardNumber, page: page + 1, query: pageParameters.get("q"),
                source: response.benchmarkOrigin?.source ?? "unknown", retrievedAt: response.benchmarkOrigin?.retrievedAt ?? null,
                reportedMatches: response.total ?? null, destination, currency: "USD", rows: items.map(item => ({
                    listingId: item.itemId, title: item.title, price: amount(item.price), shipping: shippingQuote(item, destination),
                    photos: [item.image?.imageUrl, ...(item.additionalImages ?? []).map(i => i.imageUrl)].filter(Boolean) })) };
        });
        if (dependencies.quoteShipping === quotedShipping) {
            const stats = pageQuoteStats(items, dependencies.destination());
            console.info("browse-quotes", { page: pages, ...stats });
        }
        for (const item of items) if (!unique.has(item.itemId)) unique.set(item.itemId, item);
        if (Number.isSafeInteger(response.total) && response.total! >= 0) totalFound = Math.max(totalFound, response.total!);
        if (page === 0) crowded = mixedRaw && !firstEdition && Boolean(number && request.set) && totalFound > SEARCH_PAGE_SIZE * SEARCH_QUERY_LIMIT;
        if (precisePage) preciseTotal = response.total ?? 0;
        if (onBatch) await onBatch(snapshot());
        if (dependencies.quoteShipping === quotedShipping) {
            finish("publish");
            console.info("browse-page-ms", JSON.stringify({ page: pages, ...timings }));
        }
        if (focusedPage) {
            // A short or empty edition query says nothing about sellers who omitted the
            // edition. The workflow may stop here only after checking the photos or a limit.
            if (dependencies.shouldBroaden && !await dependencies.shouldBroaden()) break;
        } else if (crowded && page > 0) {
            // The cheapest listings are always read. After them, pages of the precise words until they run out.
            if (page >= SEARCH_QUERY_LIMIT - 1 && preciseTotal <= (page === SEARCH_QUERY_LIMIT - 1 ? 1 : broadPage + 1) * SEARCH_PAGE_SIZE) break;
        } else if (items.length < SEARCH_PAGE_SIZE || response.total && (broadPage + 1) * SEARCH_PAGE_SIZE >= response.total) break;
    }
    return snapshot();
}

/** Minutes for which development reuses eBay search pages and listing details
 * instead of buying them again (POKESCOUT_EBAY_REUSE_MINUTES, off by default).
 * Delivered totals are still refreshed before final picks. */
export function ebayReuseHours(): number {
    const minutes = Number(process.env.POKESCOUT_EBAY_REUSE_MINUTES);
    return Number.isFinite(minutes) && minutes > 0 ? Math.min(minutes, 24 * 60) / 60 : 0;
}
export async function browsePage(parameters: URLSearchParams, signal?: AbortSignal, onStage?: (stage: PageStage) => void): Promise<BrowsePage> {
    const reuse = ebayReuseHours(), path = `/buy/browse/v1/item_summary/search?${parameters}`;
    const key = reuse ? `browse-page:${createHash("sha256").update(JSON.stringify([path, configuredShippingZip()])).digest("hex")}` : null;
    if (key) onStage?.("cache");
    const saved = key ? await readCache<BrowsePage>(key, reuse) : null;
    onStage?.("prepare");
    const page = saved ?? await ebayGet<BrowsePage>(path, { signal, onStage });
    const origin = benchmarkEvidence() ? { source: saved ? "browse-cache" as const : "ebay-browse" as const,
        retrievedAt: saved ? null : new Date().toISOString() } : null;
    if (key && !saved) await writeCache(key, page).catch(() => {});
    onStage?.("summaries");
    await rememberSearchSummaries(page.itemSummaries);
    return origin ? { ...page, benchmarkOrigin: origin } : page;
}
type BrowsePage = Awaited<ReturnType<SearchDependencies["search"]>>;

function liveBrowse(searchId: string): SearchDependencies {
    return {
        search: browsePage,
        destination: configuredShippingZip, now: () => new Date(), searchId: () => searchId, quoteShipping: quotedShipping,
    };
}

export async function searchByCardNumber(criteria: Required<CardSearchRequest>, inventory: CardSearchResponse,
    signal: AbortSignal, dependencies = liveBrowse(inventory.searchId)) {
    const result = await withProviderContext({ searchId: inventory.searchId }, () => runCardSearch(criteria, dependencies, signal, undefined, true));
    const known = new Set(inventory.identityCandidateIds);
    return result.candidates.filter(row => !known.has(row.id)).slice(0, SEARCH_POOL_SIZE - known.size);
}

export function searchCards(input: unknown, signal?: AbortSignal, onBatch?: (batch: CardSearchResponse) => Promise<void>,
    { searchId = randomUUID(), shouldBroaden }: { searchId?: string; shouldBroaden?: SearchDependencies["shouldBroaden"] } = {}): Promise<CardSearchResponse> {
    const request = parseCardSearch(input);
    return withShippingDestination(() => withProviderContext({ searchId }, async () => {
        const result = await runCardSearch(request, { ...liveBrowse(searchId), shouldBroaden }, signal, onBatch ? async batch => {
            await saveSearchWorkPlan(batch, request, true);
            await saveSearchInventory(batch);
            signal?.throwIfAborted();
            await onBatch(batch);
        } : undefined);
        signal?.throwIfAborted();
        await saveSearchWorkPlan(result, request, Boolean(onBatch));
        await saveSearchInventory(result);
        return result;
    }));
}

/** Price discovery shares the same destination-scoped item cache with review
 * and refresh. No image downloads, identity decisions or AI calls here. */
export function gradedQuote(details: ListingDetails, criteria: Required<CardSearchRequest>, destination: string | null, now: Date): SearchListing {
    const checked = inspectListingPreflight(details, criteria, now.getTime());
    const scoped = details.shippingDestination === destination ? details : { ...details, shipping: null };
    const listing = searchListingFromDetails(scoped, now.toISOString(), checked.reasons);
    // An unavailable quote carries its reason first, so the copy is never dropped silently.
    const problem = details.availability !== "ACTIVE" ? "This listing is no longer available."
        : !meetsSellerFeedbackFloor(listing) ? "The seller's feedback is below 95% positive."
        : listing.price === null || listing.price <= 0 || listing.total === null || !Number.isSafeInteger(cents(listing.total))
            ? "The seller doesn't quote shipping to your address."
        : criteria.minPrice !== null && cents(listing.total) < cents(criteria.minPrice) ||
            criteria.maxPrice !== null && cents(listing.total) > cents(criteria.maxPrice) ? "The delivered price is outside your price range." : null;
    if (!checked.excluded && !problem) return { ...listing, gradedQuote: "available" };
    const reason = checked.excluded ? checked.reasons[0] ?? problem ?? "The listing doesn't match this search." : problem!;
    return { ...listing, gradedQuote: "unavailable", reasons: [reason, ...listing.reasons.filter(item => item !== reason)] };
}

/** Opening any row can load its full gallery without starting an AI analysis. */
export async function getSearchListingDetails(input: unknown, signal?: AbortSignal): Promise<SearchListing> {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new SearchInputError("Choose a listing from a current card search.");
    const body = input as Record<string, unknown>;
    if (Object.keys(body).some(key => !["listingId", "searchId", "criteria", "quoteOnly"].includes(key)) ||
        body.quoteOnly !== undefined && body.quoteOnly !== true || typeof body.listingId !== "string" || !validId(body.listingId) ||
        typeof body.searchId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.searchId))
        throw new SearchInputError("Choose a listing from a current card search.");
    const criteria = parseCardSearch(body.criteria), listingId = body.listingId, searchId = body.searchId;
    if (body.quoteOnly && criteria.grader === "raw") throw new SearchInputError("Choose a graded card for a label comparison.");
    signal?.throwIfAborted();
    return withShippingDestination(() => withProviderContext({ searchId, listingId }, () => limitSearchDetails(async () => {
        signal?.throwIfAborted();
        // Opening a raw row shows the gallery this search already holds: no getItem call.
        const details = body.quoteOnly ? await getCurrentOfferDetails(listingId, signal)
            : (criteria.grader === "raw" ? await searchSummaryDetails(listingId) : null) ?? await getListingDetails(listingId, { maxAgeHours: 5 / 60, signal });
        signal?.throwIfAborted();
        if (details.id !== listingId) throw new SearchInputError("The returned listing did not match this offer.");
        if (body.quoteOnly) return gradedQuote(details, criteria, configuredShippingZip(), new Date());
        const at = new Date(), inspected = inspectListingPreflight(details, criteria, at.getTime());
        const scoped = details.shippingDestination === configuredShippingZip() ? details : { ...details, shipping: null };
        const reasons = inspected.excluded ? ["This listing no longer matches the selected card or current offer requirements.", ...inspected.reasons] : inspected.reasons;
        const listing = searchListingFromDetails(scoped, at.toISOString(), reasons);
        if (listing.images?.length) {
            // Only an opened gallery resolves all its image renditions. Retrieval
            // never downloads every photo from every discovered listing.
            const images = await loadListingImages(listing.images.slice(0, FULL_LISTING_PHOTO_LIMIT), signal,
                { maxImages: FULL_LISTING_PHOTO_LIMIT, tolerateFailures: true, evidenceVersion: listing.sourceFingerprint });
            const validated = new Map(images.map(image => [normalizedPhoto(image.url), image.url]));
            listing.images = listing.images.map(url => validated.get(normalizedPhoto(url)) ?? url);
            listing.image = listing.images[0] ?? null;
        }
        return listing;
    })));
}
