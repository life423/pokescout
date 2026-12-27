// Prices shown for a pick are for a copy like it: its printing and, ungraded, its condition.
import type { MarketComparison } from "./deals.ts";
import type { ListingReview } from "./listing-review.ts";
import { median } from "./median.ts";
import { conditionCode, type ConditionCode } from "./photo-grade.ts";

type Edition = MarketComparison["identity"]["edition"];
type Finish = MarketComparison["identity"]["finish"];
export interface PickedPrinting { condition: ConditionCode | null; edition: Edition | null; finish: Finish | null }

const EDITIONS: Record<string, Edition> = { "1st-edition": "first-edition", "first-edition": "first-edition", unlimited: "unlimited", shadowless: "shadowless" };
const FINISHES: Record<string, Finish> = { holo: "holo", "non-holo": "non-holo", "reverse-holo": "reverse-holo" };

/** What the checked copy is. Null where its photos and the catalog don't say. */
export function pickedPrinting(review: ListingReview | null | undefined): PickedPrinting | null {
    if (!review) return null;
    const fact = (field: "edition" | "finish") => (review.slabLabel?.[field] ?? review.resolvedIdentity?.find(item => item.field === field)?.value ?? "").toLowerCase().replace(/\s+/g, "-");
    return { condition: review.slabLabel ? null : conditionCode(review.conditionAssessment?.condition ?? null), edition: EDITIONS[fact("edition")] ?? null, finish: FINISHES[fact("finish")] ?? null };
}

/** Fewer sales than this say too little to give a middle price. */
const ENOUGH_SALES = 3;
/** The recorded sales of copies like the pick. An ungraded sale counts only when its title states the pick's condition. */
export function salesLikePick(comparisons: readonly MarketComparison[], pick: PickedPrinting | null): MarketComparison[] {
    if (!pick) return [];
    return comparisons.flatMap(comparison => {
        const { edition, finish } = comparison.identity;
        if (pick.edition && edition !== pick.edition || pick.finish && finish !== pick.finish) return [];
        if (comparison.grader !== "raw") return [comparison];
        // Older saved searches can predate the original-photo check.
        if (/^aquapolis$/i.test(comparison.identity.set) && /^lugia$/i.test(comparison.identity.name) && !comparison.originalPhotosChecked) return [];
        const sales = comparison.sales.filter(sale => pick.condition && sale.condition === pick.condition);
        return sales.length < ENOUGH_SALES ? [] : [{ ...comparison, sales, sampleSize: sales.length, median: Math.round(median(sales.map(sale => sale.price)) * 100) / 100 }];
    });
}
