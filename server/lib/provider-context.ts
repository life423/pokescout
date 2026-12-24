import { AsyncLocalStorage } from "node:async_hooks";

export interface ProviderContext {
    searchId?: string; listingId?: string; watchBudgetId?: string;
    /** Server-owned HTTP card-search scope; never populated from request data.
     * It changes soft pacing only. Every dispatch still reserves its daily quota. */
    browseMode?: "interactive-card-search";
    /** Set only by an auction's price check (ebay/sniper.ts): its calls are counted under the
     * auction but are not a search, so the 30-call search cap does not apply. The daily reserve does. */
    auctionCheck?: boolean;
    /** Set only by the auctions search (server/auctions): its listing checks accept
     * auction listings in place of Buy It Now ones. Every other check is unchanged. */
    listingType?: "auction";
    /** Optional second opinions may not spend the final price-check reserve. */
    rawVerification?: boolean;
    /** eBay calls this request must leave unspent, to recheck picks the search already has. */
    heldCalls?: number;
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
