import { AsyncLocalStorage } from "node:async_hooks";

/** Raw work has a hard 25-cent OpenAI ceiling: auctions, flips and learning runs. Only `buyNow`, set by the
 * Find search itself, raises it, for an ungraded search that isn't a learning run. */
export interface AiUsageContext { searchId?: string; listingId?: string; watchBudgetId?: string; rawSearch?: boolean; learning?: boolean; buyNow?: boolean; find?: boolean }
const context = new AsyncLocalStorage<AiUsageContext>();

// Nested listing work inherits its search without changing concurrent requests.
// The raw-search limits only tighten: work nested in a raw-limited scope (an auction search, for any
// grade) keeps them even when it names its own grade, so it can't fall back to the looser caps.
export function withAiUsageContext<T>(value: AiUsageContext, run: () => T): T {
    const outer = context.getStore();
    const rawSearch = outer?.rawSearch || value.rawSearch;
    // A nested Value lookup may mint a lookup ID. Its AI still belongs to Find.
    const owner = outer?.find || outer?.buyNow || outer?.learning ? outer.searchId : undefined;
    return context.run({ ...outer, ...value,
        ...(owner && { searchId: owner, watchBudgetId: outer?.watchBudgetId }),
        ...((outer?.learning || value.learning) && { learning: true }), ...(rawSearch !== undefined && { rawSearch }) }, run);
}

export function getAiUsageContext(): AiUsageContext {
    return context.getStore() ?? {};
}


// Watched searches keep separate discovery IDs but share the initiating
// search's provider allowances, including nested per-listing work.
export function getBudgetContext(): AiUsageContext {
    const { searchId, listingId, watchBudgetId, rawSearch, learning, buyNow, find } = getAiUsageContext();
    return { searchId: watchBudgetId ?? searchId, listingId, ...(learning && { learning }), ...(rawSearch && { rawSearch }), ...(buyNow && { buyNow }), ...(find && !rawSearch && { find }) };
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
