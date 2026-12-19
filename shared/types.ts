export type BuyingOption = "AUCTION" | "FIXED_PRICE";
export interface Seller {
    username: string | null;
    feedbackPercentage: number | null;
    feedbackScore: number | null;
}

/** One search's eBay calls against its hard cap (30). */
export type EbaySearchAllowance = { searchId: string; used: number; limit: number; remaining: number };
// Today's eBay Browse allowance, from eBay's own count and local reservations.
export interface EbayUsage {
    searchBudget?: EbaySearchAllowance;
    used: number;
    limit: number;
    remaining: number;
    resetsAt: string | null;
    // In the last of the day's allowance: listings are checked from titles only.
    braking: boolean;
}
