import { pkmnPricesGet } from "../pricing/pkmnprices.ts";
import { readCache, writeCache } from "../lib/cache.ts";
import { createSharedWork } from "../lib/shared-work.ts";
import { createKeyedLock } from "../lib/keyed-lock.ts";
import { withFileLease } from "../lib/file-lease.ts";
import { DATA_DIR } from "../lib/paths.ts";
import { createHash } from "node:crypto";
import path from "node:path";
import type { SoldSale, ValueTarget } from "../../shared/market-value.ts";
import { parseSale, sameVariant, SOLD_PAGE_HOURS } from "./market-data.ts";
import { keepSales } from "./sales-db.ts";

// The eBay sales one lookup needs, kept so a card is paid for once. PKMNPrices bills one credit per sale returned,
// so the first read takes only what the value needs: newest first, 20 a page, until the estimate's shortest window
// is full (estimate.ts wants 40 usable sales; about 60 rows hold that) or MAX_ROWS is reached, or the card's 180 days
// run out (a quiet card). Later lookups ask only for sales PKMNPrices collected since the newest one held (`since`):
// a sale is never bought twice.
// Credits: a busy card about 60 once, a quiet one what it has, a repeat 0 to a few.
// Every sale read is also kept in the database's sold_sales when one is set up (sales-db.ts); this store stays the working copy.

type Get = (path: string, maxAgeHours?: number) => Promise<unknown>;
type Json = Record<string, any>;
const object = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const DAY = 86_400_000;

/** Rows that hold the estimate's 40 usable sales (about a third are lots, other printings or junk). */
export const ENOUGH_ROWS = 60;
/** The estimate's shortest window: once ENOUGH_ROWS sold inside it, older sales don't change the value. */
export const ENOUGH_DAYS = 30;
/** The most rows a first read takes: a medium card's 90-day window. */
export const MAX_ROWS = 100;
/** Pages of new sales a top-up reads at most: past that the newest ENOUGH_ROWS are a full read on their own. */
export const REFRESH_PAGES = 3;
export const REFRESH_HOURS = 12;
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
    /** Ids of sales the database hasn't taken yet (missing: all of them, from before there was a database). */
    unmirrored?: number[];
}
export interface StoredSales { sales: SoldSale[]; complete: boolean }
interface Store { read(key: string): Promise<Saved | null>; write(key: string, value: Saved): Promise<void> }
const cacheStore: Store = { read: key => readCache<Saved>(key, Infinity), write: (key, value) => writeCache(key, value) };
const shared = createSharedWork();
const locked = createKeyedLock();
const leaseFile = (key: string) => path.join(DATA_DIR, "sales-leases", `${createHash("sha256").update(key).digest("hex")}.json`);
const lease = <T>(key: string, work: () => Promise<T>) => withFileLease(leaseFile(key), work, {
    independentWork: true,
    timeoutError: () => new Error("This card's sales are being read by another request. Try again in a moment."),
});

/** Which sales one lookup reads: a raw card's (every printing when `variant` is null, so unlabeled sales come too) or one exact grade's. */
export interface SalesQuery { cardId: number; variant: string | null; target: ValueTarget }

function baseQuery(query: SalesQuery) {
    const params = new URLSearchParams({ graded: String(query.target.kind === "graded"), period: "180d", sort: "date_desc", limit: "20", ...query.variant && { variant: query.variant } });
    if (query.target.kind === "graded") {
        params.set("grader", query.target.grader); params.set("grade", query.target.grade);
        // A plain grade never counts Pristine or Black Label sales (clean.ts), so they aren't paid for.
        params.set("grade_qualifier", query.target.qualifier ? query.target.qualifier.toLowerCase().replace(" ", "_") : "none");
    }
    return params;
}
export function storeKey(query: SalesQuery) {
    const scope = query.target.kind === "graded" ? `${query.target.grader}-${Number(query.target.grade)}${query.target.qualifier ? "-" + query.target.qualifier.toLowerCase().replace(" ", "-") : ""}` : "raw";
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
const pathFor = (query: SalesQuery, params: URLSearchParams, cursor: string | null) => {
    const page = new URLSearchParams(params);
    if (cursor) page.set("cursor", cursor);
    return `/cards/${query.cardId}/listings/ebay?${page}`;
};
const sorted = (sales: SoldSale[]) => sales.sort((a, b) => b.soldOn.localeCompare(a.soldOn) || b.id - a.id);
const newest = (rows: Json[]) => rows.map(row => row.ingested_at).filter((value): value is string => typeof value === "string" && Number.isFinite(Date.parse(value))).sort().at(-1) ?? null;
const parsed = (rows: Json[], variant: string | null) => rows.flatMap(row => {
    const sale = parseSale(row);
    // A filtered read keeps only its own printing; an unfiltered one keeps every row for the printing layer.
    return sale && (!variant || (sale.variant && sameVariant(sale.variant, variant))) ? [sale] : [];
});

type Keep = (cardId: number, sales: readonly SoldSale[]) => Promise<boolean>;
/** Two lists of sales as one, newest first; the later list wins for a sale in both. */
const merge = (held: readonly SoldSale[], fresh: readonly SoldSale[]) => sorted([...new Map([...held, ...fresh].map(sale => [sale.id, sale])).values()]);

export function createSalesStore({ get = pkmnPricesGet as Get, store = cacheStore, now = () => Date.now(), keep = keepSales as Keep } = {}) {
    async function fill(query: SalesQuery): Promise<Saved> {
        const today = Date.parse(new Date(now()).toISOString().slice(0, 10)), params = baseQuery(query);
        const daysAgo = (row: Json) => typeof row.sold_at === "string" ? (today - Date.parse(row.sold_at.slice(0, 10))) / DAY : Infinity;
        const { rows, end } = await readPages(get, cursor => pathFor(query, params, cursor),
            rows => rows.length >= MAX_ROWS || rows.length >= ENOUGH_ROWS && daysAgo(rows.at(-1)!) <= ENOUGH_DAYS, MAX_ROWS / 20);
        const stamp = new Date(now()).toISOString();
        return { version: 1, checkpoint: newest(rows), filledAt: stamp, refreshedAt: stamp, complete: end, sales: sorted(parsed(rows, query.variant)) };
    }
    async function refresh(query: SalesQuery, saved: Saved): Promise<Saved> {
        const params = baseQuery(query);
        params.set("since", saved.checkpoint!);
        const { rows, end } = await readPages(get, cursor => pathFor(query, params, cursor), () => false, REFRESH_PAGES);
        // A sale the database hasn't taken yet is never let go, whatever else is: it was paid for and it isn't saved anywhere else.
        const pending = new Set(saved.unmirrored ?? saved.sales.map(sale => sale.id));
        const unsaved = saved.sales.filter(sale => pending.has(sale.id));
        // More new sales than a top-up reads: they are the newest ENOUGH_ROWS, a full read on their own, and nothing is bought twice.
        if (!end) return { ...saved, checkpoint: newest(rows) ?? saved.checkpoint, refreshedAt: new Date(now()).toISOString(), complete: false, sales: merge(unsaved, parsed(rows, query.variant)) };
        const cutoff = new Date(now() - KEEP_DAYS * DAY).toISOString().slice(0, 10);
        const sales = merge(saved.sales, parsed(rows, query.variant)).filter(sale => sale.soldOn >= cutoff || pending.has(sale.id));
        return { ...saved, checkpoint: newest(rows) ?? saved.checkpoint, refreshedAt: new Date(now()).toISOString(), sales };
    }
    /** The card's sales, newest first: from the store when fresh, else topped up with only the new ones. A card is read
     * from scratch only the first time, or when it had no sales at all (that read costs nothing). */
    async function load(query: SalesQuery): Promise<StoredSales> {
        const key = storeKey(query);
        return shared(key, () => locked(key, () => lease(key, async () => {
            const saved = await store.read(key);
            const age = (stamp: string) => now() - Date.parse(stamp);
            let next: Saved;
            if (saved?.version === 1 && age(saved.refreshedAt) < REFRESH_HOURS * 3_600_000) next = saved;
            else if (saved?.version === 1 && saved.checkpoint) next = await refresh(query, saved);
            else next = await fill(query);
            if (next !== saved) {
                const pending = new Set(saved ? saved.unmirrored ?? saved.sales.map(sale => sale.id) : []);
                const held = new Set(saved?.sales.map(sale => sale.id));
                for (const sale of next.sales) if (!held.has(sale.id)) pending.add(sale.id);
                const kept = new Set(next.sales.map(sale => sale.id));
                next = { ...next, unmirrored: [...pending].filter(id => kept.has(id)) };
                await store.write(key, next);
            }
            mirror(key, query.cardId, next);
            return { sales: next.sales, complete: next.complete };
        })));
    }
    /** Sends the sales the database hasn't taken, in the background; once it has, they're marked so they aren't sent again. */
    function mirror(key: string, cardId: number, saved: Saved) {
        const ids = new Set(saved.unmirrored ?? saved.sales.map(sale => sale.id));
        if (!ids.size) return;
        void keep(cardId, saved.sales.filter(sale => ids.has(sale.id))).then(done => { if (done) return locked(key, () => lease(key, async () => {
            const current = await store.read(key);
            if (current?.version !== 1) return;
            await store.write(key, { ...current, unmirrored: (current.unmirrored ?? current.sales.map(sale => sale.id)).filter(id => !ids.has(id)) });
        })); }).catch(error => console.error("Sales store mirror skipped:", error instanceof Error ? error.message : error));
    }
    return { load };
}

export const salesStore = createSalesStore();
