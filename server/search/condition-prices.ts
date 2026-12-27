import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { MarketComparison } from "../../shared/deals.ts";
import { CONDITION_CODES, type ConditionCode } from "../../shared/photo-grade.ts";
import { CONDITION_STEP, MODERN_STEP } from "../../shared/pokescout-price.ts";
import { isModernSet } from "../../shared/sets.ts";
import { withPriceResearchSignal } from "../pricing/research-budget.ts";
import { valueCard } from "../value/service.ts";
import { resolvePkmnPricesCatalog } from "./catalog/pkmnprices-catalog.ts";
import { pricedPrinting } from "./catalog/priced-printing.ts";
import { type ConditionPrices, fillPrices } from "./final-order.ts";

// What this exact card sells for in each condition, so every copy can be compared with what a copy like it is worth.

type Exact = Required<CardSearchRequest>;
/** Null when the printing has no price record. The same sales and the same prices as Check value shows. */
export async function conditionPrices(exact: Exact, criteria: Exact, signal?: AbortSignal,
    deps = { value: valueCard, catalog: resolvePkmnPricesCatalog }): Promise<ConditionPrices | null> {
    const { finish, edition, set } = exact;
    if (finish === "any" || edition === "any") return null;
    const priced = await withPriceResearchSignal(signal, () => pricedPrinting(exact, criteria, signal, deps.catalog));
    if (!priced) return null;
    const { everyCondition = {} } = await deps.value({ catalogId: priced.card.catalogId, finish, firstEdition: edition === "first-edition", target: { kind: "raw", condition: "any" } }, signal);
    return fillPrices(Object.fromEntries(CONDITION_CODES.flatMap(code => everyCondition[code] ? [[code, everyCondition[code].price]] : [])), isModernSet(set));
}

/** Fewer sales than this don't say what a card goes for. */
const ENOUGH_SALES = 5;
/** The same prices from the few recent sales a search already holds, when the full record didn't answer: each sale that names its
 * condition says what a near mint copy would go for, and the middle one is taken. */
export function pricesFromSales(market: MarketComparison | undefined, modern: boolean): ConditionPrices | null {
    const usual: Record<ConditionCode, number> = modern ? MODERN_STEP : CONDITION_STEP;
    const nearMint = (market?.sales ?? []).flatMap(sale => sale.condition && sale.saleType === "fixed_price" ? [sale.price / usual[sale.condition]] : []).sort((a, b) => a - b);
    if (nearMint.length < ENOUGH_SALES) return null;
    return fillPrices({ NM: (nearMint[Math.floor(nearMint.length / 2)]! + nearMint[Math.floor((nearMint.length - 1) / 2)]!) / 2 }, modern);
}
