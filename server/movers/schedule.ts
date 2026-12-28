import type { MoversSnapshot } from "../../shared/movers/types.ts";
import { mixedLists } from "./mixed.ts";
import { createMarketArchive, type MarketArchive } from "./archive.ts";
import { candidates, conditionLists, rankMovers, weekCountsLow } from "./rank.ts";
import { createHistoryStore, marketDay, recordDay, withHistory, type HistoryStore } from "./history.ts";
import { maxRequestsFromEnv, scanJustTcg, type ScanOptions, type ScanStop } from "./scan.ts";
import { createPopularStore, mostPopular, type PopularStore } from "./popular.ts";
import { keepScanRows } from "./scan-rows.ts";
import { createMoversStore, type MoversStore } from "./store.ts";
import { imageCountsText, missingImages, resolveMoverImages, type ImageCache, type ImageLookup, type ImageRunCounts } from "./images.ts";

const ZONE = "America/Chicago";
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const hourFormat = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, hour: "numeric", hourCycle: "h23" });
export const centralDay = (time: Date) => dayFormat.format(time);
export const centralHour = (time: Date) => Number(hourFormat.format(time)) % 24;

export function runHourFromEnv(value = process.env.MOVERS_RUN_HOUR_CT): number {
    const parsed = Number(value);
    return value !== undefined && value !== "" && Number.isInteger(parsed) && parsed >= 0 && parsed <= 23 ? parsed : 7;
}

/** The movers job's key: MOVERS_JUSTTCG_API_KEY, else the shared JUSTTCG_API_KEY. */
export function moversKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
    return env.MOVERS_JUSTTCG_API_KEY?.trim() || env.JUSTTCG_API_KEY?.trim() || undefined;
}

export interface RunResult { saved: boolean; stop: ScanStop; requestsUsed: number; cards: number; images?: ImageRunCounts }
export interface ImageOptions { cache?: ImageCache; lookup?: ImageLookup; label?: PhotoLabel; backup?: BackupLookup | null }
import type { PhotoLabel } from "../search/catalog/catalog-photo-edition.ts";
import type { BackupLookup } from "./tcgdex-images.ts";

/** Adds card pictures; a failure keeps the snapshot as it is. */
async function withImages(snapshot: MoversSnapshot, images: ImageOptions | undefined, now: () => Date) {
    try { return await resolveMoverImages(snapshot, { ...images, now }); }
    catch { return { snapshot, counts: undefined, changed: false }; }
}

/** One scan: rank and save only when the cursor reached the end. */
export async function runMoversScan(options: Omit<ScanOptions, "key"> & { key?: string; store: MoversStore; now?: () => Date; images?: ImageOptions; history?: HistoryStore; popular?: PopularStore; archive?: MarketArchive; keep?: typeof keepScanRows }): Promise<RunResult> {
    const { store, now = () => new Date(), images, history: historyStore = createHistoryStore(), popular = createPopularStore(), archive = createMarketArchive(), keep = keepScanRows, ...scan } = options;
    const result = await scanJustTcg({ ...scan, key: options.key ?? moversKey() });
    if (!result.complete) return { saved: false, stop: result.stop, requestsUsed: result.requestsUsed, cards: result.cards.length };
    const pool = candidates(result.cards);
    const time = now();
    // The whole scan, before the lists and the 31-day price line drop most of it.
    // A failure still saves the lists, but it's logged: that day's sales counts can't be had again.
    const day = centralDay(time);
    try { console.info("movers-archive", JSON.stringify({ day, ...await archive.save(day, result.cards) })); }
    catch (error) { console.error("movers-archive failed", { day, error: error instanceof Error ? error.message : "unknown" }); }
    let ranked: MoversSnapshot = { version: 1, generatedAt: time.toISOString(), source: "justtcg", lists: rankMovers(result.cards, undefined, pool), mixedLists: mixedLists(result.cards), conditionLists: conditionLists(result.cards), requestsUsed: result.requestsUsed };
    if (weekCountsLow(pool)) console.warn("movers: 7-day sales counts are low; this scan's lists use 30-day sales", { day });
    // The price line for card details; a history failure still saves the lists.
    try {
        const today = centralDay(time);
        const history = recordDay(await historyStore.load(), today, pool);
        await historyStore.save(history);
        ranked = { ...withHistory(ranked, history, today), market: marketDay(history, today) };
    } catch { /* the details panel hides its chart until the next scan */ }
    // Flip searches start from the busiest cards; without a new list they keep the last one.
    await popular.save(mostPopular(pool.map(({ base }) => base))).catch(() => {});
    const pictured = await withImages(ranked, images, now);
    await store.save(pictured.snapshot);
    // Last, so a slow or missing database holds up nothing.
    await keep(day);
    return { saved: true, stop: result.stop, requestsUsed: result.requestsUsed, cards: result.cards.length, images: pictured.counts };
}

/** Boot-time fill: pictures for a saved snapshot, no JustTCG calls. Saves only when a row changed. */
export async function backfillMoverImages(store: MoversStore, options: { images?: ImageOptions; now?: () => Date } = {}): Promise<ImageRunCounts | null> {
    const latest = await store.load();
    if (!latest || !missingImages(latest)) return null;
    const result = await withImages(latest, options.images, options.now ?? (() => new Date()));
    if (result.changed) await store.save(result.snapshot);
    return result.counts ?? null;
}

export interface ScheduleOptions {
    env?: NodeJS.ProcessEnv;
    store?: MoversStore;
    now?: () => Date;
    /** Defaults to runMoversScan with the env key and cap. */
    run?: () => Promise<RunResult>;
    /** How often to check the clock. */
    checkEveryMs?: number;
    log?: Pick<Console, "info" | "warn">;
    /** Defaults to the PKMNPrices lookup and images.json next to the snapshot. */
    images?: ImageOptions;
    /** How soon a failed picture fill is tried again. */
    retryMs?: number;
}
export interface MoversSchedule { stop(): void; /** Runs one check now; resolves when any run it started ends. */ check(): Promise<void> }

/**
 * Once a day at MOVERS_RUN_HOUR_CT (America/Chicago), scan unless today's
 * snapshot exists. With no snapshot at all (first boot), scan right away. One attempt per day: a failed run waits for tomorrow and the
 * last good snapshot stays served. A no-op unless MOVERS_ENABLED=true.
 */
export function startMoversSchedule(options: ScheduleOptions = {}): MoversSchedule {
    const env = options.env ?? process.env;
    const log = options.log ?? console;
    if (env.MOVERS_ENABLED !== "true") return { stop() {}, async check() {} };
    const store = options.store ?? createMoversStore();
    const now = options.now ?? (() => new Date());
    const hour = runHourFromEnv(env.MOVERS_RUN_HOUR_CT);
    const run = options.run ?? (() => runMoversScan({ store, now, key: moversKey(env), maxRequests: maxRequestsFromEnv(env.MOVERS_MAX_REQUESTS), images: options.images }));
    let attemptedDay: string | null = null;
    let running: Promise<void> | null = null;
    let everSaved = false;
    let backfilled = false;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;

    /** Fill pictures the saved lists lack (no JustTCG calls). Done once a run has no failures; a
     * fresh revision may not own spending yet, so a failed fill is tried again at the next check. */
    async function fillImages(): Promise<void> {
        const counts = await backfillMoverImages(store, { images: options.images, now }).catch(() => undefined);
        if (counts) log.info(`Movers images: ${imageCountsText(counts)}`);
        backfilled = counts === null || (counts !== undefined && counts.failed === 0 && !counts.editionFailed);
        // A fresh revision takes the spending lease within a minute or two: try again soon.
        if (!backfilled && !stopped) { retry = setTimeout(() => { void check(); }, options.retryMs ?? 60_000); retry.unref?.(); }
    }

    async function check(): Promise<void> {
        if (running) return running;
        const time = now();
        const today = centralDay(time);
        // Before the run hour, only a first-ever snapshot is worth a scan.
        const early = centralHour(time) < hour;
        if (attemptedDay === today || (early && everSaved)) {
            if (backfilled) return;
            running = fillImages().finally(() => { running = null; });
            return running;
        }
        running = (async () => {
            try {
                const latest = await store.load();
                if (latest) everSaved = true;
                if (latest && (early || centralDay(new Date(latest.generatedAt)) === today)) {
                    if (!early) attemptedDay = today;
                    if (!backfilled) await fillImages();
                    return;
                }
                attemptedDay = today;
                const result = await run();
                if (result.saved) {
                    everSaved = true;
                    backfilled = !result.images?.failed && !result.images?.editionFailed;
                    log.info(`Movers: saved today's snapshot (${result.cards} cards, ${result.requestsUsed} requests).`);
                    if (result.images) log.info(`Movers images: ${imageCountsText(result.images)}`);
                } else log.warn(`Movers: scan stopped early (${result.stop}) after ${result.requestsUsed} requests; keeping the last snapshot.`);
            } catch (error) {
                log.warn("Movers: scan failed; keeping the last snapshot.", error instanceof Error ? error.message : "");
            } finally { running = null; }
        })();
        return running;
    }

    // Days an earlier run couldn't put in the database.
    void keepScanRows();
    const timer = setInterval(() => { void check(); }, options.checkEveryMs ?? 10 * 60_000);
    timer.unref?.();
    void check();
    return { stop: () => { stopped = true; clearInterval(timer); clearTimeout(retry); }, check };
}
