import { createHash } from "node:crypto";
import type { CardSearchRequest } from "../../../shared/card-search.ts";
import type { CatalogChoice } from "../../../shared/search-plan.ts";
import { compareCardNumbers, normalizeCardNumber } from "../../../shared/card-number.ts";
import { fullSetName, setKey } from "../../../shared/sets.ts";
import { isTwoEditionSet } from "../../../shared/catalog-photo.ts";
import { alwaysFoil, canonicalCatalogName, sameCatalogName } from "../../identity/catalog-name.ts";
import { readCache, writeCache } from "../../lib/cache.ts";
import { ProviderError, readBoundedText } from "../../lib/http.ts";
import { requireLiveProvider } from "../../lib/saved-provider-evidence.ts";
import { assertSqlStorageReady, StorageUnavailableError } from "../../storage/index.ts";
import { namesCatalogCard, resolvePkmnPricesCatalog, pkmnCatalogImage, catalogEdition } from "./pkmnprices-catalog.ts";
import { PriceResearchBudgetError } from "../../pricing/research-budget.ts";
import { createSharedWork } from "../../lib/shared-work.ts";
import { withBackupScan } from "./backup-scans.ts";

export interface CatalogQuery {
    name: string;
    year?: number;
    set?: string;
    number?: string;
    finish?: CardSearchRequest["finish"];
    edition?: CardSearchRequest["edition"];
    /** See namesCatalogCard. */
    formOptional?: boolean;
}
export type CatalogCard = CatalogChoice;
export interface CatalogResolution {
    status: "skipped" | "matched" | "ambiguous" | "not-found" | "unavailable";
    candidates: CatalogCard[];
    truncated: boolean;
}
export interface CatalogDependencies {
    ready: () => Promise<void>;
    read: (key: string, maxAgeHours: number) => Promise<unknown>;
    write: (key: string, value: CatalogResolution) => Promise<void>;
    fetch: (url: string, signal: AbortSignal) => Promise<unknown>;
    /** Null keeps an explicitly injected/offline catalog on its chosen provider. */
    preferred?: ((query: CatalogQuery, signal: AbortSignal) => Promise<CatalogResolution | null>) | null;
}

export const BASE = "https://api.tcgdex.net/v2/en/";
const MAX_CARDS = 8;
const CARD_PAGE = 81;
const SET_PAGE = 41;
const CACHE_HOURS = 24 * 7;
const idPattern = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
type RecordValue = Record<string, any>;
const object = (value: unknown): value is RecordValue => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max = 160): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
const identity = (value: unknown): value is RecordValue => object(value) && text(value.id, 80) && idPattern.test(value.id) && text(value.name);

export const catalogDefaults: CatalogDependencies = {
    ready: assertSqlStorageReady,
    read: readCache,
    write: writeCache,
    fetch: async (url, parentSignal) => {
        requireLiveProvider("TCGDEX");
        const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(8_000)]);
        const response = await fetch(url, { signal, headers: { Accept: "application/json" }, redirect: "error" });
        if (!response.ok) throw new ProviderError("The card catalog is temporarily unavailable.");
        return JSON.parse(await readBoundedText(response, 1_000_000));
    },
};

export function page(path: string, values: Record<string, string>, limit: number): string {
    const url = new URL(path, BASE);
    for (const [key, value] of Object.entries(values)) url.searchParams.set(key, value);
    url.searchParams.set("pagination:itemsPerPage", String(limit));
    url.searchParams.set("pagination:page", "1");
    return url.href;
}
export function list(value: unknown): RecordValue[] {
    if (!Array.isArray(value) || !value.every(identity)) throw new ProviderError("The card catalog returned invalid card data.");
    return value;
}
function yearOf(value: unknown): number | null {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const year = Number(value.slice(0, 4));
    return year >= 1996 && year <= 2100 ? year : null;
}
// The catalog lists the foil-only cards of its XY and Sun & Moon sets as plain.
const foilListedPlain = ({ name, variants }: RecordValue) => alwaysFoil(String(name)) && object(variants) && variants.normal === true && !variants.holo && !variants.reverse;
function finishesOf(card: RecordValue): CatalogCard["finishes"] {
    const { variants } = card;
    if (!object(variants)) return [];
    if (foilListedPlain(card)) return ["holo"];
    const finishes: CatalogCard["finishes"] = [];
    if (variants.holo === true) finishes.push("holo");
    if (variants.reverse === true) finishes.push("reverse-holo");
    if (variants.normal === true) finishes.push("non-holo");
    return finishes;
}

function exclusiveFinishOf(card: RecordValue, finishes: CatalogCard["finishes"]) {
    if (finishes.length !== 1 || !["normal", "holo", "reverse"].every(key => typeof card.variants?.[key] === "boolean") ||
        card.variants.wPromo !== false) return undefined;
    const type = foilListedPlain(card) ? "normal" : { "non-holo": "normal", "holo": "holo", "reverse-holo": "reverse" }[finishes[0]!];
    if (card.variants_detailed !== undefined && (!Array.isArray(card.variants_detailed) ||
        card.variants_detailed.some((variant: unknown) => !object(variant) || variant.type !== type))) return undefined;
    return finishes[0];
}
export function cardNumber(card: RecordValue, set: RecordValue): string {
    // official is the printed set size, unlike total (which includes secret rares).
    // Promo and reprint subsets do not reliably print that denominator. Keep their
    // catalog local ID rather than inventing a fraction from the collection size.
    const official = set.cardCount?.official;
    const subset = /promo|classic collection|trainer gallery|galarian gallery|jumbo/i.test(set.name);
    return /^\d+$/.test(card.localId) && !subset && Number.isInteger(official) && official > 0 && official < 1000
        ? `${Number(card.localId)}/${official}` : card.localId;
}
export function catalogImage(value: unknown, complete: boolean): string | undefined {
    if (typeof value !== "string" || value.length > 500) return undefined;
    try {
        const url = new URL(value);
        // TCGdex's documented image base has no extension. Keep reference
        // images on its asset host and reject query strings/credentials.
        if (url.protocol !== "https:" || url.hostname !== "assets.tcgdex.net" || url.port || url.username || url.password || url.search || url.hash ||
            !/^\/en\/[a-z0-9._-]+\/[a-z0-9._-]+\/[a-z0-9._-]+(?:\/(?:low|high)\.webp)?$/i.test(url.pathname)) return undefined;
        const hasSize = /\/(?:low|high)\.webp$/.test(url.pathname);
        if (complete !== hasSize) return undefined;
        return complete ? url.href : `${url.href}/low.webp`;
    } catch { return undefined; }
}
function cachedResult(value: unknown): value is CatalogResolution {
    if (!object(value) || !["matched", "ambiguous", "not-found"].includes(value.status) || typeof value.truncated !== "boolean" || !Array.isArray(value.candidates) || value.candidates.length > MAX_CARDS) return false;
    if (value.status === "matched" && (value.candidates.length !== 1 || value.truncated)) return false;
    if (value.status === "not-found" && value.candidates.length !== 0) return false;
    return value.candidates.every((card: unknown) => object(card) && text(card.catalogId, 80) && idPattern.test(card.catalogId) &&
        text(card.name) && text(card.number, 40) && text(card.set) && Number.isInteger(card.year) && card.year >= 1996 && card.year <= 2100 &&
        Array.isArray(card.finishes) && card.finishes.every((finish: unknown) => ["holo", "reverse-holo", "non-holo"].includes(String(finish))) &&
        (card.exclusiveFinish === undefined || card.finishes.length === 1 && card.exclusiveFinish === card.finishes[0]) &&
        card.sourceUrl === `${BASE}cards/${encodeURIComponent(card.catalogId)}` &&
        (card.image === undefined || catalogImage(card.image, true) === card.image) && validEdition(card));
}
function validEdition(card: RecordValue) {
    return card.edition === undefined || ["unlimited", "first-edition", "shadowless"].includes(card.edition) &&
        (!catalogEdition(card.set) || catalogEdition(card.set) === card.edition);
}

function validQuery(query: CatalogQuery) {
    return text(query.name, 100) && Boolean(canonicalCatalogName(query.name)) && !/[:|*]/.test(query.name) &&
        (query.set === undefined || text(query.set, 100) && Boolean(setKey(query.set))) &&
        (query.year === undefined || Number.isInteger(query.year) && query.year >= 1996 && query.year <= 2100) &&
        (query.number === undefined || text(query.number, 30) && /^[#a-z0-9/ -]+$/i.test(query.number) && normalizeCardNumber(query.number)?.number != null);
}
function matchesRequestedNumber(requested: string | undefined, actual: string) {
    if (!requested) return true;
    const wanted = normalizeCardNumber(requested), found = normalizeCardNumber(actual);
    // A list's local ID can identify a candidate to inspect, but the final card
    // must establish every part of a fraction the user supplied.
    return compareCardNumbers(requested, actual) === true && (wanted?.total == null || found?.total != null);
}
function cachedNumbersMatchQuery(result: CatalogResolution, query: CatalogQuery) {
    return result.candidates.every(card => matchesRequestedNumber(query.number, card.number));
}
function cacheKey(query: CatalogQuery) {
    return "tcgdex:search-identity:v2:" + createHash("sha256").update(JSON.stringify({
        name: canonicalCatalogName(query.name), set: query.set ? setKey(query.set) : null, number: query.number?.toUpperCase() ?? null,
        year: query.year ?? null, finish: query.finish ?? "any", ...(query.formOptional && { formOptional: true }),
    })).digest("hex");
}
function primaryCacheResult(value: unknown): value is CatalogResolution {
    if (!object(value) || !["matched", "ambiguous", "not-found"].includes(value.status) || typeof value.truncated !== "boolean" ||
        !Array.isArray(value.candidates) || value.candidates.length > MAX_CARDS ||
        value.status === "matched" && (value.candidates.length !== 1 || value.truncated) || value.status === "not-found" && value.candidates.length) return false;
    return value.candidates.every((candidate: unknown) => {
        if (!object(candidate)) return false;
        if (candidate.provider !== "PKMNPrices") return cachedResult({ status: "matched", candidates: [candidate], truncated: false });
        const numericId = String(candidate.catalogId).match(/^pkmnprices-([1-9]\d*)$/)?.[1];
        return Boolean(numericId) && text(candidate.name) && text(candidate.number, 40) && text(candidate.set) &&
            (candidate.year === null || Number.isInteger(candidate.year) && candidate.year >= 1996 && candidate.year <= 2100 && typeof candidate.metadataSourceUrl === "string") &&
            Array.isArray(candidate.finishes) && candidate.finishes.every((finish: unknown) => ["holo", "reverse-holo", "non-holo"].includes(String(finish))) &&
            candidate.sourceUrl === `https://api.pkmnprices.com/v1/cards/${numericId}` &&
            (candidate.metadataSourceUrl === undefined || typeof candidate.metadataSourceUrl === "string" && /^https:\/\/api\.tcgdex\.net\/v2\/en\/cards\/[a-z0-9._-]+$/i.test(candidate.metadataSourceUrl)) &&
            (candidate.image === undefined || pkmnCatalogImage(candidate.image) === candidate.image) &&
            (candidate.fallbackImage === undefined || catalogImage(candidate.fallbackImage, true) === candidate.fallbackImage) && validEdition(candidate);
    });
}
function sameCatalogIdentity(first: CatalogChoice, second: CatalogChoice) {
    const a = normalizeCardNumber(first.number), b = normalizeCardNumber(second.number);
    return sameCatalogName(first.name, second.name) && setKey(first.set) === setKey(second.set) && compareCardNumbers(first.number, second.number) === true &&
        a?.total === b?.total && a?.totalPrefix === b?.totalPrefix &&
        (first.edition ?? catalogEdition(first.set)) === (second.edition ?? catalogEdition(second.set));
}

// A broad name can have hundreds of modern printings. Apply the English
// edition constraint before the catalog page limit, then verify each set locally.
const editionSets = ["base1", "base2", "base3", "base5", "gym1", "gym2", "neo1", "neo2", "neo3", "neo4"];
function editionScope(query: CatalogQuery) {
    if (query.set || query.year || query.number || !query.edition || query.edition === "any") return undefined;
    return query.edition === "shadowless" ? ["base1"] : editionSets;
}

/** Share identity pages between editions with the same set scope. */
export async function resolveCatalog(query: CatalogQuery, options: Partial<CatalogDependencies> & { signal?: AbortSignal } = {}): Promise<CatalogResolution> {
    const scope = editionScope(query);
    const result = await resolveCatalogProviders({ ...query, edition: undefined }, options, scope);
    const candidates = result.candidates.map(card => {
        const edition = card.edition ?? catalogEdition(card.set);
        return withBackupScan({ ...card, ...(edition && { edition }) });
    }).filter(card => !query.edition || query.edition === "any" || !card.edition || card.edition === query.edition)
        // One card per catalog ID, even when two TCGdex records point at the same printing.
        .filter((card, index, all) => all.findIndex(other => other.catalogId === card.catalogId) === index);
    // One card left for a named set and number is that card, however many other printings a catalog page left out.
    if (candidates.length === 1 && query.set && query.number) return { status: "matched", candidates, truncated: false };
    const status = candidates.length !== result.candidates.length ? candidates.length === 1 && !result.truncated ? "matched"
        : candidates.length || result.truncated ? "ambiguous" : "not-found" : result.status;
    return { ...result, status, candidates };
}

const FINISH_LOOKUP_WAIT = 8_000, FINISH_LOOKUP_PAUSE = 5 * 60_000;
/** Resolve the whole variant list without a requested finish, price feed or AI call.
 * This only adds evidence to a photo review, so no copy waits longer than `wait`,
 * and a catalog that is down gets no new requests for a while. Saved answers
 * still count during that pause, or one card's outage would reject another's copies. */
export function createFinishLookup({ resolve = resolveCatalog, now = Date.now, wait = FINISH_LOOKUP_WAIT, read = readCache, write = writeCache }: {
    resolve?: typeof resolveCatalog; now?: () => number; wait?: number; read?: CatalogDependencies["read"]; write?: CatalogDependencies["write"];
} = {}) {
    const share = createSharedWork();
    let pausedUntil = 0;
    return async (name: string, number: string, signal?: AbortSignal, set?: string): Promise<CatalogCard | undefined> => {
        signal?.throwIfAborted();
        const query = { name, number, ...(set && { set }) };
        return share(cacheKey(query), async active => {
            const paused = now() < pausedUntil, late = AbortSignal.timeout(wait);
            // Older search records store true finish flags only. They cannot
            // distinguish an absent flag from an explicit false. Read a complete
            // variant record once without expiring the search or pricing caches.
            const answer = resolve(query, { preferred: null, signal: AbortSignal.any([active, late]),
                read: (key, hours) => read(key + ":variants:v3", hours),
                write: (key, value) => write(key + ":variants:v3", value),
                ...(paused && { fetch: async () => { throw new ProviderError("The card catalog is paused after an outage."); } }),
            }).then(result => {
                if (result.status === "unavailable" && !paused && !active.aborted) pausedUntil = now() + FINISH_LOOKUP_PAUSE;
                return result.status === "matched" && !result.truncated && result.candidates.length === 1 ? result.candidates[0] : undefined;
            });
            // A slow saved-answer read ignores the signal, so the wait is bounded here too.
            return Promise.race([answer, new Promise<undefined>(done => late.addEventListener("abort", () => done(undefined), { once: true }))]);
        }, signal);
    };
}
export const lookupFinishPrinting = createFinishLookup();

/** Every card of this name in one set, or null when the catalog can't say that these are all of them. */
export async function lookupNamesakes(name: string, set: string, signal?: AbortSignal, resolve = resolveCatalog): Promise<CatalogCard[] | null> {
    const late = AbortSignal.timeout(FINISH_LOOKUP_WAIT), { status, truncated, candidates } = await resolve({ name, set }, { preferred: null, signal: signal ? AbortSignal.any([signal, late]) : late,
        read: (key, hours) => readCache(key + ":variants:v3", hours), write: (key, value) => writeCache(key + ":variants:v3", value) });
    return truncated || !["matched", "ambiguous"].includes(status) || candidates.some(card => setKey(card.set) !== setKey(set)) ? null : candidates;
}

/** PKMNPrices supplies catalog identity and artwork. Consult TCGdex only
 * for a missing match, incomplete evidence or a requested release year. */
async function resolveCatalogProviders(query: CatalogQuery, options: Partial<CatalogDependencies> & { signal?: AbortSignal }, scope?: string[]): Promise<CatalogResolution> {
    const preferred = options.preferred === undefined ? process.env.PKMNPRICES_API_KEY?.trim() ? resolvePkmnPricesCatalog : null : options.preferred;
    if (!preferred || !validQuery(query)) return resolveTcgDexCatalog(query, options, scope);
    const dependencies = { ...catalogDefaults, ...options };
    // v5 stores primary artwork first. Reuse previously checked metadata.
    const key = cacheKey(query).replace("tcgdex:search-identity:v2:", "catalog:search-identity:v5:") +
        (scope ? ":sets:" + scope.join(",") : "");
    const stored = await dependencies.read(key, 24);
    if (stored !== null) {
        if (!primaryCacheResult(stored) || !cachedNumbersMatchQuery(stored, query)) throw new StorageUnavailableError("Saved catalog evidence is invalid; no replacement catalog request was made.");
        return stored;
    }
    await dependencies.ready();
    const signal = AbortSignal.any([AbortSignal.timeout(20_000), ...(options.signal ? [options.signal] : [])]);
    let primary: CatalogResolution | null = null, primaryFailed = false;
    try {
        signal.throwIfAborted();
        primary = await preferred(query, signal);
        signal.throwIfAborted();
        if (primary && (!primaryCacheResult(primary) || !cachedNumbersMatchQuery(primary, query))) throw new ProviderError("The preferred catalog returned invalid card evidence.");
    } catch (error) {
        if (error instanceof StorageUnavailableError || error instanceof PriceResearchBudgetError) throw error;
        if (signal.aborted) return { status: "unavailable", candidates: [], truncated: false };
        primary = null; primaryFailed = true;
    }
    if (primary && scope) {
        const candidates = primary.candidates.filter(card => isTwoEditionSet(card.set) &&
            (scope.length > 1 || /^base(?: set)?$/.test(setKey(card.set))));
        primary = { ...primary, candidates, status: !candidates.length ? "not-found"
            : candidates.length === 1 && !primary.truncated ? "matched" : "ambiguous" };
    }
    const complete = primary?.candidates.length && !primary.truncated && primary.candidates.every(card =>
        card.image && card.finishes.length && (!query.year || card.year === query.year));
    if (primary && complete) {
        await dependencies.write(key, primary);
        return primary;
    }
    const fallback = await resolveTcgDexCatalog(query, { ...options, signal, preferred: null }, scope)
        .catch(error => { if (error instanceof StorageUnavailableError) throw error; return { status: "unavailable", candidates: [], truncated: false } as CatalogResolution; });
    let resolved = fallback;
    if (primary?.candidates.length && fallback.candidates.length) {
        // Only borrow missing fields and backup artwork from the exact printing.
        const enrich = (card: CatalogChoice, reference: CatalogChoice): CatalogChoice => ({ ...card, year: reference.year,
            finishes: card.finishes.length ? card.finishes : reference.finishes, metadataSourceUrl: reference.sourceUrl,
            ...(reference.image && reference.image !== card.image && { fallbackImage: reference.image }) });
        // A year search is matched by TCGdex, the only catalog with release years. Otherwise
        // PKMNPrices is the catalog of record: every card it found stays, enriched where TCGdex agrees.
        const scopedFallback = scope && primary.truncated && !fallback.truncated;
        const combined = query.year || scopedFallback ? fallback.candidates.flatMap(reference => {
            const matching = primary!.candidates.filter(card => sameCatalogIdentity(card, reference));
            return matching.length ? matching.map(card => enrich(card, reference)) : [reference];
        }) : primary.candidates.map(card => {
            const reference = fallback.candidates.find(candidate => sameCatalogIdentity(card, candidate));
            return reference ? enrich(card, reference) : card;
        });
        const candidates = combined.slice(0, MAX_CARDS);
        const truncated = (!scopedFallback && primary.truncated) || Boolean(query.year && fallback.truncated) || combined.length > MAX_CARDS;
        resolved = { status: candidates.length === 1 && !truncated ? "matched" : "ambiguous", candidates, truncated };
    } else if (primary?.candidates.length && !query.year) {
        // TCGdex had nothing to add, so PKMNPrices' answer stands as it is.
        resolved = primary;
    }
    // An answer built while PKMNPrices was failing is used now but not saved, so the next search asks again.
    if (!primaryFailed && ["matched", "ambiguous", "not-found"].includes(resolved.status)) await dependencies.write(key, resolved);
    return resolved;
}

/** Resolve backup artwork only after a primary image proves unusable, from whichever catalog didn't supply that image. */
export async function backupCatalogPhoto(card: CatalogChoice, signal?: AbortSignal, options: Partial<CatalogDependencies> = {}) {
    if (card.provider !== "PKMNPrices") {
        const preferred = options.preferred === undefined ? process.env.PKMNPRICES_API_KEY?.trim() ? resolvePkmnPricesCatalog : null : options.preferred;
        // A picture is optional: a refused or failed lookup leaves the card tile, never a failed search.
        const answer = await preferred?.({ name: card.name, set: card.set, number: card.number }, signal ?? AbortSignal.timeout(6_000)).catch(() => null);
        return answer?.candidates.find(candidate => sameCatalogIdentity(card, candidate))?.image;
    }
    const answer = await resolveTcgDexCatalog({ name: card.name, set: card.set, number: card.number,
        year: card.year ?? undefined }, { ...options, signal });
    const found = answer.candidates.find(candidate => sameCatalogIdentity(card, candidate));
    return found && withBackupScan(found).image;
}

/** Resolve identity from catalog evidence only. No AI memory or pricing is used.
 * Public API reference: https://tcgdex.dev/rest/filtering-sorting-pagination
 * At most 2 lists + 8 card details + 8 set details, all within one 20s deadline.
 */
async function resolveTcgDexCatalog(asked: CatalogQuery, options: Partial<CatalogDependencies> & { signal?: AbortSignal } = {}, scope?: string[]): Promise<CatalogResolution> {
    // TCGdex files this set as plain "151" and found no card under its full name.
    const query = asked.set && /^(?:sv )?scarlet violet 151$/.test(setKey(asked.set)) ? { ...asked, set: "151" } : asked;
    const dependencies = { ...catalogDefaults, ...options };
    const empty = (status: CatalogResolution["status"], truncated = false): CatalogResolution => ({ status, candidates: [], truncated });
    // A name alone is looked up once (TCGdex is free). Exactly one printing
    // becomes the selected card; broad names stay unresolved and are settled
    // from the photographed listings instead of a forced catalog choice.
    const nameOnly = !query.year && !query.set && !query.number;
    if (!validQuery(query)) return empty("not-found");
    // TCGdex searches the literal English label. A normalized "sun moon"
    // misses "Sun & Moon"; do not reuse a cached miss from that spelling.
    const setLabel = query.set && (fullSetName(query.set)?.replace(/^EX /, "") ?? (query.set.includes("&") ? query.set : undefined))?.toLowerCase();
    const literalSet = setLabel?.includes("&") ? setLabel : undefined;
    const key = cacheKey(query) + (scope ? ":sets:" + scope.join(",") : "") +
        (literalSet ? ":set-label:" + literalSet : "");
    // Cache/storage errors deliberately escape. An unavailable owner database must
    // never be treated as a cache miss followed by replacement provider work.
    const saved = await dependencies.read(key, CACHE_HOURS);
    if (saved !== null) {
        if (!cachedResult(saved) || !cachedNumbersMatchQuery(saved, query)) throw new StorageUnavailableError("Saved catalog evidence is invalid; no replacement catalog request was made.");
        return saved;
    }
    await dependencies.ready();
    const deadline = AbortSignal.timeout(20_000);
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    let result: CatalogResolution;
    try {
        signal.throwIfAborted();
        let truncated = false;
        let setIds = scope;
        if (query.year || query.set) {
            const filters: Record<string, string> = {};
            if (query.year) filters.releaseDate = String(query.year);
            if (query.set) filters.name = setLabel ?? setKey(query.set);
            const sets = list(await dependencies.fetch(page("sets", filters, SET_PAGE), signal));
            truncated = sets.length >= SET_PAGE;
            setIds = sets.slice(0, SET_PAGE).filter(set => !query.set || setKey(query.set) === setKey(set.name)).map(set => set.id);
        }
        const candidates: CatalogCard[] = [];
        if (setIds?.length !== 0) {
            // A literal distinctive token tolerates catalog punctuation (Mr. Mime,
            // Charizard-GX) and gender symbols. Full names are checked locally,
            // preserving owners/forms rather than treating token matches as identity.
            const nameToken = query.name.match(/[\p{L}\p{N}'’]+/gu)?.sort((a, b) => b.length - a.length)[0] ?? query.name;
            const filters: Record<string, string> = { name: nameToken };
            if (setIds) filters["set.id"] = `eq:${setIds.join("|")}`;
            if (query.number) {
                const local = query.number.replace(/^#/, "").split("/")[0]!.replace(/\s/g, "").replace(/^0+(?=\d)/, "");
                filters.localId = /^H\d$/i.test(local) ? `H0${local[1]}` : local;
            }
            const briefs = list(await dependencies.fetch(page("cards", filters, CARD_PAGE), signal));
            truncated ||= briefs.length >= CARD_PAGE;
            const matching = briefs.slice(0, CARD_PAGE).filter(card => text(card.localId, 30) && namesCatalogCard(card.name, query) &&
                (!scope || scope.some(id => card.id.startsWith(id + "-"))) &&
                (!query.number || compareCardNumbers(query.number, card.localId) === true));
            truncated ||= matching.length > MAX_CARDS;
            if (nameOnly && !scope && (matching.length !== 1 || truncated)) return empty("skipped");
            const setDetails = new Map<string, Promise<RecordValue>>();
            const resolveSet = (id: string) => {
                if (!setDetails.has(id)) setDetails.set(id, dependencies.fetch(`${BASE}sets/${encodeURIComponent(id)}`, signal).then(value => {
                    if (!identity(value) || value.id !== id || yearOf(value.releaseDate) === null) throw new ProviderError("The card catalog returned invalid set data.");
                    return value;
                }));
                return setDetails.get(id)!;
            };
            // Two in flight at most; repeated cards in a set share its detail request.
            for (let index = 0; index < Math.min(matching.length, MAX_CARDS); index += 2) {
                const group = await Promise.all(matching.slice(index, Math.min(index + 2, MAX_CARDS)).map(async brief => {
                    const card = await dependencies.fetch(`${BASE}cards/${encodeURIComponent(brief.id)}`, signal);
                    if (!identity(card) || card.id !== brief.id || !text(card.localId, 30) || !identity(card.set)) throw new ProviderError("The card catalog returned invalid card details.");
                    if (!namesCatalogCard(card.name, query) || setIds && !setIds.includes(card.set.id)) return null;
                    const set = await resolveSet(card.set.id);
                    if (scope && (!isTwoEditionSet(set.name) || query.edition === "shadowless" && !/^base(?: set)?$/.test(setKey(set.name)))) return null;
                    const year = yearOf(set.releaseDate)!;
                    // TCG Pocket cards are digital and must not become eBay targets.
                    if (set.serie?.id === "tcgp" || /\/tcgp\//.test(String(card.image)) ||
                        query.year && query.year !== year || query.set && setKey(query.set) !== setKey(set.name)) return null;
                    // The e-Card holos H1 to H32 print their own total. The catalog writes H9 as H09 and leaves the total out.
                    const holo = /^ecard[23]-H0?(\d{1,2})$/.exec(card.id);
                    const number = holo ? `H${holo[1]}/H32` : cardNumber(card, set);
                    const finishes = finishesOf(card);
                    if (!matchesRequestedNumber(query.number, number) || query.finish && query.finish !== "any" && !finishes.includes(query.finish)) return null;
                    const image = catalogImage(card.image, false), exclusiveFinish = exclusiveFinishOf(card, finishes);
                    return { catalogId: card.id, name: card.name, number, set: set.name, year, finishes,
                        ...(exclusiveFinish && { exclusiveFinish }), ...(Number.isInteger(card.hp) && card.hp > 0 && { hp: card.hp }),
                        ...(image && { image }), sourceUrl: `${BASE}cards/${encodeURIComponent(card.id)}` } satisfies CatalogCard;
                }));
                for (const candidate of group) if (candidate && !candidates.some(card => card.catalogId === candidate.catalogId)) candidates.push(candidate);
            }
        }
        result = { status: candidates.length === 1 && !truncated ? "matched" : candidates.length || truncated ? "ambiguous" : "not-found", candidates, truncated };
    } catch (error) {
        if (error instanceof StorageUnavailableError) throw error;
        return empty("unavailable");
    }
    await dependencies.write(key, result);
    return result;
}
