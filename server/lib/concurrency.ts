// Runs async jobs with at most `max` in flight; the rest wait in line.
export function createLimiter(max: number) {
    let active = 0;
    const waiting: { resume: () => void; priority: number }[] = [];

    return async function limit<T>(job: () => Promise<T>, priority = 0): Promise<T> {
        if (active < max) {
            active += 1;
        } else {
            // A finishing job hands its slot straight to the next in line.
            await new Promise<void>((resume) => waiting.push({ resume, priority }));
        }

        try {
            return await job();
        } finally {
            // Equal priorities retain arrival order. Live-listing work can
            // move ahead of historical evidence without exceeding the ceiling.
            const nextIndex = waiting.reduce((best, item, index) => item.priority > waiting[best].priority ? index : best, 0);
            const next = waiting.splice(nextIndex, 1)[0];

            if (next) next.resume();
            else active -= 1;
        }
    };
}

/** Shares `max` units of something, such as memory for photos, among jobs that each need several.
 * First come, first served, so a job that needs a lot is never passed over for good. */
export function createRoom(max: number) {
    let used = 0;
    const waiting: { units: number; start: () => void }[] = [];
    const next = () => { while (waiting.length && used + waiting[0]!.units <= max) { const job = waiting.shift()!; used += job.units; job.start(); } };
    return async function hold<T>(units: number, job: () => Promise<T>): Promise<T> {
        const share = Math.max(1, Math.min(max, units));
        await new Promise<void>(start => { waiting.push({ units: share, start }); next(); });
        try { return await job(); }
        finally { used -= share; next(); }
    };
}
