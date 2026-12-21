import { readCache, writeCache } from "../lib/cache.ts";
import { fitEndgame, type EndgameFit } from "../../shared/auctions/endgame.ts";
import { settledObservations, snapshotLog, type AuctionSnapshot } from "./snapshots.ts";

// The end-game model in use: refit at most once a day from every settled snapshot, saved through the
// app cache so each server instance doesn't refit on its own, and kept in memory between searches.
// A search only ever reads it; a failed refit leaves the plain method in place.

export const ENDGAME_KEY = "auction-endgame:v1";
export const REFIT_HOURS = 24;
const MEMORY_MINUTES = 10;

interface SavedFit { version: 1; fittedAt: string; fit: EndgameFit }
export interface EndgameDeps {
    snapshots(): Promise<AuctionSnapshot[]>;
    read(): Promise<SavedFit | null>;
    write(value: SavedFit): Promise<void>;
    now(): Date;
}
const LIVE: EndgameDeps = {
    snapshots: () => snapshotLog.all(),
    read: () => readCache<SavedFit>(ENDGAME_KEY, Infinity),
    write: value => writeCache(ENDGAME_KEY, value),
    now: () => new Date(),
};

export function createEndgameModel(overrides: Partial<EndgameDeps> = {}) {
    const deps = { ...LIVE, ...overrides };
    let memo: { at: number; fit: EndgameFit } | null = null;
    let running: Promise<EndgameFit> | null = null;
    async function load(): Promise<EndgameFit> {
        const now = deps.now();
        const saved = await deps.read();
        if (saved && now.getTime() - Date.parse(saved.fittedAt) < REFIT_HOURS * 3_600_000) return saved.fit;
        const fit = fitEndgame(settledObservations(await deps.snapshots()));
        await deps.write({ version: 1, fittedAt: now.toISOString(), fit });
        return fit;
    }
    return {
        /** The current fit (refit if a day old). Concurrent searches share one refit. */
        async current(): Promise<EndgameFit> {
            const now = deps.now().getTime();
            if (memo && now - memo.at < MEMORY_MINUTES * 60_000) return memo.fit;
            running ??= load().finally(() => { running = null; });
            const fit = await running;
            memo = { at: now, fit };
            return fit;
        },
    };
}
export const endgameModel = createEndgameModel();
