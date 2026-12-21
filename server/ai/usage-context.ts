import { AsyncLocalStorage } from "node:async_hooks";

/** An ungraded search has its own hard cap; the 25-cent figure remains a cost target. */
export interface AiUsageContext { searchId?: string; listingId?: string; watchBudgetId?: string; rawSearch?: boolean; learning?: boolean }
const context = new AsyncLocalStorage<AiUsageContext>();

// Nested listing work inherits its search without changing concurrent requests.
// The raw-search limits only tighten: work nested in a raw-limited scope (an auction search, for any
// grade) keeps them even when it names its own grade, so it can't fall back to the looser caps.
export function withAiUsageContext<T>(value: AiUsageContext, run: () => T): T {
    const outer = context.getStore();
    const rawSearch = outer?.rawSearch || value.rawSearch;
    return context.run({ ...outer, ...value, ...((outer?.learning || value.learning) && { learning: true }), ...(rawSearch !== undefined && { rawSearch }) }, run);
}

export function getAiUsageContext(): AiUsageContext {
    return context.getStore() ?? {};
}


// Watched searches keep separate discovery IDs but share the initiating
// search's provider allowances, including nested per-listing work.
export function getBudgetContext(): AiUsageContext {
    const { searchId, listingId, watchBudgetId, rawSearch, learning } = getAiUsageContext();
    return { searchId: watchBudgetId ?? searchId, listingId, ...(learning && { learning }), ...(rawSearch && { rawSearch }) };
}

// Dispatch-only cancellation is separate from usage attribution: AbortSignals
// must never enter persisted telemetry or cancel an accepted paid response.
const dispatchContext = new AsyncLocalStorage<AbortSignal | undefined>();
export function withAiDispatchSignal<T>(signal: AbortSignal | undefined, run: () => T): T {
    return dispatchContext.run(signal, run);
}
export function getAiDispatchSignal(): AbortSignal | undefined {
    return dispatchContext.getStore();
}

// Use only after a provider response exists. Browser cancellation may prevent
// another dispatch, but must not interrupt accounting for accepted paid work.
export function withAcceptedAiResponse<T>(run: () => T): T {
    return dispatchContext.run(undefined, run);
}
