/** One hard daily ceiling for every Pokescout OpenAI caller. Legacy
 * settings can only tighten their former $3 ceiling. Zero pauses spending. */
export function dailyAiLimit(env: NodeJS.ProcessEnv = process.env) {
    const configured = env.POKESCOUT_DAILY_AI_USD;
    const raw = configured ?? env.POKESCOUT_FREE_DAILY_USD;
    if (raw === undefined) return 30;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) return 0;
    return configured === undefined ? Math.min(3, value) : Math.min(30, value);
}
/** POKESCOUT_AI_LIMITS=off lifts legacy stage ceilings for other work. The raw
 * search hard cap, shared daily budget and local pause switch still apply. */
export const aiLimitsOff = (env: NodeJS.ProcessEnv = process.env) => env.POKESCOUT_AI_LIMITS?.trim().toLowerCase() === "off";

/** Compatibility for local audit scripts. Identity never affects provider spend. */
export const spendingExempt = () => false;
export const exemptFromDailyBudget = (_email?: string | null) => false;
export function withSpendingIdentity<T>(_email: string | undefined, run: () => T) { return run(); }
