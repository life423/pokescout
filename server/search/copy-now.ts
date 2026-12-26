import type { CopyNow, PastCopy } from "../../shared/history.ts";
import { listingEnded } from "../ebay/api.ts";
import { getListingDetails, OFFER_QUOTE_MAX_AGE_MS } from "../ebay/listings.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { listingSourceFingerprint } from "./listing-source.ts";

/** What eBay says now about a copy from a recent search: at most one call, none within five minutes of the last read, and
 * none once only the day's reserve is left. Reads together count under `lookup`, with the limit one search has. No photo is graded again. */
export async function copyNow({ itemId, title, fingerprint }: Pick<PastCopy, "itemId" | "title" | "fingerprint">, lookup: string, signal: AbortSignal, read: typeof getListingDetails = getListingDetails): Promise<CopyNow> {
    try {
        const details = await withProviderContext({ searchId: lookup }, () => read(itemId, { maxAgeHours: OFFER_QUOTE_MAX_AGE_MS / 3_600_000, keepReserve: true, signal }));
        if (details.availability === "UNAVAILABLE") return { itemId, state: "gone" };
        if (fingerprint ? listingSourceFingerprint(details) !== fingerprint : details.title.trim() !== title.trim()) return { itemId, state: "changed" };
        if (details.price === null || details.shipping === null) return { itemId, state: "unknown" };
        return { itemId, state: "here", totalCents: Math.round((details.price + details.shipping) * 100) };
    } catch (error) {
        if (listingEnded(error)) return { itemId, state: "gone" };
        throw error;
    }
}
