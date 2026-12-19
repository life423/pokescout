import { getBudgetContext } from "./usage-context.ts";

/** Share queued slots between searches; accepted work keeps its slot until saved. */
export function createAiConcurrency(limit: number) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error("Invalid AI concurrency limit.");
    let active = 0;
    const activeBySearch = new Map<string, number>();
    const waiting: { key: string; start: () => void; reject: (reason: unknown) => void; signal?: AbortSignal; abort: () => void }[] = [];
    const started = (key: string) => { active++; activeBySearch.set(key, (activeBySearch.get(key) ?? 0) + 1); };
    async function acquire(signal?: AbortSignal, key = "") {
        signal?.throwIfAborted();
        if (active < limit) { started(key); return; }
        await new Promise<void>((resolve, reject) => {
            const entry = { key, start: resolve, reject, signal, abort: () => {
                const index = waiting.indexOf(entry);
                if (index >= 0) waiting.splice(index, 1);
                reject(signal!.reason);
            } };
            waiting.push(entry);
            signal?.addEventListener("abort", entry.abort, { once: true });
        });
    }
    function release(key: string) {
        active--;
        const left = (activeBySearch.get(key) ?? 1) - 1;
        if (left) activeBySearch.set(key, left); else activeBySearch.delete(key);
        while (waiting.length) {
            // A search with fewer active calls gets the next free slot; ties
            // retain arrival order, including requests with no search context.
            const index = waiting.reduce((best, item, i) => (activeBySearch.get(item.key) ?? 0) < (activeBySearch.get(waiting[best]!.key) ?? 0) ? i : best, 0);
            const next = waiting.splice(index, 1)[0]!;
            next.signal?.removeEventListener("abort", next.abort);
            if (next.signal?.aborted) { next.reject(next.signal.reason); continue; }
            started(next.key); next.start(); break;
        }
    }
    return async <T>(work: () => Promise<T>, signal?: AbortSignal, key = ""): Promise<T> => {
        await acquire(signal, key);
        try { signal?.throwIfAborted(); return await work(); }
        finally { release(key); }
    };
}

/** OpenAI allows this account 10,000 requests and 10M tokens a minute, so a
 * server-run search can keep many reviews in flight. POKESCOUT_AI_CONCURRENCY overrides it. */
export const AI_CONCURRENCY = Math.max(1, Math.floor(Number(process.env.POKESCOUT_AI_CONCURRENCY) || 128));
const limitStructuredAi = createAiConcurrency(AI_CONCURRENCY);
export const withStructuredAiSlot = <T>(work: () => Promise<T>, signal?: AbortSignal) =>
    limitStructuredAi(work, signal, getBudgetContext().searchId ?? "");
