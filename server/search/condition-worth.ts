import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { CONDITION_CODES, conditionCode, type ConditionCode } from "../../shared/photo-grade.ts";
import { sellerCondition } from "../../shared/condition-wording.ts";
import { withPriceResearchSignal } from "../pricing/research-budget.ts";
import { valueCard } from "../value/service.ts";
import { resolvePkmnPricesCatalog } from "./catalog/pkmnprices-catalog.ts";
import { pricedPrinting } from "./catalog/priced-printing.ts";

// What this exact card sells for in each condition, so that every copy can be compared with what a copy like it is worth.

/** Fewer recorded sales than this say too little to call a price usual. A market price alone doesn't count: on December 26 worn
 * copies of Terapagos ex 170/142, which nobody was known to have bought, were listed at nearly the price of clean ones. */
export const ENOUGH_SALES = 3;
/** The gap between two conditions' prices is typically off by about this much on past sales, so a smaller lead decides nothing. */
export const NEAR_TIE = 1.23;

/** Cents for each condition with enough sales, for one printing. */
export interface ConditionWorth { edition: string; finish: string; cents: Partial<Record<ConditionCode, number>> }

/** The condition a copy is priced as: our grade's, or its seller's own when that is clearly worse. "LP/NM" allows either. */
export function pricedCondition(review: Pick<ListingReview, "conditionAssessment">, title: string, field?: string | null): ConditionCode | null {
    const ours = conditionCode(review.conditionAssessment?.condition ?? null);
    if (!ours) return null;
    const said = sellerCondition(title, field) ?? ours;
    return CONDITION_CODES.indexOf(said) > CONDITION_CODES.indexOf(ours) ? said : ours;
}

/** Null when the printing has no price record. The same sales and the same price as Check value shows. */
export async function conditionWorth(exact: Required<CardSearchRequest>, criteria: Required<CardSearchRequest>, signal?: AbortSignal,
    deps = { value: valueCard, catalog: resolvePkmnPricesCatalog }): Promise<ConditionWorth | null> {
    const { finish, edition } = exact;
    if (finish === "any" || edition === "any") return null;
    const priced = await withPriceResearchSignal(signal, () => pricedPrinting(exact, criteria, signal, deps.catalog));
    if (!priced) return null;
    const { everyCondition } = await deps.value({ catalogId: priced.card.catalogId, finish, firstEdition: edition === "first-edition", target: { kind: "raw", condition: "any" } }, signal);
    const cents: ConditionWorth["cents"] = {};
    for (const code of CONDITION_CODES) {
        const price = everyCondition?.[code];
        if (price && price.salesUsed >= ENOUGH_SALES) cents[code] = Math.round(price.price * 100);
    }
    return { edition, finish, cents };
}
