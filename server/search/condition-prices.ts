import type { CardSearchRequest } from "../../shared/card-search.ts";
import { CONDITION_CODES } from "../../shared/photo-grade.ts";
import { withPriceResearchSignal } from "../pricing/research-budget.ts";
import { valueCard } from "../value/service.ts";
import { resolvePkmnPricesCatalog } from "./catalog/pkmnprices-catalog.ts";
import { pricedPrinting } from "./catalog/priced-printing.ts";
import type { KnownPrices } from "./final-order.ts";

// What this exact card sells for in each condition, so every copy can be compared with what a copy like it is worth.

type Exact = Required<CardSearchRequest>;
/** Null when the printing has no price record. The same sales and the same prices as Check value shows: a condition it shows no price
 * for has none here either, and no other list of sales stands in for it. */
export async function conditionPrices(exact: Exact, criteria: Exact, signal?: AbortSignal,
    deps = { value: valueCard, catalog: resolvePkmnPricesCatalog }): Promise<KnownPrices | null> {
    const { finish, edition } = exact;
    if (finish === "any" || edition === "any") return null;
    const priced = await withPriceResearchSignal(signal, () => pricedPrinting(exact, criteria, signal, deps.catalog));
    if (!priced) return null;
    const { everyCondition = {} } = await deps.value({ catalogId: priced.card.catalogId, finish, firstEdition: edition === "first-edition", target: { kind: "raw", condition: "any" } }, signal);
    return Object.fromEntries(CONDITION_CODES.flatMap(code => everyCondition[code] ? [[code, everyCondition[code].price]] : []));
}

/** The prices one copy is judged by, from those of every printing looked up ("edition|finish"). None when its own printing has none: it
 * never borrows another's. Null when nobody knows which printing it is, so it can count as the least valuable one here. When only 1st
 * Editions were looked up, the least valuable one isn't among them, unless the search is for those alone. */
export function copyPrices(printing: string | undefined, looked: ReadonlyMap<string, KnownPrices | null>, wantedEdition: string): KnownPrices | null {
    if (printing) return looked.get(printing) ?? {};
    return wantedEdition === "first-edition" || [...looked.keys()].some(key => !key.startsWith("first-edition")) ? null : {};
}
