import { randomUUID } from "node:crypto";
import { aiSpending, type AiReservation } from "./spending.ts";
import type { Allocate, Release } from "../db/ai-budget.ts";

// Scripts that call OpenAI themselves (scoring runs, one-off checks) count against the same
// shared daily AI total as the app's searches and grades. Each paid call is held before it is
// sent and settled with the cost OpenAI reports; a call that fails or returns no usage keeps
// its whole hold as the cost, because the request may still have been billed.
// The shared total lives in the database the app uses (POKESCOUT_SQL_SERVER). With no database
// the spending guard refuses every paid call, so a script never runs uncounted.

type Guard = Pick<typeof aiSpending, "reserve" | "settle">;

/** One script run: every call it makes is recorded under one run ID in the spending ledger. */
export function createScriptRun({ guard = aiSpending, runId = randomUUID() }: { guard?: Guard; runId?: string } = {}) {
    return {
        runId,
        /** Holds the call's worst-case cost against the shared daily total, sends it, then books what OpenAI reports.
         * `send` receives the same body and must return the parsed Responses API result (with `usage` and `service_tier`). */
        async call<T = any>(body: Record<string, unknown>, send: (body: Record<string, unknown>) => Promise<T>,
            { signal, countedInputTokens }: { signal?: AbortSignal; countedInputTokens?: number | null } = {}): Promise<T> {
            const reservation: AiReservation = await guard.reserve(body, { searchId: runId }, undefined, signal, countedInputTokens);
            let result: T;
            try { result = await send(body); }
            catch (error) {
                await guard.settle(reservation, null);
                throw error;
            }
            await guard.settle(reservation, result);
            return result;
        },
    };
}

/** A grant from both budgets or from neither: a scoring run's own total and the shared daily total.
 * Whatever one side granted is handed back when the other refuses or fails. */
export function bothBudgets(first: { allocate: Allocate; release: Release }, second: { allocate: Allocate; release: Release }) {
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
            // The shared side's outcome is unknown: keep its money counted, but free the scoring run's own grant.
            await first.release(day, a.granted).catch(() => {});
            throw error;
        }
        // Each side may round its grant up differently, or refuse: spend only what both granted and return the rest.
        const granted = Math.min(a.granted, b.granted);
        if (a.granted > granted) await first.release(day, a.granted - granted);
        if (b.granted > granted) await second.release(day, b.granted - granted);
        return { allocated: b.allocated - (b.granted - granted), granted };
    };
    const release: Release = async (day, amount) => {
        await Promise.all([first.release(day, amount), second.release(day, amount)]);
    };
    return { allocate, release };
}
