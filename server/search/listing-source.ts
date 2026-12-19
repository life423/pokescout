import { createHash } from "node:crypto";
import type { ListingDetails } from "../ebay/listings.ts";
import { normalizedPhoto } from "../../shared/listing-evidence.ts";

/** Listing evidence only. Prices, buyer destinations and private searches are separate.
 * Version 2 (December 19) covers only what a search result and a getItem read both carry:
 * the title, eBay's condition and the photos. A raw copy is checked from its search result
 * and a finalist from getItem, and both must name the same evidence. Item specifics and
 * the seller's condition label come only from getItem, so they no longer split it. */
export function listingSourceFingerprint(details: ListingDetails): string {
    return createHash("sha256").update(JSON.stringify({
        version: 2, listingId: details.id, title: details.title.trim(),
        condition: details.condition,
        photos: [...new Set(details.images.map(normalizedPhoto))],
    })).digest("hex");
}
