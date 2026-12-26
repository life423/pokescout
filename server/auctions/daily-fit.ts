import { readCache, writeCache } from "../lib/cache.ts";

// Something worked out at most once a day from saved sales or forecasts (learned-model.ts, closing-share.ts). It is saved
// through the app cache so each server instance doesn't work it out on its own, and kept in memory between searches.
// When a new one can't be made (a failure, or nothing to read, which is also what an unavailable database looks like)
// the last good one stays in use for up to KEEP_DAYS and nothing is saved over it; after that the fallback applies.
// One dated in the future, or with no readable date, has no known age and is never used.

export const REFIT_HOURS = 24;
const MEMORY_MINUTES = 10;
export const KEEP_DAYS = 7;

export interface SavedFit<T> { version: 1; fittedAt: string; fit: T }
export interface DailyFitDeps<T> {
    /** A new one, or null when there is nothing to work from. */
    make(): Promise<T | null>;
    read(): Promise<SavedFit<T> | null>;
    write(value: SavedFit<T>): Promise<void>;
    now(): Date;
}
export const fitStore = <T>(key: string) => ({
    read: () => readCache<SavedFit<T>>(key, Infinity),
    write: (value: SavedFit<T>) => writeCache(key, value),
    now: () => new Date(),
});

/** `background`: a search gets the last good one at once while the day's new one is made for the next. */
export function createDailyFit<T>(deps: DailyFitDeps<T>, fallback: () => T, { background = false } = {}) {
    interface Loaded { fit: T; /** When a saved one stops being usable; null for the fallback. */ expires: number | null }
    let memo: Loaded & { at: number } | null = null;
    let running: Promise<Loaded> | null = null;
    let making: Promise<Loaded | null> | null = null;
    const age = (saved: SavedFit<T>, now: number) => now - Date.parse(saved.fittedAt);
    const loaded = (saved: SavedFit<T>): Loaded => ({ fit: saved.fit, expires: Date.parse(saved.fittedAt) + KEEP_DAYS * 86_400_000 });
    async function make(now: Date): Promise<Loaded | null> {
        const fit = await deps.make().catch(() => null);
        if (fit === null) return null;
        const fresh: SavedFit<T> = { version: 1, fittedAt: now.toISOString(), fit };
        await deps.write(fresh);
        return loaded(fresh);
    }
    async function load(): Promise<Loaded> {
        const now = deps.now();
        const read = await deps.read();
        const saved = read && age(read, now.getTime()) >= 0 ? read : null;
        if (saved && age(saved, now.getTime()) < REFIT_HOURS * 3_600_000) return loaded(saved);
        const kept = saved && age(saved, now.getTime()) < KEEP_DAYS * 86_400_000 ? loaded(saved) : null;
        const next = making ??= make(now).finally(() => { making = null; });
        if (kept && background) {
            void next.then(made => { if (made) memo = { at: deps.now().getTime(), ...made }; }).catch(() => {});
            return kept;
        }
        return await next ?? kept ?? { fit: fallback(), expires: null };
    }
    return {
        /** The current one (made again if a day old). Concurrent searches share the work. */
        async current(): Promise<T> {
            const usable = (loaded: Loaded) => loaded.expires === null || deps.now().getTime() < loaded.expires;
            const now = deps.now().getTime();
            // The kept one can pass its last day while it is in memory, or while it is being loaded.
            if (memo && now >= memo.at && now - memo.at < MEMORY_MINUTES * 60_000 && usable(memo)) return memo.fit;
            for (let attempt = 0; attempt < 2; attempt++) {
                running ??= load().finally(() => { running = null; });
                const result = await running;
                if (!usable(result)) continue;
                memo = { at: deps.now().getTime(), ...result };
                return result.fit;
            }
            return fallback();
        },
    };
}
