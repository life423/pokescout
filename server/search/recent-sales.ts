import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { RecentSales } from "../../shared/search-pipeline.ts";
import type { ValueTarget } from "../../shared/market-value.ts";
import { KIND_SALES, salesByType } from "../../shared/pokescout-price.ts";
import { withPriceResearchSignal } from "../pricing/research-budget.ts";
import { valueCard } from "../value/service.ts";
import { parseCardSearch } from "./card-search.ts";
import { marketPrinting } from "./deal-evaluation.ts";
import { resolvePkmnPricesCatalog } from "./catalog/pkmnprices-catalog.ts";
import { pricedPrinting } from "./catalog/priced-printing.ts";

/** Fewer sales than this say too little to call a price usual. */
const ENOUGH_SALES = 3;
/** The newest sales are plenty to show where copies sell. */
const SHOWN_SALES = 30;

/** What the searched slab usually sells for: the same price, from the same sales, as Check value shows for it.
 * A display aid only. It never feeds the picks, and null means there is nothing to show. */
export async function recentSales(input: CardSearchRequest, review: ListingReview, signal: AbortSignal,
    deps = { value: valueCard, catalog: resolvePkmnPricesCatalog }): Promise<RecentSales | null> {
    const criteria = parseCardSearch(input), exact = marketPrinting(criteria, review);
    if (criteria.grader === "raw" || !exact || exact.finish === "any") return null;
    const finish = exact.finish;
    const priced = await withPriceResearchSignal(signal, () => pricedPrinting(exact, criteria, signal, deps.catalog));
    if (!priced) return null;
    const target: ValueTarget = { kind: "graded", grader: criteria.grader, grade: criteria.grade, qualifier: null };
    const { pokescout, sales, estimate } = await deps.value({ catalogId: priced.card.catalogId, finish, firstEdition: exact.edition === "first-edition", target }, signal);
    const counted = sales.filter(sale => sale.counted), { fixed } = salesByType(counted);
    // The sales the price rests on: Buy It Now alone once there are enough of them (pokescout-price.ts).
    const used = fixed.length >= KIND_SALES ? fixed : counted;
    if (!pokescout || !estimate.windowDays || used.length < ENOUGH_SALES) return null;
    return { label: `${criteria.grader} ${criteria.grade}`, usual: pokescout.price, count: used.length, days: estimate.windowDays,
        prices: used.sort((a, b) => b.soldOn.localeCompare(a.soldOn)).slice(0, SHOWN_SALES).map(sale => sale.price) };
}
