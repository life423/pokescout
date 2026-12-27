import type { ListingDetails } from "../ebay/listings.ts";

// An ungraded copy can only be judged when its listing shows the very card the buyer gets, from more than one side.
// This is settled from what eBay already said, before any photo check is paid for.

/** Why a Buy It Now listing can't be judged as one ungraded copy, or null. No photo at all means eBay left the count out:
 * the listing itself has to be opened first (photosFromListing). */
export function unprovenCopy({ images, buyingOption }: Pick<ListingDetails, "images" | "buyingOption">): string | null {
    if (buyingOption !== "FIXED_PRICE") return null;
    return images.length === 1 ? "The listing has only one photo." : null;
}
