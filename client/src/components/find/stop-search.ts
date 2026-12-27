import { claimPage } from "./page-id.ts";
import { pendingSearch, rememberSearch, requestHeaders } from "./search-run.ts";

// Closing the page alone lets a search finish, so one that should end is stopped on the server, which also ends this
// page's search when a newer one is asked for (server/search/page-searches.ts). A stop is kept until the server
// confirms it: a search nobody stopped goes on spending.

/** A request to search. The page counts its own, so one can be stopped or found again before the server has said which search it became. */
export interface AskedSearch { turn: number; searchId?: string; /** The card it is for, in the words known so far. */ card?: string; /** The search itself was asked for. Before that, only its words are being read. */ sent?: boolean }
interface Stop { page: string; turn: number; until: number }

const askedKey = "pokescout.askedSearch", turnKey = "pokescout.turn", stopsKey = "pokescout.stops";
/** No search runs longer than this, so by then there is nothing left to stop. */
const LONGEST_MS = 15 * 60_000;
/** Seconds between tries. Getting back online or opening the app again tries at once. */
const RETRY_AFTER = [1, 2, 4, 8, 15, 30];

const read = <T>(storage: () => Storage, key: string): T | null => { try { return JSON.parse(storage().getItem(key) ?? "null") as T | null; } catch { return null; } };
const write = (storage: () => Storage, key: string, value: unknown) => {
    try { if (value === null) storage().removeItem(key); else storage().setItem(key, JSON.stringify(value)); } catch { /* It still works until this page closes. */ }
};
const session = () => sessionStorage, local = () => localStorage;

let latest: AskedSearch & { at: number } | null | undefined;
/** The search this page asked for that may still be running. */
export function askedSearch(): AskedSearch | null {
    latest ??= read(session, askedKey);
    return latest && Date.now() - latest.at < LONGEST_MS ? latest : null;
}
export function noteAsked(search: AskedSearch) { latest = { ...search, at: Date.now() }; write(session, askedKey, latest); }
export function askedIsOver(turn: number) { if (askedSearch()?.turn === turn) { latest = null; write(session, askedKey, null); } }

const copy = { search: pendingSearch(), turn: askedSearch()?.turn };
// Claimed as the page opens, so what it was copied with can be told from what it does itself.
const page = claimPage(() => {
    if (copy.search && pendingSearch() === copy.search) rememberSearch(null);
    if (copy.turn) askedIsOver(copy.turn);
});
/** This page's id. A duplicated tab starts without the first tab's search, which stays that tab's own. */
export const thisPage = () => page;

let turn = 0;
/** Always more than the last, through reloads too. */
export function nextTurn() {
    turn = Math.max(turn, read<number>(session, turnKey) ?? 0, Date.now() - 1) + 1;
    write(session, turnKey, turn);
    return turn;
}

const waiting = new Set<Stop>();
/** Tabs share the list, so each changes only its own lines. */
const change = (edit: (stops: Stop[]) => Stop[]) => {
    const stops = edit((read<Stop[]>(local, stopsKey) ?? []).filter(stop => stop.until > Date.now()));
    write(local, stopsKey, stops.length ? stops : null);
};
const same = (a: Stop, b: Stop) => a.page === b.page && a.turn === b.turn;

const pause = (seconds: number) => new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); removeEventListener("online", done); document.removeEventListener("visibilitychange", shown); resolve(); };
    const shown = () => { if (!document.hidden) done(); };
    const timer = setTimeout(done, seconds * 1000);
    addEventListener("online", done);
    document.addEventListener("visibilitychange", shown);
});

async function deliver(stop: Stop, onTrouble?: () => void) {
    waiting.add(stop);
    const { until, ...body } = stop;
    try {
        for (let tries = 0; Date.now() < until; tries++) {
            const tooLong = new AbortController(), timer = setTimeout(() => tooLong.abort(), 10_000);
            const response = await fetch("/api/card-search/run/stop", { method: "POST", headers: requestHeaders, body: JSON.stringify(body), keepalive: true, signal: tooLong.signal }).catch(() => null);
            clearTimeout(timer);
            // Being told to wait, or to sign in again, stopped nothing.
            if (response && (response.ok || response.status === 400)) return;
            onTrouble?.();
            await pause(RETRY_AFTER[Math.min(tries, RETRY_AFTER.length - 1)]!);
        }
    } finally { waiting.delete(stop); change(stops => stops.filter(item => !same(item, stop))); }
}

/** Stop a search on the server. Resolves once it is stopped or can't be running any more; `onTrouble` hears of each try that failed. */
export async function stopSearch({ turn, searchId }: AskedSearch, onTrouble?: () => void) {
    if (searchId && pendingSearch() === searchId) rememberSearch(null);
    askedIsOver(turn);
    const stop: Stop = { page: await thisPage(), turn, until: Date.now() + LONGEST_MS };
    change(stops => [...stops, stop]);
    await deliver(stop, onTrouble);
}
/** Stops the server never confirmed, from before this page was opened. */
export function finishStops() {
    for (const stop of read<Stop[]>(local, stopsKey) ?? []) if (stop.page && stop.until > Date.now() && ![...waiting].some(item => same(item, stop))) void deliver(stop);
}
