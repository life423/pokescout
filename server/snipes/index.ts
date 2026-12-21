import type { SniperJob } from "../../shared/sniper.ts";
import { createSnipeGroups, enforceWinLimits } from "./groups.ts";
import { createSnipeOutcomes, type BiddingResult } from "./outcomes.ts";
import { snipeRoutes } from "./routes.ts";

/**
 * Groups, results and win limits on top of the auction scheduler.
 * The app mounts `router` at /api/snipes, calls `start()` after the scheduler starts and `stop()` on shutdown.
 */
export function createSnipes({ scheduler, readBidding }: {
    scheduler: { list(): Promise<SniperJob[]>; cancel(id: string): Promise<unknown> };
    readBidding: (itemId: string, buyerId: string, signal: AbortSignal) => Promise<BiddingResult>;
}) {
    const jobs = () => scheduler.list();
    const groups = createSnipeGroups({ jobs });
    async function enforce() {
        const [saved, list, results] = await Promise.all([groups.list(), jobs(), outcomes.list()]);
        const won = new Set(results.filter(entry => entry.outcome === "WON").map(entry => entry.jobId));
        return enforceWinLimits({ groups: saved, jobs: list, wins: id => won.has(id), cancel: id => scheduler.cancel(id) });
    }
    const outcomes = createSnipeOutcomes({
        jobs,
        readBidding: (job, signal) => {
            if (!job.quote.buyerConnectionId) return Promise.reject(new Error("No sandbox buyer on this snipe."));
            return readBidding(job.quote.itemId, job.quote.buyerConnectionId, signal);
        },
        onOutcome: async record => { if (record.outcome === "WON") await enforce(); },
    });
    const router = snipeRoutes({ groups, outcomes, jobs, changed: async () => { await enforce(); outcomes.poke(); } });
    return { router, start: () => outcomes.start(), stop: () => outcomes.stop(), poke: () => outcomes.poke() };
}
