/** FIFO admission for this server's structured AI requests; accepted work keeps its slot until saved. */
export function createAiConcurrency(limit: number) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error("Invalid AI concurrency limit.");
    let active = 0;
    const waiting: { start: () => void; reject: (reason: unknown) => void; signal?: AbortSignal; abort: () => void }[] = [];
    async function acquire(signal?: AbortSignal) {
        signal?.throwIfAborted();
        if (active < limit) { active++; return; }
        await new Promise<void>((resolve, reject) => {
            const entry = { start: resolve, reject, signal, abort: () => {
                const index = waiting.indexOf(entry);
                if (index >= 0) waiting.splice(index, 1);
                reject(signal!.reason);
            } };
            waiting.push(entry);
            signal?.addEventListener("abort", entry.abort, { once: true });
        });
    }
    function release() {
        active--;
        while (waiting.length) {
            const next = waiting.shift()!;
            next.signal?.removeEventListener("abort", next.abort);
            if (next.signal?.aborted) { next.reject(next.signal.reason); continue; }
            active++; next.start(); break;
        }
    }
    return async <T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
        await acquire(signal);
        try { signal?.throwIfAborted(); return await work(); }
        finally { release(); }
    };
}

/** OpenAI allows this account 10,000 requests and 10M tokens a minute, so a
 * server-run search can keep many reviews in flight. POKESCOUT_AI_CONCURRENCY overrides it. */
export const AI_CONCURRENCY = Math.max(1, Math.floor(Number(process.env.POKESCOUT_AI_CONCURRENCY) || 128));
export const withStructuredAiSlot = createAiConcurrency(AI_CONCURRENCY);
