import { trainingSnapshots } from "../db/predictions.ts";
import { readCache, writeCache } from "../lib/cache.ts";
import { fitLearned, type LearnedFit } from "../../shared/auctions/learned.ts";
import { settledRows, type AuctionSnapshot } from "./snapshots.ts";

// The learned model in use (shared/auctions/learned.ts): refit at most once a day from every settled snapshot, saved through the
// app cache so each server instance doesn't refit on its own, and kept in memory between searches.
// A search only ever reads it; a failed refit leaves the plain method in place.

export const LEARNED_KEY = "auction-learned:v2";
export const REFIT_HOURS = 24;
const MEMORY_MINUTES = 10;

interface SavedFit { version: 1; fittedAt: string; fit: LearnedFit }
export interface LearnedDeps {
    snapshots(): Promise<AuctionSnapshot[]>;
    read(): Promise<SavedFit | null>;
    write(value: SavedFit): Promise<void>;
    now(): Date;
}
const LIVE: LearnedDeps = {
    snapshots: () => trainingSnapshots(),
    read: () => readCache<SavedFit>(LEARNED_KEY, Infinity),
    write: value => writeCache(LEARNED_KEY, value),
    now: () => new Date(),
};

export function createLearnedModel(overrides: Partial<LearnedDeps> = {}) {
    const deps = { ...LIVE, ...overrides };
    let memo: { at: number; fit: LearnedFit } | null = null;
    let running: Promise<LearnedFit> | null = null;
    async function load(): Promise<LearnedFit> {
        const now = deps.now();
        const saved = await deps.read();
        if (saved && now.getTime() - Date.parse(saved.fittedAt) < REFIT_HOURS * 3_600_000) return saved.fit;
        const fit = fitLearned(settledRows(await deps.snapshots()));
        await deps.write({ version: 1, fittedAt: now.toISOString(), fit });
        return fit;
    }
    return {
        /** The current fit (refit if a day old). Concurrent searches share one refit. */
        async current(): Promise<LearnedFit> {
            const now = deps.now().getTime();
            if (memo && now - memo.at < MEMORY_MINUTES * 60_000) return memo.fit;
            running ??= load().finally(() => { running = null; });
            const fit = await running;
            memo = { at: now, fit };
            return fit;
        },
    };
}
export const learnedModel = createLearnedModel();
