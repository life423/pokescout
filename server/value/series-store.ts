import { pkmnPricesGet } from "../pricing/pkmnprices.ts";
import { readCache, writeCache } from "../lib/cache.ts";
import { createKeyedLock } from "../lib/keyed-lock.ts";

// The trend graph's daily series (TCGplayer price history for one condition, PKMNPrices' daily eBay sale
// counts), kept per card so no day is bought twice. PKMNPrices bills one credit per row. Its series endpoints
// take only `period` (`Nd` is today and the N days before it), `limit` and `page`, newest row first, so:
//  - a range inside the days held is cut from them, free;
//  - new days since the last read are bought on their own: `period` reaching back only to the day after the
//    newest held row (a count still filling, the read day's own volume, is read again). A single new day waits
//    for the next, since asking for it alone would buy yesterday's row again when today has none yet;
//  - a longer range buys only its older rows: with `limit` one less than the rows held, page 2 of the longer
//    period starts at the oldest held row, so that one row (the only one bought again) proves the held rows
//    line up with PKMNPrices' and the pages after it are exactly the older days. If it doesn't match (a row
//    was added or removed upstream) the range is read whole instead of being left with a gap.
// One card's series is read and written by one request at a time, so overlapping requests never buy a row twice.
// Rows are kept as PKMNPrices sent them; the caller parses them (market-data.ts).

type Get = (path: string, maxAgeHours?: number) => Promise<unknown>;
type Json = Record<string, any>;
const object = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const DAY = 86_400_000;
/** The most rows PKMNPrices returns on one series page. */
const MAX_LIMIT = 365;
/** How long the series is current: PKMNPrices updates prices once a day. */
export const SERIES_HOURS = 12;
/** The provider pages behind the series are never served from the response cache: this store is the cache. */
const PAGE_HOURS = 1 / 60;

/** `from`: the oldest day held; every row from it to the read day is held. */
interface Saved { version: 2; from: string; fetchedAt: string; rows: Json[] }
type Legacy = { version: 1; days: number; fetchedAt: string; rows: Json[] };
interface Store { read(key: string): Promise<Saved | Legacy | null>; write(key: string, value: Saved): Promise<void> }
const cacheStore: Store = { read: key => readCache<Saved | Legacy>(key, Infinity), write: (key, value) => writeCache(key, value) };
const lock = createKeyedLock();

export interface SeriesQuery {
    /** e.g. `/cards/12927/prices/history`. */
    path: string;
    /** Filters other than period, limit and page (currency, variant, condition, graded). */
    params: Record<string, string>;
    /** Identity of one row, so a day read twice is kept once. */
    rowKey: (row: Json) => string;
    /** Rows PKMNPrices can send for one day (one per variant when unfiltered). */
    rowsPerDay: number;
    /** A day's row keeps changing until the day is over (sale counts): the read day's rows are read again. */
    provisional?: boolean;
}
/** The most rows `days` days of a series can hold (today and the `days` before it): what one read is sized to, and its most credits. */
export const seriesRows = (days: number, rowsPerDay: number) => Math.min(MAX_LIMIT, rowsPerDay * (days + 1));
const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);
const daysFrom = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const rowDay = (row: Json) => typeof row.date === "string" ? row.date.slice(0, 10) : "";

export function createSeriesStore({ get = pkmnPricesGet as Get, store = cacheStore, now = () => Date.now() } = {}) {
    const url = (query: SeriesQuery, days: number, limit: number, page = 1) =>
        `${query.path}?${new URLSearchParams({ ...query.params, period: `${days}d`, limit: String(limit), page: String(page) })}`;
    /** Every row of `days` from page `page` on, `limit` a page, and the provider's row total for the period. */
    async function pages(query: SeriesQuery, days: number, limit: number, page = 1, onePage = false): Promise<{ rows: Json[]; total: number | null }> {
        const rows: Json[] = [];
        let total: number | null = null;
        for (; ; page++) {
            const body = await get(url(query, days, limit, page), PAGE_HOURS);
            if (!object(body) || !Array.isArray(body.data)) break;
            rows.push(...body.data.filter(object));
            const pagination = object(body.pagination) ? body.pagination : {};
            if (Number.isSafeInteger(pagination.total)) total = pagination.total;
            if (onePage || body.data.length < limit || !(page < Number(pagination.total_pages))) break;
        }
        return { rows, total };
    }
    function merge(query: SeriesQuery, ...lists: Json[][]): Json[] {
        const byKey = new Map<string, Json>();
        for (const row of lists.flat()) byKey.set(query.rowKey(row), row);
        return [...byKey.values()].sort((a, b) => rowDay(b).localeCompare(rowDay(a)));
    }
    async function whole(query: SeriesQuery, days: number, today: string, stamp: string): Promise<Saved> {
        const { rows } = await pages(query, days, seriesRows(days, query.rowsPerDay));
        return { version: 2, from: dayOf(Date.parse(today) - days * DAY), fetchedAt: stamp, rows: merge(query, rows) };
    }
    /** The days since the newest settled row, and nothing older. */
    async function topUp(query: SeriesQuery, saved: Saved, today: string, stamp: string, needToday = false): Promise<Saved | null> {
        const readDay = saved.fetchedAt.slice(0, 10);
        const settled = saved.rows.filter(row => !(query.provisional && rowDay(row) >= readDay));
        const newest = settled.map(rowDay).sort().at(-1) ?? dayOf(Date.parse(saved.from) - DAY);
        const gap = daysFrom(newest, today);
        if (gap <= 0) return { ...saved, fetchedAt: stamp, rows: settled };
        if (gap > daysFrom(saved.from, today)) return null;
        // `period` of gap - 1 days is exactly the gap days after `newest`. A one-day gap can only be asked as today
        // and yesterday, which would buy yesterday's row again when today has none yet, so it waits a day unless a
        // longer range needs the held rows to reach today; then it takes the newest rows alone (`limit`).
        if (gap === 1 && !needToday) return { ...saved, fetchedAt: stamp };
        const { rows } = await pages(query, Math.max(1, gap - 1), gap * query.rowsPerDay, 1, gap === 1);
        return { ...saved, fetchedAt: stamp, rows: merge(query, settled, rows.filter(row => rowDay(row) > newest)) };
    }
    /** Back to `days` before today, buying only the rows older than those held (and one held row, as a check). */
    async function extend(query: SeriesQuery, saved: Saved, days: number, today: string, stamp: string): Promise<Saved> {
        const held = saved.rows.length, oldest = saved.rows.at(-1);
        if (held < 2 || held > MAX_LIMIT || !oldest) return whole(query, days, today, stamp);
        // Pages of held - 1 rows: page 2 starts at the oldest held row, so its first row proves the two line up.
        const { rows, total } = await pages(query, days, held - 1, 2);
        const aligned = rows.length > 0 && query.rowKey(rows[0]!) === query.rowKey(oldest) && total === held + rows.length - 1;
        if (!aligned) return whole(query, days, today, stamp);
        return { version: 2, from: dayOf(Date.parse(today) - days * DAY), fetchedAt: saved.fetchedAt, rows: merge(query, saved.rows, rows) };
    }
    /** The series' rows for today and the `days` before it (and possibly more), read only where they aren't held. */
    async function load(key: string, query: SeriesQuery, days: number): Promise<Json[]> {
        return lock(key, async () => {
            const before = await store.read(key);
            const stamp = new Date(now()).toISOString(), today = stamp.slice(0, 10), wantFrom = dayOf(Date.parse(today) - days * DAY);
            let saved: Saved | null = before?.version === 2 ? before
                : before?.version === 1 ? { version: 2, from: dayOf(Date.parse(before.fetchedAt.slice(0, 10)) - before.days * DAY), fetchedAt: before.fetchedAt, rows: before.rows } : null;
            // Current first (a longer range lines up only against held rows that reach today), then older days.
            const longer = saved !== null && saved.from > wantFrom;
            if (saved && (now() - Date.parse(saved.fetchedAt) >= SERIES_HOURS * 3_600_000 || longer && saved.fetchedAt.slice(0, 10) < today))
                saved = await topUp(query, saved, today, stamp, longer);
            if (saved && saved.from > wantFrom) saved = await extend(query, saved, days, today, stamp);
            if (!saved) saved = await whole(query, days, today, stamp);
            if (saved !== before) await store.write(key, saved);
            return saved.rows;
        });
    }
    return { load };
}

export const seriesStore = createSeriesStore();
