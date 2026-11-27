import { createHash } from "node:crypto";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import { compareCardNumbers, normalizeCardNumber } from "../../shared/card-number.ts";
import { setKey } from "../../shared/sets.ts";
import { canonicalCatalogName, sameCatalogName } from "../identity/catalog-name.ts";
import { readCache, writeCache } from "../lib/cache.ts";
import { ProviderError, readBoundedText } from "../lib/http.ts";
import { requireLiveProvider } from "../lib/saved-provider-evidence.ts";
import { assertSqlStorageReady, StorageUnavailableError } from "../storage/index.ts";

export interface CatalogQuery {
    name: string;
    year?: number;
    set?: string;
    number?: string;
    finish?: CardSearchRequest["finish"];
}
export interface CatalogCard {
    catalogId: string;
    name: string;
    number: string;
    set: string;
    year: number;
    finishes: Array<"holo" | "reverse-holo" | "non-holo">;
    image?: string;
    sourceUrl: string;
}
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
}

const BASE = "https://api.tcgdex.net/v2/en/";
const MAX_CARDS = 8;
const CARD_PAGE = 81;
const SET_PAGE = 41;
const CACHE_HOURS = 24 * 7;
const idPattern = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
type RecordValue = Record<string, any>;
const object = (value: unknown): value is RecordValue => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max = 160): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
const identity = (value: unknown): value is RecordValue => object(value) && text(value.id, 80) && idPattern.test(value.id) && text(value.name);

const defaults: CatalogDependencies = {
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

function page(path: string, values: Record<string, string>, limit: number): string {
    const url = new URL(path, BASE);
    for (const [key, value] of Object.entries(values)) url.searchParams.set(key, value);
    url.searchParams.set("pagination:itemsPerPage", String(limit));
    url.searchParams.set("pagination:page", "1");
    return url.href;
}
function list(value: unknown): RecordValue[] {
    if (!Array.isArray(value) || !value.every(identity)) throw new ProviderError("The card catalog returned invalid card data.");
    return value;
}
function yearOf(value: unknown): number | null {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const year = Number(value.slice(0, 4));
    return year >= 1996 && year <= 2100 ? year : null;
}
function finishesOf(variants: unknown): CatalogCard["finishes"] {
    if (!object(variants)) return [];
    const finishes: CatalogCard["finishes"] = [];
    if (variants.holo === true) finishes.push("holo");
    if (variants.reverse === true) finishes.push("reverse-holo");
    if (variants.normal === true) finishes.push("non-holo");
    return finishes;
}
function cardNumber(card: RecordValue, set: RecordValue): string {
    // official is the printed set size, unlike total (which includes secret rares).
    // Promo and reprint subsets do not reliably print that denominator. Keep their
    // catalog local ID rather than inventing a fraction from the collection size.
    const official = set.cardCount?.official;
    const subset = /promo|classic collection|trainer gallery|galarian gallery|jumbo/i.test(set.name);
    return /^\d+$/.test(card.localId) && !subset && Number.isInteger(official) && official > 0 && official < 1000
        ? `${Number(card.localId)}/${official}` : card.localId;
}
function cachedResult(value: unknown): value is CatalogResolution {
    if (!object(value) || !["matched", "ambiguous", "not-found"].includes(value.status) || typeof value.truncated !== "boolean" || !Array.isArray(value.candidates) || value.candidates.length > MAX_CARDS) return false;
    if (value.status === "matched" && (value.candidates.length !== 1 || value.truncated)) return false;
    if (value.status === "not-found" && value.candidates.length !== 0) return false;
    return value.candidates.every((card: unknown) => object(card) && text(card.catalogId, 80) && idPattern.test(card.catalogId) &&
        text(card.name) && text(card.number, 40) && text(card.set) && Number.isInteger(card.year) && card.year >= 1996 && card.year <= 2100 &&
        Array.isArray(card.finishes) && card.finishes.every((finish: unknown) => ["holo", "reverse-holo", "non-holo"].includes(String(finish))) &&
        card.sourceUrl === `${BASE}cards/${encodeURIComponent(card.catalogId)}` &&
        (card.image === undefined || typeof card.image === "string" && card.image.startsWith("https://assets.tcgdex.net/")));
}

/** Resolve identity from catalog evidence only. No AI memory or pricing is used.
 * Public API reference: https://tcgdex.dev/rest/filtering-sorting-pagination
 * At most 2 lists + 8 card details + 8 set details, all within one 20s deadline.
 */
export async function resolveCatalog(query: CatalogQuery, options: Partial<CatalogDependencies> & { signal?: AbortSignal } = {}): Promise<CatalogResolution> {
    const dependencies = { ...defaults, ...options };
    const empty = (status: CatalogResolution["status"], truncated = false): CatalogResolution => ({ status, candidates: [], truncated });
    if (!query.year && !query.set && !query.number) return empty("skipped");
    if (!text(query.name, 100) || !canonicalCatalogName(query.name) || /[:|*]/.test(query.name) ||
        query.set !== undefined && (!text(query.set, 100) || !setKey(query.set)) ||
        query.year !== undefined && (!Number.isInteger(query.year) || query.year < 1996 || query.year > 2100) ||
        query.number !== undefined && (!text(query.number, 30) || !/^[#a-z0-9/ -]+$/i.test(query.number) || normalizeCardNumber(query.number)?.number == null)) return empty("not-found");
    const key = "tcgdex:search-identity:v1:" + createHash("sha256").update(JSON.stringify({
        name: canonicalCatalogName(query.name), set: query.set ? setKey(query.set) : null, number: query.number?.toUpperCase() ?? null,
        year: query.year ?? null, finish: query.finish ?? "any",
    })).digest("hex");
    // Cache/storage errors deliberately escape. An unavailable owner database must
    // never be treated as a cache miss followed by replacement provider work.
    const saved = await dependencies.read(key, CACHE_HOURS);
    if (saved !== null) {
        if (!cachedResult(saved)) throw new StorageUnavailableError("Saved catalog evidence is invalid; no replacement catalog request was made.");
        return saved;
    }
    await dependencies.ready();
    const deadline = AbortSignal.timeout(20_000);
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    let result: CatalogResolution;
    try {
        signal.throwIfAborted();
        let truncated = false;
        let setIds: string[] | undefined;
        if (query.year || query.set) {
            const filters: Record<string, string> = {};
            if (query.year) filters.releaseDate = String(query.year);
            if (query.set) filters.name = setKey(query.set);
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
                filters.localId = local;
            }
            const briefs = list(await dependencies.fetch(page("cards", filters, CARD_PAGE), signal));
            truncated ||= briefs.length >= CARD_PAGE;
            const matching = briefs.slice(0, CARD_PAGE).filter(card => text(card.localId, 30) && sameCatalogName(card.name, query.name) &&
                (!query.number || compareCardNumbers(query.number, card.localId) === true));
            truncated ||= matching.length > MAX_CARDS;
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
                    if (!sameCatalogName(card.name, query.name) || setIds && !setIds.includes(card.set.id)) return null;
                    const set = await resolveSet(card.set.id);
                    const year = yearOf(set.releaseDate)!;
                    // TCG Pocket cards are digital and must not become eBay targets.
                    if (set.serie?.id === "tcgp" || /\/tcgp\//.test(String(card.image)) ||
                        query.year && query.year !== year || query.set && setKey(query.set) !== setKey(set.name)) return null;
                    const number = cardNumber(card, set);
                    const finishes = finishesOf(card.variants);
                    if (query.number && compareCardNumbers(query.number, number) !== true || query.finish && query.finish !== "any" && !finishes.includes(query.finish)) return null;
                    const image = typeof card.image === "string" && card.image.startsWith("https://assets.tcgdex.net/") ? `${card.image}/low.webp` : undefined;
                    return { catalogId: card.id, name: card.name, number, set: set.name, year, finishes,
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
