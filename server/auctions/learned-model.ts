import { trainingSnapshots } from "../db/predictions.ts";
import { readCache, writeCache } from "../lib/cache.ts";
import { fitLearned, type LearnedFit } from "../../shared/auctions/learned.ts";
import { settledRows, type AuctionSnapshot } from "./snapshots.ts";

// The learned model in use (shared/auctions/learned.ts): refit at most once a day from every settled snapshot, saved through the
// app cache so each server instance doesn't refit on its own, and kept in memory between searches.
// A search only ever reads it. When the snapshots can't be read (a failure, or none returned, which is also
// what an unavailable database looks like) the last good fit stays in use for up to KEEP_DAYS and nothing is
// saved over it; with no fit to keep, the plain method applies. A fit dated in the future, or with no readable
// date, has no known age and is never used.

export const LEARNED_KEY = "auction-learned:v3";
export const REFIT_HOURS = 24;
const MEMORY_MINUTES = 10;
export const KEEP_DAYS = 7;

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
    interface Loaded { fit: LearnedFit; /** When a saved fit stops being usable; null for the plain method. */ expires: number | null }
    let memo: Loaded & { at: number } | null = null;
    let running: Promise<Loaded> | null = null;
    const age = (saved: SavedFit, now: number) => now - Date.parse(saved.fittedAt);
    const loaded = (saved: SavedFit): Loaded => ({ fit: saved.fit, expires: Date.parse(saved.fittedAt) + KEEP_DAYS * 86_400_000 });
    async function load(): Promise<Loaded> {
        const now = deps.now();
        const read = await deps.read();
        const saved = read && age(read, now.getTime()) >= 0 ? read : null;
        if (saved && age(saved, now.getTime()) < REFIT_HOURS * 3_600_000) return loaded(saved);
        const snapshots = await deps.snapshots().catch(() => []);
        if (!snapshots.length) {
            return saved && age(saved, now.getTime()) < KEEP_DAYS * 86_400_000 ? loaded(saved) : { fit: fitLearned([]), expires: null };
        }
        const fresh: SavedFit = { version: 1, fittedAt: now.toISOString(), fit: fitLearned(settledRows(snapshots)) };
        await deps.write(fresh);
        return loaded(fresh);
    }
    return {
        /** The current fit (refit if a day old). Concurrent searches share one refit. */
        async current(): Promise<LearnedFit> {
            const usable = (loaded: Loaded) => loaded.expires === null || deps.now().getTime() < loaded.expires;
            const now = deps.now().getTime();
            // The kept fit can pass its last day while it is in memory, or while it is being loaded.
            if (memo && now >= memo.at && now - memo.at < MEMORY_MINUTES * 60_000 && usable(memo)) return memo.fit;
            for (let attempt = 0; attempt < 2; attempt++) {
                running ??= load().finally(() => { running = null; });
                const result = await running;
                if (!usable(result)) continue;
                memo = { at: deps.now().getTime(), ...result };
                return result.fit;
            }
            return fitLearned([]);
        },
    };
}
export const learnedModel = createLearnedModel();
