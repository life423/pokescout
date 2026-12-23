import { randomUUID } from "node:crypto";
import type { FlipMarket } from "../../shared/calculators/market.ts";
import { startFlips, type FlipSearch } from "./run.ts";

// Finished searches, kept for a few minutes: a refresh or Back shows the same answer instead of reading eBay again,
// and "price more cards" carries on from it. Kept in memory only, so a restart just searches again.

export const KEEP_SEARCH_MS = 10 * 60_000;
const KEEP_SEARCHES = 10;
/** Time for new work; what's under way after it gets the rest of the request's time to finish and be saved. */
export const WORK_MS = 100_000;

interface Saved { search: FlipSearch; market: FlipMarket; at: number; running?: Promise<FlipMarket> }
export interface FlipRequest {
    /** Search again even when a saved answer is recent. */
    fresh?: boolean;
    /** Price the next few cards of the saved search. */
    more?: boolean;
}
export interface FlipSignals {
    /** Aborts when the person leaves or the request's time is up. */
    asked: AbortSignal;
    /** Aborts only when the time is up or the server stops. */
    server: AbortSignal;
}

export function createFlipSearches({ start = startFlips, now = Date.now, workMs = WORK_MS }: { start?: typeof startFlips; now?: () => number; workMs?: number } = {}) {
    const searches = new Map<string, Saved>();
    async function begin(key: string, query: string, asked: AbortSignal, soon: AbortSignal): Promise<Saved> {
        const search = await start(query, randomUUID(), asked, { soon }), saved: Saved = { search, market: search.market, at: now() };
        searches.delete(key);
        searches.set(key, saved);
        for (const old of [...searches.keys()].slice(0, -KEEP_SEARCHES)) searches.delete(old);
        return saved;
    }
    return async function find(query: string, { asked, server }: FlipSignals, { fresh = false, more = false }: FlipRequest = {}): Promise<FlipMarket> {
        const key = query.toLowerCase(), soon = AbortSignal.timeout(workMs);
        for (const [name, { at, running }] of searches) if (!running && now() - at >= KEEP_SEARCH_MS) searches.delete(name);
        const saved = fresh ? undefined : searches.get(key);
        const current = saved ?? await begin(key, query, asked, soon);
        if (!more || !current.market.coverage) return current.market;
        // Asked twice, it runs once. It's paid work someone asked for, so it finishes and is saved even if they leave.
        return current.running ??= current.search.more(randomUUID(), server, soon)
            .then(market => { current.at = now(); return current.market = market; })
            .finally(() => { delete current.running; });
    };
}
