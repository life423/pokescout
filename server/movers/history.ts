import path from "node:path";
import { DATA_DIR } from "../lib/paths.ts";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { readDataFile } from "../storage/data-file.ts";
import { listKey, MOVER_DIRECTIONS, MOVER_WINDOWS, type MarketDay, type MarketMove, type MoverRow, type MoversSnapshot, type MoverWindow } from "../../shared/movers/types.ts";
import type { Candidate } from "./rank.ts";

// Each daily scan's Near Mint price for every card that could make a list, kept for 31 days, so
// a card's details can draw its price line without another provider call. history.json sits
// next to latest.json (a SQL document under Azure SQL storage).

export const HISTORY_DAYS = 31;
const WINDOW_DAYS: Record<MoverWindow, number> = { "24h": 1, "7d": 7, "30d": 30 };

export interface PriceHistory {
    version: 1;
    /** Central-time days, oldest first; every price list lines up with it. */
    days: string[];
    prices: Record<string, (number | null)[]>;
}
export interface HistoryStore { load(): Promise<PriceHistory>; save(history: PriceHistory): Promise<void> }

export const historyKey = (row: { tcgplayerId: string; printing: string }) => `${row.tcgplayerId}|${row.printing.trim().toLowerCase()}`;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const empty = (): PriceHistory => ({ version: 1, days: [], prices: {} });

function clean(value: unknown): PriceHistory {
    const doc = value as PriceHistory | null;
    if (!doc || doc.version !== 1 || !Array.isArray(doc.days) || !doc.days.every(day => typeof day === "string" && DAY.test(day)) || !doc.prices || typeof doc.prices !== "object") return empty();
    const prices: PriceHistory["prices"] = {};
    for (const [key, list] of Object.entries(doc.prices)) {
        if (Array.isArray(list) && list.length === doc.days.length) prices[key] = list.map(p => typeof p === "number" && Number.isFinite(p) && p > 0 ? p : null);
    }
    return { version: 1, days: doc.days, prices };
}

export function createHistoryStore(directory = path.join(DATA_DIR, "movers")): HistoryStore {
    const file = path.join(directory, "history.json");
    return {
        async load() {
            try { return clean(JSON.parse(await readDataFile(file, "utf8"))); }
            catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return empty();
                throw error;
            }
        },
        async save(history) { await writeJsonAtomic(file, history); },
    };
}

/** Adds today's prices (replacing today's if the scan ran twice) and keeps the last 31 days. */
export function recordDay(history: PriceHistory, day: string, pool: Candidate[]): PriceHistory {
    let days = history.days.slice();
    const prices: PriceHistory["prices"] = {};
    for (const [key, list] of Object.entries(history.prices)) prices[key] = list.slice();
    let at = days.indexOf(day);
    if (at === -1) {
        days.push(day);
        for (const list of Object.values(prices)) list.push(null);
        at = days.length - 1;
    }
    for (const { base } of pool) {
        const key = historyKey(base);
        (prices[key] ??= days.map(() => null))[at] = base.price;
    }
    const drop = Math.max(0, days.length - HISTORY_DAYS);
    days = days.slice(drop);
    for (const [key, list] of Object.entries(prices)) {
        const kept = list.slice(drop);
        if (kept.some(p => p !== null)) prices[key] = kept; else delete prices[key];
    }
    return { version: 1, days, prices };
}

/** Central-time day N days before `day`. */
export function daysBefore(day: string, count: number): string {
    const date = new Date(day + "T12:00:00Z");
    date.setUTCDate(date.getUTCDate() - count);
    return date.toISOString().slice(0, 10);
}

const BANDS: [string, number, number][] = [["all", 0, Infinity], ["30-100", 0, 100], ["100-500", 100, 500], ["500+", 500, Infinity]];
/** Cards are grouped by the midpoint of their two prices, and the midpoint must reach this. The scan only sees
 * cards at $20 and up, so without it cards that rose past $20 would count while those that fell below it vanish. */
const MIN_MIDPOINT = 30;

/** How every scanned card moved since 1, 7 and 30 days ago, from the prices the scans themselves saved. */
export function marketDay(history: PriceHistory, today: string): MarketDay {
    const now = history.days.indexOf(today), moves: MarketDay["moves"] = {};
    for (const back of now === -1 ? [] : Object.values(WINDOW_DAYS)) {
        const then = history.days.indexOf(daysBefore(today, back));
        if (then === -1) continue;
        const pairs = Object.values(history.prices).flatMap(list => {
            const from = list[then], to = list[now];
            if (typeof from !== "number" || typeof to !== "number") return [];
            const midpoint = Math.sqrt(from * to);
            return midpoint >= MIN_MIDPOINT ? [{ midpoint, change: (to / from - 1) * 100 }] : [];
        });
        const groups: Record<string, MarketMove> = {};
        for (const [name, low, high] of BANDS) {
            const changes = pairs.filter(pair => pair.midpoint >= low && pair.midpoint < high).map(pair => pair.change).sort((a, b) => a - b);
            if (!changes.length) continue;
            const at = (share: number) => {
                const place = (changes.length - 1) * share, below = Math.floor(place);
                return Math.round((changes[below]! + (changes[Math.ceil(place)]! - changes[below]!) * (place - below)) * 100) / 100;
            };
            groups[name] = { cards: changes.length, up: changes.filter(n => n > 0).length, down: changes.filter(n => n < 0).length, low: at(.25), middle: at(.5), high: at(.75) };
        }
        if (groups.all) moves[back] = groups;
    }
    return { day: today, moves };
}

/** One row's 31-day price line: stored daily prices, plus the window starts its changes imply. */
export function rowHistory(row: MoverRow, history: PriceHistory, today: string): NonNullable<MoverRow["history"]> {
    const start = daysBefore(today, HISTORY_DAYS - 1);
    const prices: (number | null)[] = Array.from({ length: HISTORY_DAYS }, () => null);
    const put = (day: string, price: number) => {
        const at = Math.round((Date.parse(day + "T12:00:00Z") - Date.parse(start + "T12:00:00Z")) / 86_400_000);
        if (at >= 0 && at < HISTORY_DAYS) prices[at] = price;
    };
    for (const window of MOVER_WINDOWS) {
        const pct = row.moves?.[window];
        if (pct !== undefined && pct > -100) put(daysBefore(today, WINDOW_DAYS[window]), Math.round(row.price / (1 + pct / 100) * 100) / 100);
    }
    const stored = history.prices[historyKey(row)];
    if (stored) history.days.forEach((day, i) => { const p = stored[i]; if (typeof p === "number") put(day, p); });
    put(today, row.price);
    return { start, prices };
}

/** Puts each row's price line on the snapshot's rows. */
export function withHistory(snapshot: MoversSnapshot, history: PriceHistory, today: string): MoversSnapshot {
    const lists = { ...snapshot.lists };
    for (const window of MOVER_WINDOWS) for (const direction of MOVER_DIRECTIONS) {
        const key = listKey(window, direction);
        lists[key] = lists[key].map(row => ({ ...row, history: rowHistory(row, history, today) }));
    }
    return { ...snapshot, lists };
}
