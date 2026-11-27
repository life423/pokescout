import { createHash } from "node:crypto";
import type { ListingDetails } from "../ebay/listings.ts";
import { normalizedPhoto } from "../../shared/listing-evidence.ts";

/** Listing evidence only. Prices, buyer destinations and private searches are separate. */
export function listingSourceFingerprint(details: ListingDetails): string {
    return createHash("sha256").update(JSON.stringify({
        version: 1, listingId: details.id, title: details.title,
        aspects: Object.entries(details.aspects).sort(([a], [b]) => a.localeCompare(b)),
        condition: details.condition, cardCondition: details.cardCondition,
        conditionNotes: details.conditionNotes,
        photos: [...new Set(details.images.map(normalizedPhoto))],
    })).digest("hex");
}
