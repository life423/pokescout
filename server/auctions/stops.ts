import { aiSpendingFailure } from "../ai/spending.ts";
import { isAiCreditFailure } from "../ai/errors.ts";
import { ebayRateLimited, EbayAuthenticationError } from "../ebay/api.ts";
import { ebayBudgetFailure } from "../ebay/daily-budget.ts";
import { SpendingLeaseError } from "../lib/spending-lease.ts";
import { PriceResearchBudgetError } from "../pricing/research-budget.ts";
import { StorageUnavailableError } from "../storage/config.ts";
import type { AuctionStop } from "../../shared/auctions/types.ts";

/** Whether an error stops the whole auctions search (no new checks start) and why, or only
 * affects the one listing or lookup it came from (null). Causes are followed, as the guards wrap them. */
export function auctionStop(error: unknown): AuctionStop | null {
    const ai = aiSpendingFailure(error);
    if (ai) return ai.scope === "listing" ? null : ai.code === "AI_BUDGET" ? "spending-limit" : "interrupted";
    if (isAiCreditFailure(error)) return "spending-limit";
    const ebay = ebayBudgetFailure(error);
    if (ebay) return ebay.reason === "QUOTA" ? "ebay-limit" : "interrupted";
    const seen = new Set<unknown>();
    for (let current = error; current instanceof Error && !seen.has(current); current = current.cause) {
        seen.add(current);
        if (ebayRateLimited(current)) return "ebay-limit";
        // An AI provider's rate limit surfaces as its HTTP status in the message (ai/text.ts).
        if (/\bHTTP 429\b/.test(current.message)) return "interrupted";
        if (current instanceof EbayAuthenticationError || current instanceof SpendingLeaseError || current instanceof StorageUnavailableError) return "interrupted";
        // A credit cap only ends the price lookup; broken price accounting stops the search.
        if (current instanceof PriceResearchBudgetError) return current.reason === "LIMIT" ? null : "interrupted";
    }
    return null;
}
