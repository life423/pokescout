import { AsyncLocalStorage } from "node:async_hooks";

export interface ProviderContext {
    searchId?: string; listingId?: string; watchBudgetId?: string;
    /** Server-owned HTTP card-search scope; never populated from request data.
     * It changes soft pacing only. Every dispatch still reserves its daily quota. */
    browseMode?: "interactive-card-search";
    /** Most PKMNPrices credits this scope may spend (see pricing/research-budget.ts). */
    creditCap?: number;
}
const context = new AsyncLocalStorage<ProviderContext>();

// Nested listing work inherits its search without changing concurrent requests.
export function withProviderContext<T>(value: ProviderContext, run: () => T): T {
    return context.run({ ...context.getStore(), ...value }, run);
}

export function getProviderContext(): ProviderContext {
    return context.getStore() ?? {};
}


// Watched searches keep separate discovery IDs but share the initiating
// search's provider allowances, including nested per-listing work.
export function getBudgetContext(): ProviderContext {
    const { searchId, listingId, watchBudgetId, creditCap } = getProviderContext();
    return { searchId: watchBudgetId ?? searchId, listingId, creditCap };
}
