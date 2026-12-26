import { randomUUID } from "node:crypto";
import { aiSpending, type AiReservation } from "./spending.ts";
import { countInputTokens } from "./token-count.ts";
import type { Allocate, Release } from "../db/ai-budget.ts";

// Scripts that call OpenAI themselves (scoring runs, one-off checks) count against the same
// shared daily AI total as the app's searches and grades. Each paid call is held before it is
// sent and settled with the cost OpenAI reports; a call that fails or returns no usage keeps
// its whole hold as the cost, because the request may still have been billed.
// The shared total lives in the database the app uses (POKESCOUT_SQL_SERVER). With no database
// the spending guard refuses every paid call, so a script never runs uncounted.

type Guard = Pick<typeof aiSpending, "reserve" | "settle"> & Partial<Pick<typeof aiSpending, "returnUnused">>;
const RESPONSES_URL = "https://api.openai.com/v1/responses";

// One listener for every run in the process: when the script's work is done (normally or after a caught
// error), each run hands back what it never used. The hand-back keeps the process alive until it finishes.
const exiting = new Set<() => Promise<void>>();
let listening = false;
function watchExit(close: () => Promise<void>) {
    exiting.add(close);
    if (listening) return;
    listening = true;
    process.on("beforeExit", () => { for (const run of [...exiting]) void run(); });
}

/** One script run: every call it makes is recorded under one run ID in the spending ledger.
 * The day's shared money the run was granted and never used goes back when the script ends normally,
 * after an error too (Node's beforeExit), or earlier with `await run.close()`. Money held for a call still
 * on its way is never handed back, and a crash or process.exit() hands back nothing, so real spending
 * can be overcounted but never undercounted. */
export function createScriptRun({ guard = aiSpending, runId = randomUUID(), request = fetch, apiKey = process.env.OPENAI_API_KEY, onExit = true }:
    { guard?: Guard; runId?: string; request?: typeof fetch; apiKey?: string; onExit?: boolean } = {}) {
    let closing: Promise<void> | undefined;
    const close = () => closing ??= (exiting.delete(close), Promise.resolve(guard.returnUnused?.()).then(() => {}, error => {
        console.error("The script's unused AI money was not handed back; it stays counted as spent.", error instanceof Error ? error.message : error);
    }));
    if (onExit) watchExit(close);
    return {
        runId,
        /** Hands back the day's money this run was granted and never used. Safe to call more than once. */
        close,
        /** Holds the call's worst-case cost against the shared daily total, sends exactly one Responses API request
         * for it, then books what OpenAI reports. Returns the parsed response; throws on any refusal or failure. */
        async respond<T = any>(body: Record<string, unknown>,
            { signal, countedInputTokens }: { signal?: AbortSignal; countedInputTokens?: number | null } = {}): Promise<T> {
            if (!apiKey) throw new Error("OPENAI_API_KEY is not set, so no paid request was sent.");
            // A call after close() opens the run again, so its leftover is handed back at exit too.
            if (closing) { closing = undefined; if (onExit) watchExit(close); }
            // Freeze the request first: the hold and the send both use this copy, so a later change can't go out under the old hold.
            const wire = JSON.stringify(body);
            // Photos without a count would set aside the model's whole context (about a dollar each on the shared day).
            // OpenAI's input-token counter is free; without an answer the full cautious hold applies.
            const counted = countedInputTokens ?? (/"input_image"|data:image\//.test(wire)
                ? await countInputTokens(JSON.parse(wire), apiKey, signal, request) : null);
            const reservation: AiReservation = await guard.reserve(JSON.parse(wire), { searchId: runId }, undefined, signal, counted);
            let result: T;
            try {
                const response = await request(RESPONSES_URL, {
                    method: "POST", redirect: "error", signal,
                    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
                    body: wire,
                });
                if (!response.ok) throw new Error(`OpenAI returned HTTP ${response.status}: ${(await response.text().catch(() => "")).slice(0, 300)}`);
                result = await response.json() as T;
            } catch (error) {
                // Whether it was billed is unknown: the hold stays as its cost.
                await guard.settle(reservation, null);
                throw error;
            }
            await guard.settle(reservation, result);
            return result;
        },
    };
}

/** A grant from both budgets or from neither: a scoring run's own total and the shared daily total.
 * Whatever one side granted is handed back when the other refuses or fails. A hand-back that fails
 * is never retried (the write may have landed): that money stays counted as spent and is reported. */
export function bothBudgets(first: { allocate: Allocate; release: Release }, second: { allocate: Allocate; release: Release },
    report: (message: string, detail: Record<string, unknown>) => void = (message, detail) => console.error(message, detail)) {
    /** True when the money is back, false when it stays counted. */
    const handBack = async (side: "own" | "shared", release: Release, day: string, amount: number) => {
        if (amount <= 0) return true;
        try { await release(day, amount); return true; }
        catch (error) {
            report("A test-budget hand-back failed; that money stays counted as spent though no call used it.",
                { budget: side, day, usd: amount / 1e9, error: error instanceof Error ? error.message : String(error) });
            return false;
        }
    };
    const allocate: Allocate = async (day, need, limit) => {
        if (need <= 0) {
            const [a, b] = await Promise.all([first.allocate(day, 0, limit), second.allocate(day, 0, limit)]);
            return { allocated: Math.max(a.allocated, b.allocated), granted: 0 };
        }
        const a = await first.allocate(day, need, limit);
        if (!a.granted) return { allocated: a.allocated, granted: 0 };
        let b: Awaited<ReturnType<Allocate>>;
        try { b = await second.allocate(day, need, limit); }
        catch (error) {
            // The shared side's outcome is unknown and stays counted there; free the scoring run's own grant.
            await handBack("own", first.release, day, a.granted);
            throw error;
        }
        // Each side may round its grant up differently, or refuse: spend only what both granted and return the rest.
        const granted = Math.min(a.granted, b.granted);
        await handBack("own", first.release, day, a.granted - granted);
        const returned = await handBack("shared", second.release, day, b.granted - granted);
        // A failed hand-back leaves the shared total at what was granted.
        return { allocated: returned ? b.allocated - (b.granted - granted) : b.allocated, granted };
    };
    const release: Release = async (day, amount) => {
        const [a, b] = await Promise.allSettled([first.release(day, amount), second.release(day, amount)]);
        const failed = [a.status === "rejected" && "own", b.status === "rejected" && "shared"].filter(Boolean);
        if (failed.length) throw new Error(`Unused money was not handed back to the ${failed.join(" and ")} budget; it stays counted as spent.`);
    };
    return { allocate, release };
}
