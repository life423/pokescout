import type { MoversSnapshot } from "../../shared/movers/types.ts";
import { rankMovers } from "./rank.ts";
import { maxRequestsFromEnv, scanJustTcg, type ScanOptions, type ScanStop } from "./scan.ts";
import { createMoversStore, type MoversStore } from "./store.ts";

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

export interface RunResult { saved: boolean; stop: ScanStop; requestsUsed: number; cards: number }

/** One scan: rank and save only when the cursor reached the end. */
export async function runMoversScan(options: Omit<ScanOptions, "key"> & { key?: string; store: MoversStore; now?: () => Date }): Promise<RunResult> {
    const { store, now = () => new Date(), ...scan } = options;
    const result = await scanJustTcg({ ...scan, key: options.key ?? moversKey() });
    if (!result.complete) return { saved: false, stop: result.stop, requestsUsed: result.requestsUsed, cards: result.cards.length };
    const snapshot: MoversSnapshot = { version: 1, generatedAt: now().toISOString(), source: "justtcg", lists: rankMovers(result.cards), requestsUsed: result.requestsUsed };
    await store.save(snapshot);
    return { saved: true, stop: result.stop, requestsUsed: result.requestsUsed, cards: result.cards.length };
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
    const run = options.run ?? (() => runMoversScan({ store, now, key: moversKey(env), maxRequests: maxRequestsFromEnv(env.MOVERS_MAX_REQUESTS) }));
    let attemptedDay: string | null = null;
    let running: Promise<void> | null = null;
    let everSaved = false;

    async function check(): Promise<void> {
        if (running) return running;
        const time = now();
        const today = centralDay(time);
        if (attemptedDay === today) return;
        // Before the run hour, only a first-ever snapshot is worth a scan.
        const early = centralHour(time) < hour;
        if (early && everSaved) return;
        running = (async () => {
            try {
                const latest = await store.load().catch(() => null);
                if (latest) everSaved = true;
                if (latest && (early || centralDay(new Date(latest.generatedAt)) === today)) { if (!early) attemptedDay = today; return; }
                attemptedDay = today;
                const result = await run();
                if (result.saved) everSaved = true;
                if (result.saved) log.info(`Movers: saved today's snapshot (${result.cards} cards, ${result.requestsUsed} requests).`);
                else log.warn(`Movers: scan stopped early (${result.stop}) after ${result.requestsUsed} requests; keeping the last snapshot.`);
            } catch (error) {
                log.warn("Movers: scan failed; keeping the last snapshot.", error instanceof Error ? error.message : "");
            } finally { running = null; }
        })();
        return running;
    }

    const timer = setInterval(() => { void check(); }, options.checkEveryMs ?? 10 * 60_000);
    timer.unref?.();
    void check();
    return { stop: () => clearInterval(timer), check };
}
