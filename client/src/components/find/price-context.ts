import type { SearchListing } from "../../../../shared/card-search.ts";
import { sameSlabPrinting } from "../../../../shared/deals.ts";
import { STALE_DAYS } from "../../../../shared/pokescout-price.ts";
import type { ReviewEntry } from "../../../../shared/search-pipeline.ts";
import { pickedPrinting } from "./pick-price.ts";

// Display only. A long window can hide thin trading even with several sales.
export function salesCaution(count: number, days: number, age?: number) {
    if (age !== undefined && age > STALE_DAYS) return "Last sale " + age + " days ago";
    return count < 5 || count * STALE_DAYS < 2 * days ? "Limited sales" : null;
}

// Only pass finished rankOffers recommendations. Its quote checks cover the
// destination, active status, evidence, and price + shipping reconciliation.
export function lowestCheckedPick(picks: readonly { listing: SearchListing }[], reviews: Record<string, ReviewEntry>) {
    const top = picks[0]?.listing;
    const lead = top && reviews[top.id]?.result;
    const target = pickedPrinting(lead);
    if (!lead || !target?.edition || !target.finish || (!lead.slabLabel && !target.condition)) return null;
    let lowest: number | null = null;
    for (const { listing } of picks) {
        const entry = reviews[listing.id], review = entry?.result, terms = review?.refreshedTerms;
        if (!entry?.offerChecked || !review || !listing.sourceFingerprint || listing.sourceFingerprint !== review.sourceFingerprint ||
            terms?.availability !== "ACTIVE" || terms.shipping == null || terms.total == null || terms.total !== listing.total) continue;
        const copy = pickedPrinting(review);
        if (lead.slabLabel ? !review.slabLabel || !sameSlabPrinting(lead.slabLabel, review.slabLabel)
            : review.slabLabel || copy?.condition !== target.condition || copy.edition !== target.edition || copy.finish !== target.finish) continue;
        lowest = Math.min(lowest ?? terms.total, terms.total);
    }
    return lowest;
}
