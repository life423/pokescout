import { centralDay } from "./balance.ts";

const DAILY_USD = 30;
/** No day may ever be given more, raised or not. The database enforces the same ceiling (schema 012). */
export const MOST_DAILY_USD = 100;
/** Days Andrew asked for a higher ceiling, by Central date. Each one ends by itself at midnight. */
const RAISED: Record<string, number> = { "2026-12-23": 80 };

/** One hard daily ceiling for every Pokescout OpenAI caller. Legacy
 * settings can only tighten their former $3 ceiling. Zero pauses spending, and a
 * setting below the usual ceiling still holds on a raised day. */
export function dailyAiLimit(env: NodeJS.ProcessEnv = process.env, at = Date.now()) {
    const ceiling = Math.min(MOST_DAILY_USD, RAISED[centralDay(at)] ?? DAILY_USD);
    const configured = env.POKESCOUT_DAILY_AI_USD;
    const raw = configured ?? env.POKESCOUT_FREE_DAILY_USD;
    if (raw === undefined) return ceiling;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) return 0;
    if (configured === undefined) return Math.min(3, value);
    return value < DAILY_USD ? value : ceiling;
}
/** POKESCOUT_AI_LIMITS=off lifts legacy stage ceilings for other work. The raw
 * search hard cap, shared daily budget and local pause switch still apply. */
export const aiLimitsOff = (env: NodeJS.ProcessEnv = process.env) => env.POKESCOUT_AI_LIMITS?.trim().toLowerCase() === "off";

/** Compatibility for local audit scripts. Identity never affects provider spend. */
export const spendingExempt = () => false;
export const exemptFromDailyBudget = (_email?: string | null) => false;
export function withSpendingIdentity<T>(_email: string | undefined, run: () => T) { return run(); }
