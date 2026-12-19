import { pkmnPricesGet } from "../pricing/pkmnprices.ts";
import { readCache, writeCache } from "../lib/cache.ts";
import { createSharedWork } from "../lib/shared-work.ts";

// The trend graph's daily series (TCGplayer price history for one condition, PKMNPrices' daily eBay sale
// counts), kept per card so no day is bought twice. PKMNPrices bills one credit per row and its series
// endpoints take only `period` (days back from today), newest row first, so:
//  - a shorter range than the one held is cut from it, free;
//  - a longer one buys only the older rows: the same period with `limit` set to the rows held and the next
//    `page`, which starts right after them;
//  - once a day, only the days since the last read are bought (`period` of those days).
// Rows are kept as PKMNPrices sent them; the caller parses them (market-data.ts).

type Get = (path: string, maxAgeHours?: number) => Promise<unknown>;
type Json = Record<string, any>;
const object = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const DAY = 86_400_000;
/** The most rows PKMNPrices returns on one series page. */
const MAX_LIMIT = 365;
/** How long the series is current: PKMNPrices updates prices once a day. */
export const SERIES_HOURS = 12;

interface Saved { version: 1; days: number; fetchedAt: string; rows: Json[] }
interface Store { read(key: string): Promise<Saved | null>; write(key: string, value: Saved): Promise<void> }
const cacheStore: Store = { read: key => readCache<Saved>(key, Infinity), write: (key, value) => writeCache(key, value) };
const shared = createSharedWork();

export interface SeriesQuery {
    /** e.g. `/cards/12927/prices/history`. */
    path: string;
    /** Filters other than period, limit and page (currency, variant, condition, graded). */
    params: Record<string, string>;
    /** Identity of one row, so a day read twice is kept once. */
    rowKey: (row: Json) => string;
    /** Rows PKMNPrices can send for one day (one per variant when unfiltered). */
    rowsPerDay: number;
}
/** The most rows `days` days of a series can hold: what one read is sized to, and its most credits. */
export const seriesRows = (days: number, rowsPerDay: number) => Math.min(MAX_LIMIT, rowsPerDay * (days + 1));

export function createSeriesStore({ get = pkmnPricesGet as Get, store = cacheStore, now = () => Date.now() } = {}) {
    const url = (query: SeriesQuery, days: number, limit: number, page = 1) =>
        `${query.path}?${new URLSearchParams({ ...query.params, period: `${days}d`, limit: String(limit), page: String(page) })}`;
    /** Every row of `days` from page `page` on, `limit` a page. */
    async function pages(query: SeriesQuery, days: number, limit: number, page = 1): Promise<Json[]> {
        const rows: Json[] = [];
        for (; ; page++) {
            const body = await get(url(query, days, limit, page), SERIES_HOURS);
            if (!object(body) || !Array.isArray(body.data)) break;
            rows.push(...body.data.filter(object));
            const total = object(body.pagination) ? Number(body.pagination.total_pages) : NaN;
            if (body.data.length < limit || !(page < total)) break;
        }
        return rows;
    }
    function merge(query: SeriesQuery, ...lists: Json[][]): Json[] {
        const byKey = new Map<string, Json>();
        for (const row of lists.flat()) byKey.set(query.rowKey(row), row);
        return [...byKey.values()];
    }
    /** The series' rows for the last `days` days (and possibly more), read only where they aren't held. */
    async function load(key: string, query: SeriesQuery, days: number): Promise<Json[]> {
        return shared(`${key}:${days}`, async () => {
            const before = await store.read(key);
            let saved = before?.version === 1 ? before : null;
            const stamp = new Date(now()).toISOString();
            if (saved && now() - Date.parse(saved.fetchedAt) >= SERIES_HOURS * 3_600_000) {
                // The days since the last read, and the one before it in case it was still being filled.
                const since = Math.min(MAX_LIMIT, Math.ceil((now() - Date.parse(saved.fetchedAt)) / DAY) + 1);
                if (since >= saved.days) saved = null;
                else saved = { ...saved, fetchedAt: stamp, rows: merge(query, saved.rows, await pages(query, since, seriesRows(since, query.rowsPerDay))) };
            }
            if (saved && saved.days < days) {
                // Rows come newest first, so the rows held fill the first page of the longer period exactly; its later pages are the older days.
                const held = saved.rows.length;
                const older = held > 0 && held <= MAX_LIMIT ? await pages(query, days, held, 2) : await pages(query, days, seriesRows(days, query.rowsPerDay));
                saved = { ...saved, days, rows: merge(query, saved.rows, older) };
            }
            if (!saved) saved = { version: 1, days, fetchedAt: stamp, rows: await pages(query, days, seriesRows(days, query.rowsPerDay)) };
            if (saved !== before) await store.write(key, saved);
            return saved.rows;
        });
    }
    return { load };
}

export const seriesStore = createSeriesStore();
