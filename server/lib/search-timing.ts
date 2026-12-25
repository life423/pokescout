import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import type { SearchRunEvent } from "../../shared/search-pipeline.ts";
import { trackSharedWork } from "./shared-work.ts";

// Where a search's time goes. Steps overlap (many copies are checked at once),
// so their totals exceed the clock; the milestones and phases are clock time.
export type TimedStep = "admission" | "review" | "photos" | "slot" | "count" | "reserve" | "provider" | "settle";
export interface StepTime { count: number; p50: number; p95: number; total: number }
export interface SearchTiming {
    totalMs: number;
    firstListingsMs: number | null;
    firstCheckMs: number | null;
    firstPickMs: number | null;
    /** Clock time in each phase, in the order the phases first began. */
    phases: Record<string, number>;
    steps: Partial<Record<TimedStep, StepTime>>;
    /** CPU this process used, and how long its event loop was held up. Other work in the process counts too. */
    cpuMs: number;
    lagP50Ms: number;
    lagP95Ms: number;
}

/** What a search paid OpenAI, by the kind of call and by the copy each call looked at. */
export interface SearchSpend { byCall: Record<string, { calls: number; usd: number }>; byListing: Map<string, number> }
interface Clock { steps: Map<TimedStep, number[]>; spend: SearchSpend; bookings: Set<Promise<void>> }

const running = new Map<string, Clock>();

/** Add one duration to a search that is being timed. Work outside a timed search is ignored. */
export function recordStep(searchId: string | undefined, step: TimedStep, ms: number): void {
    const steps = searchId ? running.get(searchId)?.steps : undefined;
    if (!steps || !Number.isFinite(ms) || ms < 0) return;
    const times = steps.get(step);
    if (times) times.push(ms); else steps.set(step, [ms]);
}
/** Add one settled charge. An unread receipt is booked at its held amount, as the spending ledger does. */
export function recordSpend(searchId: string | undefined, call: string, listingId: string | undefined, usd: number | null): void {
    const spend = searchId ? running.get(searchId)?.spend : undefined;
    if (!spend || usd === null || !Number.isFinite(usd) || usd < 0) return;
    const entry = spend.byCall[call] ??= { calls: 0, usd: 0 };
    entry.calls++; entry.usd = roundUsd(entry.usd + usd);
    if (listingId) spend.byListing.set(listingId, roundUsd((spend.byListing.get(listingId) ?? 0) + usd));
}
/** Books a finished call's cost. A timed search goes on meanwhile and waits for all of them once, in `costsBooked`; anyone else waits here. */
export async function settleBeside(searchId: string | undefined, booking: Promise<void>): Promise<void> {
    const bookings = searchId ? running.get(searchId)?.bookings : undefined;
    if (!bookings) return booking;
    const tracked = trackSharedWork(booking).finally(() => { bookings.delete(tracked); });
    bookings.add(tracked);
}
/** Resolves when every cost of a timed search is on the books. */
export async function costsBooked(searchId: string): Promise<void> {
    const bookings = running.get(searchId)?.bookings;
    while (bookings?.size) await Promise.allSettled([...bookings]);
}
export const roundUsd = (usd: number) => Math.round(usd * 1e9) / 1e9;
export async function timeStep<T>(searchId: string | undefined, step: TimedStep, work: () => Promise<T>): Promise<T> {
    const started = performance.now();
    try { return await work(); }
    finally { recordStep(searchId, step, performance.now() - started); }
}

function summarize(times: number[]): StepTime {
    const sorted = [...times].sort((a, b) => a - b);
    return { count: sorted.length, p50: Math.round(sorted[Math.floor(sorted.length / 2)]!),
        p95: Math.round(sorted[Math.floor(sorted.length * 0.95)]!), total: Math.round(sorted.reduce((sum, ms) => sum + ms, 0)) };
}

/** Clock milestones, read from the events a run already streams. */
export function eventTiming(events: readonly SearchRunEvent[], times: readonly number[], totalMs: number) {
    const at = (match: (event: SearchRunEvent) => boolean) => {
        const index = events.findIndex(match);
        return index < 0 ? null : times[index] ?? null;
    };
    const phases: Record<string, number> = {};
    let phase: string | undefined, since = 0;
    const close = (now: number) => { if (phase) phases[phase] = (phases[phase] ?? 0) + Math.max(0, now - since); };
    events.forEach((event, index) => {
        if (event.type !== "phase") return;
        const now = times[index] ?? since;
        close(now);
        phase = event.phase; since = now;
    });
    close(totalMs);
    return { firstListingsMs: at(event => event.type === "batch"), firstCheckMs: at(event => event.type === "reviewed"),
        firstPickMs: at(event => event.type === "preview" && !!event.evaluation?.recommendations.length ||
            event.type === "outcome" && !!event.outcome.evaluation?.recommendations.length), phases };
}

/** Time one run. Call the returned function once, when the run ends. */
export function startSearchTiming(searchId: string): (events: readonly SearchRunEvent[], times: readonly number[]) => { timing: SearchTiming; spend: SearchSpend } {
    const steps = new Map<TimedStep, number[]>(), spend: SearchSpend = { byCall: {}, byListing: new Map() };
    const clock: Clock = { steps, spend, bookings: new Set() };
    running.set(searchId, clock);
    const started = performance.now(), cpu = process.cpuUsage();
    const lag = monitorEventLoopDelay({ resolution: 20 });
    lag.enable();
    return (events, times) => {
        lag.disable();
        if (running.get(searchId) === clock) running.delete(searchId);
        const used = process.cpuUsage(cpu), totalMs = Math.round(performance.now() - started);
        const held = (percentile: number) => lag.count ? Math.round(lag.percentile(percentile) / 1e6) : 0;
        return { spend, timing: { totalMs, ...eventTiming(events, times, totalMs),
            steps: Object.fromEntries([...steps].map(([step, values]) => [step, summarize(values)])),
            cpuMs: Math.round((used.user + used.system) / 1000), lagP50Ms: held(50), lagP95Ms: held(95) } };
    };
}
