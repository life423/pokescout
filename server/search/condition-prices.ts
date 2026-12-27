import type { CardSearchRequest } from "../../shared/card-search.ts";
import { CONDITION_CODES } from "../../shared/photo-grade.ts";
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
