import { AsyncLocalStorage } from "node:async_hooks";
import { isAdmin } from "./unlimited.ts";

/** One ceiling for all non-exempt AI spending. Never let a legacy free-only
 * setting silently raise the former $3 shared ceiling. Zero pauses spending. */
export function dailyAiLimit(env: NodeJS.ProcessEnv = process.env) {
    const configured = env.POKESCOUT_DAILY_AI_USD;
    const raw = configured ?? env.POKESCOUT_FREE_DAILY_USD;
    if (raw === undefined) return 3;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) return 0;
    return configured === undefined ? Math.min(3, value) : value;
}
/** POKESCOUT_AI_LIMITS=off lifts the per-search AI stops (stage ceilings and
 * the configured per-search cap). The shared daily budget and the local pause
 * switch still apply, and every cost is still recorded. */
export const aiLimitsOff = (env: NodeJS.ProcessEnv = process.env) => env.POKESCOUT_AI_LIMITS?.trim().toLowerCase() === "off";
const exemptRequest = new AsyncLocalStorage<boolean>();

/** Administrators and POKESCOUT_SPENDING_EXEMPT_EMAILS skip the shared daily AI budget. */
export function exemptFromDailyBudget(email?: string | null) {
    return !!email && (isAdmin(email) || (process.env.POKESCOUT_SPENDING_EXEMPT_EMAILS ?? "").split(",")
        .some(entry => entry.trim().toLowerCase() === email.trim().toLowerCase()));
}

export function withSpendingIdentity<T>(email: string | undefined, run: () => T) {
    return exemptRequest.run(exemptFromDailyBudget(email), run);
}

export const spendingExempt = () => exemptRequest.getStore() === true;
