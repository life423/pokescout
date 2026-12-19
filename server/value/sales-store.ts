import { pkmnPricesGet } from "../pricing/pkmnprices.ts";
import { readCache, writeCache } from "../lib/cache.ts";
import { createSharedWork } from "../lib/shared-work.ts";
import type { SoldSale, ValueTarget } from "../../shared/market-value.ts";
import { parseSale, sameVariant, SOLD_PAGE_HOURS } from "./market-data.ts";

// Every eBay sale PKMNPrices has for one card, kept locally so a busy card is paid for once.
// The first read goes back by date until it holds FILL_ROWS sales or reaches far enough back
// (a quiet card reads its whole 180 days). After that, a lookup asks only for sales PKMNPrices
// collected since the newest one held (`since`, one credit per new sale), and once a week the
// card is read again from scratch so sales PKMNPrices corrected or moved are picked up.
// Credits: about one per sale held; Base Set Charizard is about 400 once, then a few a day.

type Get = (path: string, maxAgeHours?: number) => Promise<unknown>;
type Json = Record<string, any>;
const object = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const DAY = 86_400_000;

export const FILL_ROWS = 400;
/** A first read stops once it reaches this far back, if it already holds MIN_ROWS sales. */
export const FILL_DAYS = 90;
export const MIN_ROWS = 60;
/** Pages of new sales read at most on a refresh. */
export const REFRESH_PAGES = 10;
export const REFRESH_HOURS = SOLD_PAGE_HOURS;
export const REFILL_DAYS = 7;
/** Sales older than this are let go. */
export const KEEP_DAYS = 365;

interface Saved {
    version: 1;
    /** PKMNPrices' ingested_at of the newest sale held: the next refresh asks for sales after it. */
    checkpoint: string | null;
    filledAt: string;
    refreshedAt: string;
    /** True when the first read reached the end of PKMNPrices' 180 days. */
    complete: boolean;
    sales: SoldSale[];
}
export interface StoredSales { sales: SoldSale[]; complete: boolean }
interface Store { read(key: string): Promise<Saved | null>; write(key: string, value: Saved): Promise<void> }
const cacheStore: Store = { read: key => readCache<Saved>(key, Infinity), write: (key, value) => writeCache(key, value) };
const shared = createSharedWork();

/** Which sales one lookup reads: a raw card's (every printing when `variant` is null, so unlabeled sales come too) or one exact grade's. */
export interface SalesQuery { cardId: number; variant: string | null; target: ValueTarget }

function baseQuery(query: SalesQuery) {
    const params = new URLSearchParams({ graded: String(query.target.kind === "graded"), period: "180d", sort: "date_desc", limit: "20", ...query.variant && { variant: query.variant } });
    if (query.target.kind === "graded") { params.set("grader", query.target.grader); params.set("grade", query.target.grade); }
    return params;
}
export function storeKey(query: SalesQuery) {
    const scope = query.target.kind === "graded" ? `${query.target.grader}-${Number(query.target.grade)}` : "raw";
    return `value-sales:v1:${query.cardId}:${scope}:${query.variant?.toLowerCase() ?? "all"}`;
}

/** Pages of sales, newest first, following the cursor until `enough` says stop or the pages run out. */
async function readPages(get: Get, path: (cursor: string | null) => string, enough: (rows: Json[]) => boolean, maxPages: number) {
    const rows: Json[] = [], seen = new Set<string>();
    let cursor: string | null = null, end = false;
    for (let page = 0; page < maxPages; page++) {
        const body = await get(path(cursor), SOLD_PAGE_HOURS);
        if (!object(body) || !Array.isArray(body.data)) break;
        rows.push(...body.data.filter(object));
        const next: unknown = body.pagination?.next_cursor;
        if (!body.pagination?.has_more || typeof next !== "string" || !next || seen.has(next)) { end = true; break; }
        if (enough(rows)) break;
        seen.add(next); cursor = next;
    }
    return { rows, end };
}
const newest = (rows: Json[]) => rows.map(row => row.ingested_at).filter((value): value is string => typeof value === "string" && Number.isFinite(Date.parse(value))).sort().at(-1) ?? null;
const parsed = (rows: Json[], variant: string | null) => rows.flatMap(row => {
    const sale = parseSale(row);
    // A filtered read keeps only its own printing; an unfiltered one keeps every row for the printing layer.
    return sale && (!variant || (sale.variant && sameVariant(sale.variant, variant))) ? [sale] : [];
});

export function createSalesStore({ get = pkmnPricesGet as Get, store = cacheStore, now = () => Date.now() } = {}) {
    async function fill(query: SalesQuery): Promise<Saved> {
        const params = baseQuery(query), today = now();
        const { rows, end } = await readPages(get, cursor => {
            const page = new URLSearchParams(params);
            if (cursor) page.set("cursor", cursor);
            return `/cards/${query.cardId}/listings/ebay?${page}`;
        }, rows => {
            if (rows.length >= FILL_ROWS) return true;
            const oldest = rows.map(row => typeof row.sold_at === "string" ? Date.parse(row.sold_at.slice(0, 10)) : NaN).filter(Number.isFinite).sort((a, b) => a - b)[0];
            return rows.length >= MIN_ROWS && oldest !== undefined && today - oldest >= FILL_DAYS * DAY;
        }, Math.ceil(FILL_ROWS / 20));
        const stamp = new Date(today).toISOString();
        return { version: 1, checkpoint: newest(rows), filledAt: stamp, refreshedAt: stamp, complete: end, sales: parsed(rows, query.variant) };
    }
    async function refresh(query: SalesQuery, saved: Saved): Promise<Saved> {
        const params = baseQuery(query);
        params.set("since", saved.checkpoint!);
        const { rows } = await readPages(get, cursor => {
            const page = new URLSearchParams(params);
            if (cursor) page.set("cursor", cursor);
            return `/cards/${query.cardId}/listings/ebay?${page}`;
        }, () => false, REFRESH_PAGES);
        const merged = new Map(saved.sales.map(sale => [sale.id, sale]));
        for (const sale of parsed(rows, query.variant)) merged.set(sale.id, sale);
        const cutoff = new Date(now() - KEEP_DAYS * DAY).toISOString().slice(0, 10);
        const sales = [...merged.values()].filter(sale => sale.soldOn >= cutoff).sort((a, b) => b.soldOn.localeCompare(a.soldOn) || b.id - a.id);
        return { ...saved, checkpoint: newest(rows) ?? saved.checkpoint, refreshedAt: new Date(now()).toISOString(), sales };
    }
    /** The card's sales, newest first: from the store when fresh, topped up with new ones, or read from scratch. */
    async function load(query: SalesQuery): Promise<StoredSales> {
        const key = storeKey(query);
        return shared(key, async () => {
            const saved = await store.read(key);
            const age = (stamp: string) => now() - Date.parse(stamp);
            let next: Saved;
            if (saved?.version === 1 && age(saved.filledAt) < REFILL_DAYS * DAY && age(saved.refreshedAt) < REFRESH_HOURS * 3_600_000) next = saved;
            else if (saved?.version === 1 && saved.checkpoint && age(saved.filledAt) < REFILL_DAYS * DAY) next = await refresh(query, saved);
            else next = await fill(query);
            if (next !== saved) await store.write(key, next);
            return { sales: next.sales, complete: next.complete };
        });
    }
    return { load };
}

export const salesStore = createSalesStore();
