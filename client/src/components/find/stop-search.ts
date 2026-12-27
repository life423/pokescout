import { pendingSearch, rememberSearch, requestHeaders } from "./search-run.ts";

// Closing the page alone lets a search finish, so one that should end is stopped on the server.
// A stop is kept until the server confirms it: a search nobody stopped goes on spending.

/** A request to search. The page names it, so it can be stopped or found again before the server has said which search it became. */
export interface AskedSearch { attempt: string; searchId?: string; /** The card it is for, in the words known so far. */ card?: string; /** The server has been asked. Before that, only its words are being read. */ sent?: boolean }
/** Pages from before requests had names stop a search by its id. */
interface Stop { attempt: string; keep?: string; until: number }

const askedKey = "pokescout.askedSearch", stopsKey = "pokescout.stops";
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
/** The search this tab asked for that may still be running. */
export function askedSearch(): AskedSearch | null {
    latest ??= read(session, askedKey);
    return latest && Date.now() - latest.at < LONGEST_MS ? latest : null;
}
export function noteAsked(search: AskedSearch) { latest = { ...search, at: Date.now() }; write(session, askedKey, latest); }
export function askedIsOver(attempt: string) { if (askedSearch()?.attempt === attempt) { latest = null; write(session, askedKey, null); } }

const waiting = new Set<Stop>();
/** Tabs share the list, so each changes only its own lines. */
const change = (edit: (stops: Stop[]) => Stop[]) => {
    const stops = edit((read<Stop[]>(local, stopsKey) ?? []).filter(stop => stop.until > Date.now()));
    write(local, stopsKey, stops.length ? stops : null);
};
const same = (a: Stop, b: Stop) => a.attempt === b.attempt;

const pause = (seconds: number) => new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); removeEventListener("online", done); document.removeEventListener("visibilitychange", shown); resolve(); };
    const shown = () => { if (!document.hidden) done(); };
    const timer = setTimeout(done, seconds * 1000);
    addEventListener("online", done);
    document.addEventListener("visibilitychange", shown);
});

async function deliver(stop: Stop, onTrouble?: () => void) {
    waiting.add(stop);
    const body = { attempt: stop.attempt, keep: stop.keep };
    try {
        for (let tries = 0; Date.now() < stop.until; tries++) {
            const response = await fetch("/api/card-search/run/stop", { method: "POST", headers: requestHeaders, body: JSON.stringify(body), keepalive: true, signal: AbortSignal.timeout(10_000) }).catch(() => null);
            // Being told to wait, or to sign in again, stopped nothing. An unknown search has nothing to stop.
            if (response && (response.ok || response.status === 400 || response.status === 404)) return;
            onTrouble?.();
            await pause(RETRY_AFTER[Math.min(tries, RETRY_AFTER.length - 1)]!);
        }
    } finally { waiting.delete(stop); change(stops => stops.filter(item => !same(item, stop))); }
}

/** Stop a search on the server. Resolves once it is stopped or can't be running any more; `onTrouble` hears of each try that failed.
 * `keep` names a newer request: when both follow the same search, it goes on. */
export async function stopSearch({ attempt, searchId, sent }: AskedSearch, { keep, onTrouble }: { keep?: string; onTrouble?: () => void } = {}) {
    if (searchId && pendingSearch() === searchId) rememberSearch(null);
    askedIsOver(attempt);
    if (!sent) return;
    const stop: Stop = { attempt, keep, until: Date.now() + LONGEST_MS };
    change(stops => [...stops, stop]);
    await deliver(stop, onTrouble);
}
/** Its person goes on with the search after all, so an unconfirmed stop isn't sent again. */
export function withdrawStop(attempt: string) {
    for (const stop of waiting) if (stop.attempt === attempt) stop.until = 0;
    change(stops => stops.filter(stop => stop.attempt !== attempt));
}
/** Stops the server never confirmed, from before this page was opened. */
export function finishStops() {
    for (const stop of read<Stop[]>(local, stopsKey) ?? []) if (stop.until > Date.now() && ![...waiting].some(item => same(item, stop))) void deliver(stop);
}
