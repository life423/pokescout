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
import { PriceResearchBudgetError } from "../pricing/research-budget.ts";

// The eBay sales one lookup needs, kept so a card is paid for once. PKMNPrices bills one credit per sale returned,
// so the first read takes newest first, 20 a page, until MAX_ROWS is reached or the card's 180 days
// run out (a quiet card). Later lookups ask only for sales PKMNPrices collected since the newest one held (`since`):
// a sale is never bought twice.
// Credits: a busy raw card at most 120 sales once, a quiet one what it has, a repeat 0 to a few. A lookup may ask to go on
// past that from where the last read stopped (`maxRows`; service.ts does when the chosen condition has few sales).
// Every sale read is also kept in the database's sold_sales when one is set up (sales-db.ts); this store stays the working copy.

type Get = (path: string, maxAgeHours?: number) => Promise<unknown>;
type Json = Record<string, any>;
const object = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const DAY = 86_400_000;

/** One catalog row plus six raw pages fits the 121-credit value limit.
 * A graded query already filters to one grade at the provider. */
export const MAX_ROWS = 120;
const rowLimit = (query: SalesQuery) => query.target.kind === "raw" ? MAX_ROWS : 100;
const PAGE_SIZE = 20;
/** Pages of new sales a top-up reads at most. */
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
    /** Oldest page boundary and number of provider rows already bought. */
    backfill?: { cursor: string; rows: number } | null;
    /** New sales a top-up had no pages left for, newest first: where each unfinished read stopped. Later top-ups go on from there. */
    gaps?: Gap[];
}
interface Gap { since: string; cursor: string }
/** `first`: this card's sales were read for the first time. `rows`: how many rows have been read, when older ones can still be. */
export interface StoredSales { sales: SoldSale[]; complete: boolean; first?: boolean; rows?: number }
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

/** Null is a confirmed end. Undefined means the page cannot advance our saved boundary. */
function continuation(body: Json, seen: Set<string>): string | null | undefined {
    // Older responses ended with a top-level null cursor. Never let it override pagination metadata.
    if (!Object.hasOwn(body, "pagination") && !Object.hasOwn(body, "has_more") && body.next_cursor === null) return null;
    if (body.pagination?.has_more === false) return null;
    const next = body.pagination?.next_cursor;
    if (body.pagination?.has_more !== true || typeof next !== "string" || !next.trim() || seen.has(next)) return undefined;
    return next;
}

/** Pages of sales, newest first, following the cursor until `enough` says stop or the pages run out. */
async function readPages(get: Get, path: (cursor: string | null) => string, enough: (rows: Json[]) => boolean, maxPages: number, onPage?: (rows: Json[]) => void, start: string | null = null) {
    const rows: Json[] = [], seen = new Set<string>(start ? [start] : []);
    let cursor = start, end = false, nextCursor: string | null = start;
    for (let page = 0; page < maxPages; page++) {
        let body: unknown;
        try { body = await get(path(cursor), SOLD_PAGE_HOURS); }
        catch (error) { if (error instanceof PriceResearchBudgetError && error.reason === "LIMIT") break; throw error; }
        if (!object(body) || !Array.isArray(body.data)) break;
        const next = continuation(body, seen);
        if (next === undefined) return { rows, end: false, nextCursor: cursor, invalid: true };
        const added = body.data.filter(object);
        rows.push(...added);
        onPage?.(added);
        if (next === null) { end = true; break; }
        nextCursor = next;
        if (enough(rows)) break;
        seen.add(next); cursor = next;
    }
    return { rows, end, nextCursor: end ? null : nextCursor };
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

export function createSalesStore({ get = pkmnPricesGet as Get, store = cacheStore, now = () => Date.now(), keep = keepSales as Keep,
    cachedPage = (path: string) => readCache<Json>(`pkmnprices:${path}`, Infinity) } = {}) {
    async function fill(query: SalesQuery, onSales?: (sales: SoldSale[]) => void) {
        const params = baseQuery(query);
        const { rows, end, nextCursor, invalid } = await readPages(get, cursor => pathFor(query, params, cursor),
            rows => rows.length >= rowLimit(query), rowLimit(query) / PAGE_SIZE,
            onSales && (page => onSales(parsed(page, query.variant))));
        if (invalid && !nextCursor) return null;
        const stamp = new Date(now()).toISOString();
        const sample: Saved = { version: 1, checkpoint: newest(rows), filledAt: stamp, refreshedAt: stamp, complete: end, sales: sorted(parsed(rows, query.variant)),
            backfill: nextCursor ? { cursor: nextCursor, rows: rows.length } : null };
        return { sample, paused: invalid };
    }
    // Older versions did not save a cursor. Recover only from the original
    // cached pages, and only when every parsed row is still present in the
    // saved sample. Never re-request an old page just to find its cursor.
    async function recover(query: SalesQuery, saved: Saved): Promise<Saved["backfill"] | undefined> {
        const held = new Set(saved.sales.map(sale => sale.id)), params = baseQuery(query), seen = new Set<string>();
        let cursor: string | null = null, rows = 0;
        for (let page = 0; page < rowLimit(query) / PAGE_SIZE; page++) {
            const body = await cachedPage(pathFor(query, params, cursor));
            if (!object(body) || !Array.isArray(body.data) || !body.data.length) return undefined;
            const parsedRows = parsed(body.data.filter(object), query.variant);
            if (!parsedRows.length || parsedRows.some(sale => !held.has(sale.id))) return undefined;
            rows += body.data.length;
            const next = continuation(body, seen);
            if (next == null) return next;
            if (rows >= rowLimit(query)) return { cursor: next, rows };
            seen.add(next); cursor = next;
            const cachedNext = await cachedPage(pathFor(query, params, cursor));
            if (!cachedNext) return { cursor, rows };
        }
        return undefined;
    }
    async function refresh(query: SalesQuery, saved: Saved): Promise<Saved | null> {
        const params = baseQuery(query);
        params.set("since", saved.checkpoint!);
        const { rows, end, nextCursor, invalid } = await readPages(get, cursor => pathFor(query, params, cursor), () => false, REFRESH_PAGES);
        if (invalid) return null;
        const checkpoint = newest(rows) ?? saved.checkpoint;
        const gaps: Gap[] = !end && nextCursor ? [{ since: saved.checkpoint!, cursor: nextCursor }] : [];
        // Then the sales earlier top-ups stopped short of, with as many pages again between them.
        let pages = REFRESH_PAGES;
        for (const gap of saved.gaps ?? []) {
            if (pages <= 0) { gaps.push(gap); continue; }
            const behind = baseQuery(query);
            behind.set("since", gap.since);
            // The new sales above are paid for, so a page that fails here only leaves this gap for the next top-up.
            const more = await readPages(get, cursor => { pages--; return pathFor(query, behind, cursor); }, () => false, pages, undefined, gap.cursor)
                .catch(() => ({ rows: [], end: false, nextCursor: null }));
            rows.push(...more.rows);
            if (!more.end) gaps.push({ since: gap.since, cursor: more.nextCursor ?? gap.cursor });
        }
        // A sale the database hasn't taken yet is never let go, whatever else is: it was paid for and it isn't saved anywhere else.
        const pending = new Set(saved.unmirrored ?? saved.sales.map(sale => sale.id));
        // Preserve previously purchased rows even if the top-up has more pages.
        const topped = { ...saved, checkpoint, refreshedAt: new Date(now()).toISOString(), gaps, complete: saved.complete && (end || gaps.length > 0) };
        if (!end) return { ...topped, sales: merge(saved.sales, parsed(rows, query.variant)) };
        const cutoff = new Date(now() - KEEP_DAYS * DAY).toISOString().slice(0, 10);
        const sales = merge(saved.sales, parsed(rows, query.variant)).filter(sale => sale.soldOn >= cutoff || pending.has(sale.id));
        return { ...topped, sales };
    }
    /** The card's sales, newest first: from the store when fresh, else topped up with only the new ones. A card is read
     * from scratch only the first time, or when it had no sales at all (that read costs nothing). `onSales` gets the sales
     * of a read from scratch, and older ones, page by page, so work on them can start before the last page is in. `maxRows` past the usual
     * limit goes on into older sales, buying only the pages not held yet. */
    async function load(query: SalesQuery, onSales?: (sales: SoldSale[]) => void, maxRows = rowLimit(query)): Promise<StoredSales> {
        const key = storeKey(query);
        return shared(`${key}:${maxRows}`, () => locked(key, () => lease(key, async () => {
            const saved = await store.read(key);
            const age = (stamp: string) => now() - Date.parse(stamp);
            let next: Saved | null, paused = false;
            if (saved?.version === 1 && age(saved.refreshedAt) < REFRESH_HOURS * 3_600_000) next = saved;
            else if (saved?.version === 1 && saved.checkpoint) next = await refresh(query, saved);
            else {
                const filled = await fill(query, onSales);
                next = filled?.sample ?? null;
                paused = !!filled?.paused;
            }
            if (!next) return { sales: saved?.sales ?? [], complete: false, ...(!saved && { first: true }) };
            if (!next.complete && next.backfill === undefined) {
                const backfill = await recover(query, next);
                if (backfill !== undefined) next = { ...next, backfill };
            }
            if (next !== saved) {
                const pending = new Set(saved ? saved.unmirrored ?? saved.sales.map(sale => sale.id) : []);
                const held = new Set(saved?.sales.map(sale => sale.id));
                for (const sale of next.sales) if (!held.has(sale.id)) pending.add(sale.id);
                next = { ...next, unmirrored: [...pending] };
                await store.write(key, next);
            }
            const stored = next;
            // Resume short samples from the saved cursor. Every page is kept,
            // but the shared drive is slow, so the next page is asked for while the last one is written.
            let writing: Promise<unknown> = Promise.resolve();
            try {
                const seen = new Set<string>();
                while (!paused && !next.complete && next.backfill && next.backfill.rows < maxRows) {
                    const boundary: NonNullable<Saved["backfill"]> = next.backfill;
                    let body: unknown;
                    // A cursor page already purchased is immutable for this
                    // backfill. Reuse it even after a crash or cache TTL expiry.
                    try { body = await get(pathFor(query, baseQuery(query), boundary.cursor), Infinity); }
                    catch (error) { if (error instanceof PriceResearchBudgetError && error.reason === "LIMIT") break; throw error; }
                    if (!object(body) || !Array.isArray(body.data)) break;
                    seen.add(boundary.cursor);
                    const following = continuation(body, seen);
                    if (following === undefined) break;
                    const added = parsed(body.data.filter(object), query.variant);
                    onSales?.(added);
                    const pending: Set<number> = new Set(next.unmirrored ?? next.sales.map(sale => sale.id));
                    for (const sale of added) pending.add(sale.id);
                    next = { ...next, complete: following === null, sales: merge(next.sales, added), unmirrored: [...pending],
                        backfill: following === null ? null : { cursor: following, rows: boundary.rows + body.data.length } };
                    const held = next;
                    writing = writing.then(() => store.write(key, held));
                    writing.catch(() => {});
                    if (!body.data.length) break;
                }
            } finally { await writing; }
            if (next !== stored) {
                const pending = new Set(saved ? saved.unmirrored ?? saved.sales.map(sale => sale.id) : []);
                const held = new Set(saved?.sales.map(sale => sale.id));
                for (const sale of next.sales) if (!held.has(sale.id)) pending.add(sale.id);
                const kept = new Set(next.sales.map(sale => sale.id));
                next = { ...next, unmirrored: [...pending].filter(id => kept.has(id)) };
                await store.write(key, next);
            }
            mirror(key, query.cardId, next);
            return { sales: next.sales, complete: next.complete && !next.gaps?.length, ...(!saved && { first: true }), ...(!next.complete && next.backfill && { rows: next.backfill.rows }) };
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
    /** Whether these sales are saved and current, so reading them costs nothing. */
    async function current(query: SalesQuery): Promise<boolean> {
        const saved = await store.read(storeKey(query));
        if (saved?.version !== 1 || !saved.complete && saved.backfill && saved.backfill.rows < rowLimit(query)) return false;
        return now() - Date.parse(saved.refreshedAt) < REFRESH_HOURS * 3_600_000;
    }
    return { load, current };
}

export const salesStore = createSalesStore();
