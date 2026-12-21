import path from "node:path";
import type { SniperJob } from "../../shared/sniper.ts";
import type { SnipeOutcome } from "../../shared/snipes/view.ts";
import { jsonStore } from "../lib/json-store.ts";
import { DATA_DIR } from "../lib/paths.ts";

/** What happened once the auction closed. Only a submitted sandbox bid can be WON or OUTBID. */
export type { SnipeOutcome };
export interface OutcomeRecord { jobId: string; outcome: SnipeOutcome; finalPrice: number | null; checkedAt: string }
type Outcomes = { version: 1; outcomes: OutcomeRecord[] };

/** eBay's getBidding view of one auction for the signed-in buyer, reduced to what decides the result. */
export interface BiddingResult { auctionStatus: "ACTIVE" | "ENDED" | string; highBidder: boolean | null; currentPrice: number | null }

/** Wait this long after the end before asking eBay, then retry every RETRY_MS until GIVE_UP_MS. */
export const SETTLE_MS = 5_000;
export const RETRY_MS = 30_000;
export const GIVE_UP_MS = 30 * 60_000;
export const IDLE_MS = 60_000;

const OUTCOMES: SnipeOutcome[] = ["WON", "OUTBID", "BID_TOO_LOW", "ENDED"];
function validOutcomes(value: unknown): value is Outcomes {
    const data = value as Outcomes | null;
    return !!data && data.version === 1 && Array.isArray(data.outcomes) && data.outcomes.every(entry => entry && typeof entry.jobId === "string" &&
        OUTCOMES.includes(entry.outcome) && (entry.finalPrice === null || typeof entry.finalPrice === "number") && Number.isFinite(Date.parse(entry.checkedAt)));
}

/** The bid was skipped because the price had already passed the maximum: the snipe never had a chance. */
export function skippedTooLow(job: SniperJob) {
    return job.status === "SKIPPED" && job.message === "The bid needed exceeds your maximum.";
}

/** Decide a closed auction's outcome. Returns null while eBay has not settled it yet. */
export function decideOutcome(job: SniperJob, bidding: BiddingResult | null): SnipeOutcome | null {
    if (skippedTooLow(job)) return "BID_TOO_LOW";
    if (job.mode !== "sandbox" || job.status !== "SUBMITTED") return "ENDED";
    if (!bidding || bidding.auctionStatus !== "ENDED" || bidding.highBidder === null) return null;
    return bidding.highBidder ? "WON" : "OUTBID";
}

interface Services {
    file?: string;
    now?: () => number;
    jobs: () => Promise<SniperJob[]>;
    /** Read eBay's bidding record for a submitted sandbox bid. */
    readBidding: (job: SniperJob, signal: AbortSignal) => Promise<BiddingResult>;
    /** Told each time a new outcome is saved, e.g. to enforce group win limits. */
    onOutcome?: (record: OutcomeRecord) => Promise<void> | void;
}

export function createSnipeOutcomes(services: Services) {
    const file = services.file ?? path.join(DATA_DIR, "snipe-outcomes.json");
    const now = services.now ?? Date.now;
    const store = jsonStore<Outcomes>(file, () => ({ version: 1, outcomes: [] }), validOutcomes);
    let timer: NodeJS.Timeout | undefined;
    let stopped = true;
    let shutdown = new AbortController();
    let running = false;
    let again = false;

    async function list() { return (await store.read()).outcomes; }

    /** Settle every closed auction that has no outcome yet. Returns the time of the next check, or null. */
    async function check(): Promise<number | null> {
        const [jobs, known] = await Promise.all([services.jobs(), list()]);
        const done = new Set(known.map(entry => entry.jobId));
        let next: number | null = null;
        const later = (time: number) => { next = next === null ? time : Math.min(next, time); };
        for (const job of jobs) {
            if (done.has(job.id) || job.status === "CANCELLED") continue;
            const end = Date.parse(job.quote.endTime);
            const settled = end + SETTLE_MS;
            if (job.status === "ARMED" || job.status === "SUBMITTING" || now() < settled) { later(Math.max(settled, now() + 1_000)); continue; }
            let bidding: BiddingResult | null = null;
            if (job.mode === "sandbox" && job.status === "SUBMITTED") {
                try { bidding = await services.readBidding(job, AbortSignal.any([shutdown.signal, AbortSignal.timeout(15_000)])); }
                catch { bidding = null; }
            }
            let outcome = decideOutcome(job, bidding);
            if (!outcome) {
                if (now() - end < GIVE_UP_MS) { later(now() + RETRY_MS); continue; }
                outcome = "ENDED";
            }
            const record: OutcomeRecord = { jobId: job.id, outcome, finalPrice: bidding?.currentPrice ?? null, checkedAt: new Date(now()).toISOString() };
            const saved = await store.change(data => {
                if (data.outcomes.some(entry => entry.jobId === job.id)) return false;
                data.outcomes.unshift(record);
                return true;
            });
            if (saved) await services.onOutcome?.(record);
        }
        return next;
    }

    async function loop() {
        if (stopped) return;
        if (running) { again = true; return; }
        running = true;
        let next: number | null = null;
        try {
            do { again = false; next = await check(); } while (again && !stopped);
        } catch (error) { console.error("Snipe results could not be checked.", error); next = now() + RETRY_MS; }
        finally { running = false; }
        clearTimeout(timer);
        if (stopped) return;
        // Each pass is a file read; eBay is only asked once an auction has ended.
        // Never sleep longer than IDLE_MS, so snipes scheduled for earlier auctions in the meantime are seen.
        timer = setTimeout(() => void loop(), next === null ? IDLE_MS : Math.min(IDLE_MS, Math.max(1_000, next - now())));
        timer.unref();
    }

    return {
        list,
        check,
        /** Start watching; call poke() whenever a snipe is added or changes. */
        start() { if (!stopped) return; stopped = false; shutdown = new AbortController(); void loop(); },
        poke() { if (stopped) return; clearTimeout(timer); void loop(); },
        stop() { stopped = true; clearTimeout(timer); shutdown.abort(); },
    };
}

export type SnipeOutcomes = ReturnType<typeof createSnipeOutcomes>;
