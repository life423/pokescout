import { AsyncLocalStorage } from "node:async_hooks";

export const SHARED_DAILY_USD = 3;
const exemptRequest = new AsyncLocalStorage<boolean>();

export function exemptFromDailyBudget(email?: string | null) {
    return !!email && (process.env.POKESCOUT_SPENDING_EXEMPT_EMAILS ?? "").split(",")
        .some(entry => entry.trim().toLowerCase() === email.trim().toLowerCase());
}

export function withSpendingIdentity<T>(email: string | undefined, run: () => T) {
    return exemptRequest.run(exemptFromDailyBudget(email), run);
}

export const spendingExempt = () => exemptRequest.getStore() === true;
