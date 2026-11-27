import { randomUUID } from "node:crypto";
import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { IdentityField, ResolvedListingIdentity } from "../../shared/listing-review.ts";
import { compareCardNumbers, normalizeCardNumber } from "../../shared/card-number.ts";
import { setKey } from "../../shared/sets.ts";
import { cents, money } from "../../shared/money.ts";
import { normalizedPhoto } from "../../shared/listing-evidence.ts";
import { ebayGet, EbayError, configuredShippingZip } from "../ebay/api.ts";
import { getListingDetails, quotedShipping, type ListingDetails } from "../ebay/listings.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { withShippingDestination } from "../ebay/shipping-destination.ts";
import { createLimiter } from "../lib/concurrency.ts";
import { listingSourceFingerprint } from "./listing-source.ts";
import { storageFailure } from "../lib/storage-failure.ts";
import { ebayBudgetFailure } from "../ebay/daily-budget.ts";

// Bounded complementary pages preserve higher-quality copies beyond cheap results.
// Every fresh request still goes through the existing daily-reserve guard.
export const SEARCH_PAGE_SIZE = 200;
export const SEARCH_QUERY_LIMIT = 2;
export const DETAIL_CHECK_LIMIT = 40;
export const DETAIL_CONCURRENCY = 4;
export const DETAIL_WORK_BUDGET_MS = 60_000;
const limitDetails = createLimiter(DETAIL_CONCURRENCY);

interface Amount { value: string; currency: string }
export interface SearchItem {
    itemId: string; title: string; itemGroupType?: string; buyingOptions?: string[];
    price?: Amount; image?: { imageUrl: string }; condition?: string;
    additionalImages?: { imageUrl: string }[];
    shippingOptions?: { shippingCost?: Amount; shippingCostType?: string; shipToLocationUsedForEstimate?: { country?: string; postalCode?: string } }[];
    seller?: { username?: string; feedbackPercentage?: string; feedbackScore?: number };
    itemEndDate?: string;
}
export interface SearchDependencies {
    search: (parameters: URLSearchParams, signal?: AbortSignal) => Promise<{ itemSummaries?: SearchItem[]; total?: number }>;
    details: (id: string, signal?: AbortSignal) => Promise<ListingDetails>;
    destination: () => string | null;
    now: () => Date;
    searchId: () => string;
    quoteShipping: (item: SearchItem) => number | null;
    /** Injectable deadline for deterministic offline checks; production uses 60 seconds. */
    detailDeadline?: (timeoutMs: number) => AbortSignal;
}

export class SearchInputError extends Error {}

/** Any condition waives the condition filter, while keeping its cautions visible. */
export function blocksOfferComparison(reason: string, request: Required<CardSearchRequest>): boolean {
    return request.grader !== "raw" || request.condition !== "any" || ![
        "The card condition is not confirmed by the seller.",
        "The seller discloses damage; inspect the condition notes and photos.",
    ].includes(reason);
}

const text = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const phrase = (haystack: string, needle: string) => (` ${text(haystack)} `).includes(` ${text(needle)} `);
const validId = (id: string) => /^v1\|\d{9,15}\|0$/.test(id);
const amount = (value: Amount | undefined) => value?.currency === "USD" && typeof value.value === "string" && value.value.trim() && Number.isFinite(Number(value.value)) && Number(value.value) >= 0 ? money(Number(value.value)) : null;
const safeImage = (url: string | undefined): string | null => {
    if (!url) return null;
    try { const parsed = new URL(url); return parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.port && (parsed.hostname === "i.ebayimg.com" || parsed.hostname.endsWith(".ebayimg.com")) ? parsed.href : null; }
    catch { return null; }
};
/** Keep seller order and the largest actual URL supplied for an equivalent photo. */
function sellerImages(values: readonly string[]): string[] {
    const photos = new Map<string, string>();
    const size = (url: string) => Number(new URL(url).pathname.match(/\/s-l(\d+)(?=\.)/)?.[1] ?? 0);
    for (const value of values) {
        const url = safeImage(value); if (!url) continue;
        const key = normalizedPhoto(url), old = photos.get(key);
        if (!old || size(url) > size(old)) photos.set(key, url);
    }
    return [...photos.values()];
}
const safePrice = (value: number | null) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? money(value) : null;

export function parseCardSearch(input: unknown): Required<CardSearchRequest> {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new SearchInputError("Enter a Pokémon card name.");
    const body = input as Record<string, unknown>;
    const field = (name: string, max: number) => {
        if (body[name] == null) return "";
        if (typeof body[name] !== "string" || body[name].length > max || /[\u0000-\u001f]/.test(body[name])) throw new SearchInputError(`Check the ${name} field.`);
        return body[name].trim().replace(/\s+/g, " ");
    };
    const name = field("name", 60), number = field("number", 25), set = field("set", 80), grade = field("grade", 4);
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
    if (text(name).length < 2) throw new SearchInputError("Enter a Pokémon card name of at least two characters.");
    if (number && !/^#?[a-zA-Z-]*\d+[a-zA-Z]*(?:\s*\/\s*[a-zA-Z-]*\d+[a-zA-Z]*)?$/.test(number)) throw new SearchInputError("Enter a card number such as 4/102 or GG44/GG70.");
    const choice = <T extends string>(key: string, options: readonly T[], fallback: T): T => {
        const value = body[key] ?? fallback;
        if (typeof value !== "string" || !options.includes(value as T)) throw new SearchInputError(`Choose a valid ${key}.`);
        return value as T;
    };
    const finish = choice("finish", ["any", "holo", "reverse-holo", "non-holo"], "any");
    const condition = choice("condition", ["near-mint", "lightly-played", "any"], "near-mint");
    const grader = choice("grader", ["raw", "PSA", "CGC", "BGS"], "raw");
    const edition = choice("edition", ["any", "unlimited", "first-edition", "shadowless"], "any");
    if (grader !== "raw" && (!/^\d{1,2}(?:\.5)?$/.test(grade) || Number(grade) < 1 || Number(grade) > 10 || grader === "PSA" && !Number.isInteger(Number(grade)))) throw new SearchInputError("Choose a valid grade from 1 to 10.");
    return { name, year, number, set, grade: grader === "raw" ? "" : grade, finish, condition, grader, edition, minPrice, maxPrice };
}

function excludedTitle(title: string): boolean {
    const normalized = text(title);
    return /\b(lot|lots|bundle|bundles|bulk|proxy|proxies|replica|custom|orica|novelty|repack|mystery|random|digital|sticker|stickers|plush|poster|posters|keychain|playmat)\b/.test(normalized)
        || /\b(code|codes|ptcgo|ptcgl|you pick|pick your|choose your|select your|tcg pocket|no card|empty slab|case only|slab only|label only|art print|fan art|fan made|display art|art card|metal card|gold plated)\b/.test(normalized)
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
    && !/\b[a-z]+ s\b|\d/.test(text(request.name));
function wrongForm(title: string, name: string) {
    const normalized = text(title), wanted = text(name);
    return FORM_WORDS.some(form => !phrase(name, form) && (phrase(title, `${name} ${form}`) || phrase(title, `${form} ${name}`)))
        || new RegExp(`\\b(?:[a-z]+ s|team rocket s|team rockets|rockets) ${wanted}\\b`).test(normalized);
}
const foreignLanguageTitle = (title: string) => /\b(?:japanese|japan|jpn|korean|chinese|german|french|italian|spanish|portuguese)\b/.test(text(title));
const nameMatches = (title: string, request: Required<CardSearchRequest>) => phrase(title, request.name)
    && (allowsRelatedForms(request) || !wrongForm(title, request.name));
const conditionWords = (title: string) => title.replace(/\b\d+\s*HP\b/gi, "");
function incompatibleWear(title: string, request: Required<CardSearchRequest>) {
    if (request.grader !== "raw" || request.condition === "any") return false;
    const words = conditionWords(title);
    return /\b(?:mp|hp|moderately played|heavily played|damaged|damage|creased|dmg)\b/i.test(words)
        || request.condition === "near-mint" && /\b(?:lp|lightly played|played)\b/i.test(words);
}
function summaryEligible(item: SearchItem, now: number) {
    return validId(item.itemId) && typeof item.title === "string" && !item.itemGroupType && item.buyingOptions?.includes("FIXED_PRICE") && !item.buyingOptions.includes("AUCTION")
        && !excludedTitle(item.title)
        && (!item.itemEndDate || Date.parse(item.itemEndDate) > now);
}
function aspect(details: ListingDetails, ...names: string[]): string | null {
    for (const name of names) {
        const entry = Object.entries(details.aspects).find(([key]) => text(key) === text(name));
        if (entry && entry[1].trim()) return entry[1].trim();
    }
    return null;
}
function finishOf(value: string | null): CardSearchRequest["finish"] | null {
    if (!value) return null;
    const normalized = text(value);
    if (/\breverse\b/.test(normalized) && /\b(?:holo|holofoil|holographic|foil)\b/.test(normalized)) return "reverse-holo";
    if (/\b(?:non holo|non holofoil|nonholo|nonholofoil|non holographic|non foil|regular|normal)\b/.test(normalized)) return "non-holo";
    if (/\b(?:holo|holofoil|holographic|foil)\b/.test(normalized)) return "holo";
    return null;
}
function editionOf(value: string): CardSearchRequest["edition"] | null {
    const normalized = text(value);
    if (/\b(?:1st|first) edition\b/.test(normalized)) return "first-edition";
    if (/\bshadowless\b/.test(normalized)) return "shadowless";
    if (/\bunlimited\b/.test(normalized)) return "unlimited";
    return null;
}
function numberInTitle(title: string): string[] {
    return [...title.matchAll(/\b([a-zA-Z-]*\d+[a-zA-Z]*\s*\/\s*[a-zA-Z-]*\d+[a-zA-Z]*)\b/g)].map(match => match[1]);
}
const normalizedName = (value: string) => text(value).replace(/^pokemon /, "");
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
    "sword shield evolving skies": "evolving skies", "swsh evolving skies": "evolving skies", "swsh07 evolving skies": "evolving skies",
};
const normalizedSet = (value: string) => { const key = setKey(value); return SET_ALIASES[key] ?? key; };
function speciesOf(name: string) {
    let result = text(name).replace(/^(?:team )?[a-z]+ s /, "");
    for (const form of FORM_WORDS) result = result.replace(new RegExp(`\\b${form}\\b`, "g"), " ");
    return result.replace(/\s+/g, " ").trim();
}
function titleGrades(title: string) {
    return [...title.matchAll(/\b(PSA|CGC|BGS|SGC|TAG|ACE|BECKETT)\s*(\d{1,2}(?:\.5)?)(?:\b|$)/gi)].map(match => ({ grader: match[1].toUpperCase() === "BECKETT" ? "BGS" : match[1].toUpperCase(), grade: Number(match[2]) }));
}
function disclosesDamage(value: string) {
    const positive = value.replace(/\b(?:no|without)\s+(?:(?:visible|noticeable|major|obvious)\s+)?(?:dents?|creases?|damage|tears?|peeling)(?:\s+(?:or|and)\s+(?:dents?|creases?|damage|tears?|peeling))*/gi, "");
    return /\b(?:crease|creased|creasing|creases|dent|dented|dents|damage|damaged|tear|torn|peel|peeling)\b/i.test(positive);
}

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
    resolvedIdentity: ResolvedListingIdentity[] = []): { excluded: boolean; reasons: string[] } {
    const resolved = new Map<IdentityField, string>();
    for (const identity of resolvedIdentity) {
        if (!identity.value.trim() || !identity.evidence.trim() || !identity.photoIndices.length || identity.photoIndices.some(index => !Number.isInteger(index) || index < 1) ||
            identity.source !== (identity.field === "year" ? "catalog" : "photo")) continue;
        const prior = resolved.get(identity.field);
        if (prior !== undefined && text(prior) !== text(identity.value)) return { excluded: true, reasons: ["The photo evidence conflicts about the card identity."] };
        resolved.set(identity.field, identity.value);
    }
    return inspectListingEvidence(details, request, now, resolved);
}

function inspectListingEvidence(details: ListingDetails, request: Required<CardSearchRequest>, now: number,
    resolved?: Map<IdentityField, string>, preflight = false): { excluded: boolean; reasons: string[] } {
    const has = (field: IdentityField) => preflight || resolved?.has(field) === true;
    const identity = (field: IdentityField, ...names: string[]) => resolved?.get(field) ?? aspect(details, ...names);
    const reasons: string[] = [];
    if (details.seller?.feedbackPercentage !== null && details.seller?.feedbackPercentage !== undefined && details.seller.feedbackPercentage < 95)
        reasons.push("Seller feedback is below 95%; review their history before considering this listing.");
    if (!validId(details.id) || details.itemGroupType || details.buyingOption !== "FIXED_PRICE" || details.availability === "UNAVAILABLE" || details.endTime && !(Date.parse(details.endTime) > now)
        || excludedTitle(details.title) || !has("name") && !nameMatches(details.title, request)) return { excluded: true, reasons: [] };
    if (details.availability !== "ACTIVE") reasons.push("Availability was not confirmed by eBay.");
    if (preflight) {
        if (details.conditionNotes.some(disclosesDamage) || disclosesDamage(details.title)) reasons.push("The seller discloses damage; inspect the condition notes and photos.");
        return { excluded: false, reasons };
    }
    const statedName = identity("name", "Card Name", "Pokemon Name"), character = aspect(details, "Character");
    const cardName = statedName ? cardNameWithoutNumber(statedName, request.number) : null;
    if (cardName && normalizedName(cardName) !== normalizedName(request.name)) {
        if (!nameMatches(cardName, request)) return { excluded: true, reasons: [] };
        if (!allowsRelatedForms(request)) reasons.push("The seller’s card name includes extra details that need review.");
    }
    if (!cardName && (!character || normalizedName(character) !== speciesOf(request.name))) reasons.push("The exact card name is not confirmed in item specifics.");
    const language = identity("language", "Language");
    if (language && text(language) !== "english") return { excluded: true, reasons: [] };
    if (!has("language") && foreignLanguageTitle(details.title)) return { excluded: true, reasons: [] };
    if (!language) reasons.push("English language is not confirmed in item specifics.");
    if (request.year) {
        const statedYear = identity("year", "Year Manufactured", "Year");
        if (statedYear && /^\d{4}$/.test(statedYear.trim()) && Number(statedYear) !== request.year) return { excluded: true, reasons: [] };
        if (Number(statedYear) !== request.year) reasons.push("The requested year is not confirmed in item specifics.");
    }
    const cardNumber = identity("number", "Card Number"), titleNumbers = has("number") ? [] : numberInTitle(details.title);
    if (request.number) {
        if (cardNumber && compareCardNumbers(cardNumber, request.number) === false) return { excluded: true, reasons: [] };
        if (titleNumbers.length && !titleNumbers.some(number => compareCardNumbers(number, request.number) === true)) return { excluded: true, reasons: [] };
        const wanted = normalizeCardNumber(request.number)!;
        const supported = [cardNumber, ...titleNumbers].some(number => {
            const candidate = normalizeCardNumber(number);
            return compareCardNumbers(number, request.number) === true && (wanted.total === null || candidate?.total === wanted.total && candidate.totalPrefix === wanted.totalPrefix);
        });
        if (!supported) reasons.push("The exact card number is not confirmed.");
    } else reasons.push("Add a card number to compare the same printing.");
    const cardSet = identity("set", "Set");
    if (request.set) {
        if (cardSet && normalizedSet(cardSet) !== normalizedSet(request.set)) return { excluded: true, reasons: [] };
        if (!cardSet) reasons.push("The set is not confirmed in item specifics.");
    } else reasons.push("Add the set to compare the same printing.");
    const declaredFinish = finishOf(identity("finish", "Finish")), titleFinish = has("finish") ? null : finishOf(details.title);
    if (declaredFinish && titleFinish && declaredFinish !== titleFinish) reasons.push("The title and item specifics disagree about the finish.");
    if (request.finish === "any") reasons.push("Choose a finish to compare the same printing.");
    else if (declaredFinish && declaredFinish !== request.finish) return { excluded: true, reasons: [] };
    else if (!declaredFinish) reasons.push("The finish is not confirmed in item specifics.");
    const editions = (has("edition") ? [resolved!.get("edition")] : [aspect(details, "Edition"), aspect(details, "Features"), aspect(details, "Set"), details.title]).filter((value): value is string => Boolean(value)).map(editionOf).filter((value): value is NonNullable<typeof value> => value !== null);
    const editionConflict = new Set(editions).size > 1;
    const declaredEdition = editions[0] ?? null;
    if (editionConflict) reasons.push("The title and item specifics disagree about the printing.");
    const vintage = /^(?:base set(?: 2)?|jungle|fossil|team rocket|gym heroes|gym challenge|neo genesis|neo discovery|neo revelation|neo destiny)$/.test(normalizedSet(request.set));
    // Any edition deliberately includes the seller's stated editions. It
    // does not waive contradictory evidence or an explicitly selected edition.
    if (request.edition !== "any") {
        if (!editionConflict && declaredEdition && declaredEdition !== request.edition) return { excluded: true, reasons: [] };
        if (!declaredEdition && (vintage || request.edition !== "unlimited")) reasons.push("The selected printing is not confirmed.");
    }
    const resolvedRaw = has("grader") && /^(?:raw|ungraded)$/i.test(resolved!.get("grader")!);
    const gradingCompany = resolvedRaw ? null : identity("grader", "Professional Grader", "Grading Company"), grade = resolvedRaw ? null : identity("grade", "Grade");
    const raw = has("grader") ? resolvedRaw : /\bungraded\b/i.test(details.condition ?? "") || text(aspect(details, "Graded") ?? "") === "no";
    const gradedTitles = has("grader") && has("grade") ? [] : titleGrades(details.title), gradedTitle = gradedTitles.length > 0 && !resolvedRaw;
    if (request.grader === "raw") {
        if (gradingCompany || grade || gradedTitle || !has("grader") && /^graded$/i.test(details.condition ?? "")) return { excluded: true, reasons: [] };
        if (!raw) reasons.push("The seller has not confirmed that the card is ungraded.");
        const condition = text(details.cardCondition ?? aspect(details, "Card Condition") ?? "");
        const nearMint = /\bnear mint\b/.test(condition) || condition === "mint";
        const lightlyPlayed = /\blightly played\b/.test(condition) || condition === "excellent";
        if (!condition) reasons.push("The card condition is not confirmed by the seller.");
        else if (!resolved && (request.condition === "near-mint" && !nearMint || request.condition === "lightly-played" && !lightlyPlayed)) return { excluded: true, reasons: [] };
        if (details.conditionNotes.some(disclosesDamage) || disclosesDamage(details.title)) reasons.push("The seller discloses damage; inspect the condition notes and photos.");
        if (!resolved && incompatibleWear(details.title, request)) reasons.push("The title and item specifics disagree about wear.");
    } else {
        if (raw) return { excluded: true, reasons: [] };
        const aliases = { PSA: /\b(?:psa|professional sports authenticator)\b/i, CGC: /\bcgc\b/i, BGS: /\b(?:bgs|beckett)\b/i };
        if (gradingCompany && !aliases[request.grader].test(gradingCompany)) return { excluded: true, reasons: [] };
        if (!gradingCompany) reasons.push("The grading company is not confirmed in item specifics.");
        const declaredGrade = grade?.match(/^(\d{1,2}(?:\.5)?)(?:\s|$)/)?.[1];
        if (declaredGrade && Number(declaredGrade) !== Number(request.grade)) return { excluded: true, reasons: [] };
        if (!declaredGrade) reasons.push("The exact grade is not confirmed in item specifics.");
        if (gradedTitles.some(value => !has("grader") && value.grader !== request.grader || !has("grade") && value.grade !== Number(request.grade))) reasons.push("The title and item specifics disagree about the slab’s grader or grade.");
        if (/\b(?:qualifier|altered|authentic only|oc|mc|st|mk|pd)\b/i.test([details.title, grade].join(" "))) reasons.push("The listing may have a grading qualifier; review the label.");
        if (["CGC", "BGS"].includes(request.grader) && /\b(?:pristine|perfect|black label)\b/i.test([details.title, grade, aspect(details, "Grade Description")].join(" "))) reasons.push("This premium grading label needs a separate comparison.");
    }
    const printing = [details.title, aspect(details, "Features"), aspect(details, "Edition"), aspect(details, "Finish")].filter(Boolean).join(" ");
    if (/\b(?:stamped|staff|prerelease|pokemon center|cosmos|cosmic|cracked ice|master ball|pokeball|poke ball|misprint|autograph|autographed|signed)\b/i.test(text(printing)) ||
        !has("set") && /\b(?:anniversary|celebrations|reprint|reproduction)\b/i.test(text(printing)) || /^(?:yes|true)$/i.test(aspect(details, "Autographed") ?? "")) reasons.push("This special printing needs a separate comparison.");
    return { excluded: false, reasons };
}

function fromSummary(item: SearchItem, checkedAt: string, quoteShipping: SearchDependencies["quoteShipping"]): SearchListing {
    const price = amount(item.price), shipping = safePrice(quoteShipping(item));
    const images = sellerImages([item.image?.imageUrl, ...(item.additionalImages ?? []).map(image => image.imageUrl)].filter((url): url is string => Boolean(url)));
    return { id: item.itemId, title: item.title, url: `https://www.ebay.com/itm/${item.itemId.split("|")[1]}`, image: images[0] ?? null, images,
        price, shipping, total: price !== null && shipping !== null ? money(price + shipping) : null, condition: item.condition ?? null,
        seller: item.seller ? { username: item.seller.username ?? null, feedbackPercentage: Number.isFinite(Number(item.seller.feedbackPercentage)) ? Number(item.seller.feedbackPercentage) : null, feedbackScore: item.seller.feedbackScore ?? null } : null,
        checkedAt, detailStatus: "summary", detailsCheckedAt: null, match: "candidate", reasons: ["Listing details have not been refreshed."] };
}
function fromDetails(details: ListingDetails, checkedAt: string, reasons: string[], request: Required<CardSearchRequest>): SearchListing {
    const price = safePrice(details.price), shipping = safePrice(details.shipping);
    if (price === null || price <= 0) reasons.push("A usable Buy It Now price is missing.");
    if (shipping === null) reasons.push("Delivery cost is not confirmed for your destination.");
    const images = sellerImages(details.images), detailsCheckedAt = details.retrievedAt ?? checkedAt;
    return { id: details.id, title: details.title, url: `https://www.ebay.com/itm/${details.id.split("|")[1]}`, image: images[0] ?? null, images, price, shipping,
        total: price !== null && shipping !== null ? money(price + shipping) : null, condition: details.cardCondition ?? details.condition,
        seller: details.seller, checkedAt: detailsCheckedAt, detailsCheckedAt, detailStatus: "refreshed", sourceFingerprint: listingSourceFingerprint(details),
        match: reasons.some(reason => blocksOfferComparison(reason, request)) ? "candidate" : "verified", reasons };
}

/** Discovery priorities are not condition judgments. Higher prices and seller
 * quality claims only earn a review slot; AI must inspect the actual copy. */
function diverseDetailQueue(items: SearchListing[], relevance: Map<string, number>, priority: (listing: SearchListing) => number): SearchListing[] {
    const result: SearchListing[] = [], seen = new Set<string>();
    const cheap = (a: SearchListing, b: SearchListing) => (a.total ?? Infinity) - (b.total ?? Infinity) || (a.price ?? Infinity) - (b.price ?? Infinity);
    const qualityCue = (item: SearchListing) => Number(/\b(?:mint|nm|pack fresh|clean|excellent)\b/i.test(item.title + " " + item.condition)) * 2 + Number(Boolean(item.image));
    for (const band of [...new Set(items.map(priority))].sort((a, b) => a - b)) {
        const group = items.filter(item => priority(item) === band), byPrice = [...group].sort(cheap);
        // Visit different price ranges early instead of treating cheap worn
        // copies as proof that a cleaner, more expensive copy cannot be useful.
        const spread = [.5, .75, .25, 1, .1, .9, .4, .6, .2, .8].flatMap(fraction => {
            const item = byPrice[Math.min(byPrice.length - 1, Math.floor(byPrice.length * fraction))]; return item ? [item] : [];
        });
        const lanes = [byPrice,
            [...group].sort((a, b) => (relevance.get(a.id) ?? Infinity) - (relevance.get(b.id) ?? Infinity)),
            [...group].sort((a, b) => qualityCue(b) - qualityCue(a) || cheap(a, b)),
            [...spread, ...byPrice]];
        const positions = lanes.map(() => 0);
        while (result.length < DETAIL_CHECK_LIMIT) {
            let added = false;
            for (let lane = 0; lane < lanes.length && result.length < DETAIL_CHECK_LIMIT; lane++) {
                let item: SearchListing | undefined;
                while ((item = lanes[lane][positions[lane]++])) {
                    if (seen.has(item.id)) continue;
                    seen.add(item.id); result.push(item); added = true; break;
                }
            }
            if (!added) break;
        }
        if (result.length >= DETAIL_CHECK_LIMIT) break;
    }
    return result;
}

// Storage or shared work may settle after cancellation. Do not let it hold up
// the partial response, and keep both eventual outcomes handled.
function waitForDetails(work: () => Promise<ListingDetails>, signal: AbortSignal): Promise<ListingDetails> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const aborted = () => reject(signal.reason);
        signal.addEventListener("abort", aborted, { once: true });
        Promise.resolve().then(() => { signal.throwIfAborted(); return work(); }).then(value => {
            signal.removeEventListener("abort", aborted); resolve(value);
        }, error => { signal.removeEventListener("abort", aborted); reject(error); });
    });
}

export async function runCardSearch(request: Required<CardSearchRequest>, dependencies: SearchDependencies, signal?: AbortSignal): Promise<CardSearchResponse> {
    const started = performance.now();
    signal?.throwIfAborted();
    const discovery = isDiscovery(request);
    const query = [request.name, request.year || "", request.number, request.set, request.finish === "any" ? "" : request.finish.replace("-", " "), request.edition === "any" ? "" : request.edition.replace("first-edition", "1st edition"), request.grader === "raw" ? "" : `${request.grader} ${request.grade}`].filter(Boolean).join(" ");
    const parameters = new URLSearchParams({ q: `pokemon ${query}`, category_ids: "183454", filter: "buyingOptions:{FIXED_PRICE},deliveryCountry:US", limit: String(SEARCH_PAGE_SIZE),
        aspect_filter: "categoryId:183454,Language:{English}" });
    const hasPriceRange = request.minPrice != null || request.maxPrice != null;
    const totalWithinRange = (total: number | null) => total !== null &&
        (request.minPrice == null || cents(total) >= cents(request.minPrice)) &&
        (request.maxPrice == null || cents(total) <= cents(request.maxPrice));
    // eBay's price filter excludes delivery. An item-price ceiling is necessary
    // for a total-price ceiling; a total-price floor is never an item-price floor.
    if (request.maxPrice != null) parameters.set("filter", `${parameters.get("filter")},price:[..${request.maxPrice.toFixed(2)}],priceCurrency:USD`);
    // Cheapest-first broad searches are flooded by digital codes and pick-list
    // variants. Discover relevant cards first; price-sort only a specified card.
    if (!discovery) parameters.set("sort", "price");
    const queries = [parameters];
    if (!discovery) {
        const relaxed = new URLSearchParams(parameters);
        relaxed.set("q", `pokemon ${[request.name, request.number, request.set, request.grader === "raw" ? "" : `${request.grader} ${request.grade}`].filter(Boolean).join(" ")}`);
        relaxed.delete("sort");
        // Sellers may omit Language and printing metadata. Keep those listings
        // discoverable; known wrong-language evidence is still excluded later.
        relaxed.delete("aspect_filter");
        queries.push(relaxed);
    }
    const responses = await Promise.allSettled(queries.map(queryParameters => dependencies.search(queryParameters, signal)));
    signal?.throwIfAborted();
    const completedSearches = responses.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    if (!completedSearches.length) throw (responses[0] as PromiseRejectedResult).reason;
    const summariesMs = Math.round(performance.now() - started);
    const at = dependencies.now(), checkedAt = at.toISOString();
    const unique = new Map<string, SearchItem>(), relevance = new Map<string, number>();
    responses.forEach((result, queryIndex) => {
        if (result.status !== "fulfilled") return;
        (result.value.itemSummaries ?? []).slice(0, SEARCH_PAGE_SIZE).forEach((item, index) => {
            if (!unique.has(item.itemId)) unique.set(item.itemId, item);
            if (queryIndex === queries.length - 1) relevance.set(item.itemId, index);
        });
    });
    const all = [...unique.values()];
    const eligible = all.filter(item => {
        return summaryEligible(item, at.getTime());
    }).map(item => fromSummary(item, checkedAt, dependencies.quoteShipping));
    // Spend the bounded detail checks on likely budget matches first, then
    // unknown quotes, then known out-of-range quotes. These are priorities only:
    // a stale quote never excludes a listing before its available fresh check.
    const pricePriority = (listing: SearchListing) => totalWithinRange(listing.total) ? 0 : listing.total === null ? 1 : 2;
    const queue = diverseDetailQueue(eligible, relevance, listing => hasPriceRange ? pricePriority(listing) : 0);
    const verified: SearchListing[] = [], candidates: SearchListing[] = [];
    let detailChecks = 0, detailAttempts = 0, excluded = all.length - eligible.length, cursor = 0;
    let partialReason: CardSearchResponse["partialReason"] = completedSearches.length < queries.length ? "provider-unavailable" : undefined;
    // A partial provider page can remain useful, but a ledger/storage failure
    // is never permission to start a fresh detail phase from the other page.
    let stopDetails = responses.some(result => result.status === "rejected" && (storageFailure(result.reason) || ebayBudgetFailure(result.reason)));
    const attempted = new Set<string>();
    const detailsStarted = performance.now();
    const deadline = (dependencies.detailDeadline ?? AbortSignal.timeout)(DETAIL_WORK_BUDGET_MS);
    const detailSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const worker = async () => {
        while (cursor < queue.length && !stopDetails) {
            signal?.throwIfAborted();
            if (deadline.aborted) {
                partialReason = "detail-time-limit"; stopDetails = true; break;
            }
            const candidate = queue[cursor++];
            detailAttempts++; attempted.add(candidate.id);
            try {
                const details = await waitForDetails(() => dependencies.details(candidate.id, detailSignal), detailSignal);
                detailSignal.throwIfAborted();
                if (details.id !== candidate.id) {
                    excluded++;
                    continue;
                }
                detailChecks++;
                const strict = inspectDetails(details, request, dependencies.now().getTime());
                const result = strict.excluded || strict.reasons.some(reason => /disagree|special printing|extra details/.test(reason))
                    ? inspectListingPreflight(details, request, dependencies.now().getTime()) : strict;
                if (result.excluded) { excluded++; continue; }
                const scopedDetails = details.shippingDestination === dependencies.destination() ? details : { ...details, shipping: null };
                const listing = fromDetails(scopedDetails, dependencies.now().toISOString(), result.reasons, request);
                (listing.match === "verified" ? verified : candidates).push(listing);
            } catch (error) {
                signal?.throwIfAborted();
                if (deadline.aborted) {
                    partialReason = "detail-time-limit"; stopDetails = true;
                    candidates.push({ ...candidate, detailStatus: "timed-out", reasons: ["Current listing details could not be checked before the search time limit."] });
                    continue;
                }
                if (error instanceof EbayError && [404, 410].includes(error.status)) { excluded++; continue; }
                partialReason = "provider-unavailable"; stopDetails = true;
                candidates.push({ ...candidate, detailStatus: "unavailable", reasons: ["Current listing details could not be checked. Try again later."] });
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(DETAIL_CONCURRENCY, queue.length) }, worker));
    signal?.throwIfAborted();
    for (const candidate of eligible) if (!attempted.has(candidate.id)) candidates.push(candidate);
    const byTotal = (a: SearchListing, b: SearchListing) => (a.total ?? Infinity) - (b.total ?? Infinity) || a.id.localeCompare(b.id);
    verified.sort(byTotal);
    candidates.sort(byTotal);
    let priceExcluded = 0;
    const keepPrice = (listing: SearchListing) => {
        const within = !hasPriceRange || totalWithinRange(listing.total);
        if (!within) priceExcluded++;
        return within;
    };
    // Filter only after refreshing details: an old low item price, high shipping
    // estimate or missing summary quote must not discard an eligible fresh total.
    const pricedVerified = verified.filter(keepPrice), pricedCandidates = candidates.filter(keepPrice);
    excluded += priceExcluded;
    // The awaited workers can set either reason; TypeScript does not follow
    // their closure assignments when narrowing the initial query outcome.
    const finalPartialReason = partialReason as CardSearchResponse["partialReason"];
    const notice = [discovery ? "Showing cards across printings, ordered by item plus quoted shipping. Add a set and card number when you want to compare the same card."
        : "Found current offers for the selected card.",
        `Searched ${completedSearches.length} of ${queries.length} planned eBay queries and found ${all.length} unique summaries. Refreshed ${detailChecks} of ${detailAttempts} attempted listing details, with up to ${DETAIL_CHECK_LIMIT} attempts across price and relevance ranges. Results cover a sample of eBay.`,
        !discovery && (!request.number || !request.set) ? "Add card number and set to compare the same printing." : "",
        !discovery && request.finish === "any" ? "Choose a finish for a comparable best match." : "",
        !discovery && request.edition === "any" ? "Any edition compares available editions together; check each listing's stated edition." : "",
        hasPriceRange ? "The price range includes item price plus quoted shipping, before tax." : "",
        priceExcluded ? `${priceExcluded} ${priceExcluded === 1 ? "listing was" : "listings were"} omitted because the quoted total was unknown or outside your price range.` : "",
        finalPartialReason === "detail-time-limit" ? "Further detail checks stopped at the 60-second time limit. Completed checks are retained; other listings remain unrefreshed candidates." : "",
        finalPartialReason === "provider-unavailable" ? "Some planned retrieval could not complete because eBay or its request allowance was unavailable. Further detail checks stopped if a detail request failed." : "",
        "Prices include quoted shipping, before tax. Retrieval uses seller listing data; automatic photo review checks card identity and condition before deal selection."].filter(Boolean).join(" ");
    // The provider query totals overlap; never sum them into a fictional union.
    const totalFound = Math.max(all.length, ...completedSearches.map(response => Number.isSafeInteger(response.total) && response.total! >= 0 ? response.total! : 0));
    return { mode: discovery ? "discovery" : "comparison", searchId: dependencies.searchId(), query, checkedAt, shippingDestination: dependencies.destination(), totalFound,
        searched: all.length, detailChecks, detailAttempts, searchesCompleted: completedSearches.length, searchesAttempted: queries.length,
        timings: { summariesMs, detailsMs: Math.round(performance.now() - detailsStarted), totalMs: Math.round(performance.now() - started) },
        excluded, verified: pricedVerified, candidates: pricedCandidates, best: discovery ? null : pricedVerified[0] ?? null, notice,
        ...(finalPartialReason && { partialReason: finalPartialReason }),
        ...(hasPriceRange && { priceRange: { minPrice: request.minPrice ?? null, maxPrice: request.maxPrice ?? null }, priceExcluded }) };
}

export function searchCards(input: unknown, signal?: AbortSignal): Promise<CardSearchResponse> {
    const request = parseCardSearch(input), searchId = randomUUID();
    return withShippingDestination(() => withProviderContext({ searchId }, () => runCardSearch(request, {
        search: (parameters, abort) => ebayGet(`/buy/browse/v1/item_summary/search?${parameters}`, { signal: abort }),
        details: (id, abort) => limitDetails(() => { abort?.throwIfAborted(); return getListingDetails(id, { maxAgeHours: 0, signal: abort }); }),
        destination: configuredShippingZip, now: () => new Date(), searchId: () => searchId, quoteShipping: quotedShipping,
    }, signal)));
}

/** Opening any row can load its full gallery without starting an AI analysis. */
export async function getSearchListingDetails(input: unknown, signal?: AbortSignal): Promise<SearchListing> {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new SearchInputError("Choose a listing from a current card search.");
    const body = input as Record<string, unknown>;
    if (Object.keys(body).some(key => !["listingId", "searchId", "criteria"].includes(key)) || typeof body.listingId !== "string" || !validId(body.listingId) ||
        typeof body.searchId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.searchId))
        throw new SearchInputError("Choose a listing from a current card search.");
    const criteria = parseCardSearch(body.criteria), listingId = body.listingId, searchId = body.searchId;
    signal?.throwIfAborted();
    return withShippingDestination(() => withProviderContext({ searchId, listingId }, () => limitDetails(async () => {
        signal?.throwIfAborted();
        const details = await getListingDetails(listingId, { maxAgeHours: 5 / 60, signal });
        signal?.throwIfAborted();
        if (details.id !== listingId) throw new SearchInputError("The returned listing did not match this offer.");
        const at = new Date(), inspected = inspectListingPreflight(details, criteria, at.getTime());
        const scoped = details.shippingDestination === configuredShippingZip() ? details : { ...details, shipping: null };
        const reasons = inspected.excluded ? ["This listing no longer matches the selected card or current offer requirements.", ...inspected.reasons] : inspected.reasons;
        return fromDetails(scoped, at.toISOString(), reasons, criteria);
    })));
}
