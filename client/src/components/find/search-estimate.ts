import type { MarketComparison } from "../../../../shared/deals.ts";
import type { CheckedSale, ValueTarget } from "../../../../shared/market-value.ts";
import { pokescoutPrice } from "../../../../shared/pokescout-price.ts";
import type { PickedPrinting } from "./pick-price.ts";

/** Use the Value pricing rule on the smaller set of matching sales Find already checked. */
export function searchEstimate(matches: MarketComparison[], pick: PickedPrinting | null) {
    if (!pick || matches.length !== 1) return null;
    const row = matches[0]!;
    const raw = row.grader === "raw";
    if (raw && !pick.condition || !raw && (row.applicability !== "certified-grade" || !row.grade)) return null;
    const target: ValueTarget = row.grader === "raw" ? { kind: "raw", condition: pick.condition! }
        : { kind: "graded", grader: row.grader, grade: row.grade!, qualifier: null };
    const seen = new Set<string>();
    const sales: CheckedSale[] = [];
    for (const sale of row.sales) {
        const itemId = sale.url.match(/\/(\d{9,15})\/?(?:[?#]|$)/)?.[1];
        if (!itemId || seen.has(itemId) || raw && sale.condition !== pick.condition) continue;
        seen.add(itemId);
        sales.push({ ...sale, itemId, soldOn: sale.soldAt.slice(0, 10), condition: sale.condition ?? null, conditionFrom: raw ? "title" : null,
            grader: raw ? null : row.grader, grade: row.grade, qualifier: null, variant: null, sellerCountry: null, attribution: "exact",
            counted: true, graph: true, note: null, weight: 0, reason: null });
    }
    const price = pokescoutPrice(target, sales, row.checkedAt.slice(0, 10), null);
    return price && price.salesUsed >= 3 ? price : null;
}
