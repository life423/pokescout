import { randomUUID } from "node:crypto";
import type { FlipMarket } from "../../shared/calculators/market.ts";
import { auctionBatch, type FlipCondition } from "../../shared/flips.ts";
import { startEndingAuctions } from "./ending.ts";
import { startFlips, type FlipSearch, type OnProgress } from "./run.ts";

// Finished searches, kept for a few minutes: a refresh or Back shows the same answer instead of reading eBay again,
// and "price more cards" carries on from it. Kept in memory only, so a restart just searches again.

export const KEEP_SEARCH_MS = 10 * 60_000;
const KEEP_SEARCHES = 10;
/** Time for new work; what's under way after it gets the rest of the request's time to finish and be saved. */
export const WORK_MS = 100_000;

/** Which search an answer came from, for the person's history. */
export interface FlipSource { id: string; sellers: ReadonlyMap<string, string> }
const sources = new WeakMap<FlipMarket, FlipSource>();
export const flipSource = (market: FlipMarket) => sources.get(market);

interface Saved { id: string; search: FlipSearch; market: FlipMarket; at: number; running?: Promise<FlipMarket> }
export interface FlipRequest {
    /** Search again even when a saved answer is recent. */
    fresh?: boolean;
    /** Price the next few cards of the saved search. */
    more?: boolean;
    /** What to price and check first. Not part of what's saved: every answer holds every condition. */
    conditions?: readonly FlipCondition[];
    onProgress?: OnProgress;
}
export interface FlipSignals {
    /** Aborts when the person leaves or the request's time is up. */
    asked: AbortSignal;
    /** Aborts only when the time is up or the server stops. */
    server: AbortSignal;
    /** Aborts when the person asks to stop here and keep what was found. */
    stop?: AbortSignal;
}

const startSearch: typeof startFlips = (query, ...rest) => (auctionBatch(query) === null ? startFlips : startEndingAuctions)(query, ...rest);

export function createFlipSearches({ start = startSearch, now = Date.now, workMs = WORK_MS }: { start?: typeof startFlips; now?: () => number; workMs?: number } = {}) {
    const searches = new Map<string, Saved>();
    async function begin(key: string, query: string, asked: AbortSignal, soon: AbortSignal, { onProgress, conditions }: FlipRequest): Promise<Saved> {
        const id = randomUUID(), search = await start(query, id, asked, { soon, onProgress, conditions }), saved: Saved = { id, search, market: search.market, at: now() };
        sources.set(saved.market, { id, sellers: search.sellers });
        searches.delete(key);
        searches.set(key, saved);
        for (const old of [...searches.keys()].slice(0, -KEEP_SEARCHES)) searches.delete(old);
        return saved;
    }
    return async function find(query: string, { asked, server, stop }: FlipSignals, { fresh = false, more = false, onProgress, conditions = [] }: FlipRequest = {}): Promise<FlipMarket> {
        const key = query.toLowerCase(), time = AbortSignal.timeout(workMs), soon = stop ? AbortSignal.any([time, stop]) : time;
        for (const [name, { at, running }] of searches) if (!running && now() - at >= KEEP_SEARCH_MS) searches.delete(name);
        const saved = fresh ? undefined : searches.get(key);
        const current = saved ?? await begin(key, query, asked, soon, { onProgress, conditions });
        if (!more || !current.market.coverage) return current.market;
        // Asked twice, it runs once. It's paid work someone asked for, so it finishes and is saved even if they leave.
        return current.running ??= current.search.more(randomUUID(), server, soon, onProgress, conditions)
            .then(market => { current.at = now(); sources.set(market, { id: current.id, sellers: current.search.sellers }); return current.market = market; })
            .finally(() => { delete current.running; });
    };
}
