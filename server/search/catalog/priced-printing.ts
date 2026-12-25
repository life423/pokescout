import type { CardSearchRequest } from "../../../shared/card-search.ts";
import type { CatalogChoice } from "../../../shared/search-plan.ts";
import { compareCardNumbers } from "../../../shared/card-number.ts";
import { isOneEditionSet } from "../../../shared/catalog-photo.ts";
import { setKey } from "../../../shared/sets.ts";
import { namesCatalogCard, sameSet, saleVariant, type resolvePkmnPricesCatalog } from "./pkmnprices-catalog.ts";

export const DEFAULT_VARIANT = { holo: "Holofoil", "reverse-holo": "Reverse Holofoil", "non-holo": "Normal" };
export interface PricedPrinting { card: CatalogChoice; variant: string; /** The variant is the record's own label. */ labeled: boolean }

/** The one price record of an exact printing, or null when the catalog doesn't settle it. */
export async function pricedPrinting(exact: Required<CardSearchRequest>, criteria: Required<CardSearchRequest>, signal: AbortSignal | undefined,
    catalog: typeof resolvePkmnPricesCatalog): Promise<PricedPrinting | null> {
    if (exact.finish === "any" || exact.edition === "any") return null;
    // Base Set's 1st Edition has no shadow, so the catalog prices it on the Shadowless record, beside the plain one.
    const apart = setKey(exact.set) === "base set" && exact.edition !== "unlimited";
    const query = { ...exact, formOptional: true, ...(apart && { edition: "shadowless" as const }) };
    const found = await catalog(query, signal);
    if (!found || found.truncated || found.status !== "matched" && !(apart && found.status === "ambiguous")) return null;
    const shadowless = apart ? found.candidates.filter(card => card.edition === "shadowless") : [];
    const [card, ...others] = shadowless.length ? shadowless : found.candidates;
    if (!card || others.length || !/^pkmnprices-\d+$/.test(card.catalogId) || card.provider !== "PKMNPrices" || !namesCatalogCard(card.name, query) ||
        compareCardNumbers(card.number, exact.number) !== true || !sameSet(card.set, exact.set) ||
        card.edition && card.edition !== exact.edition && !shadowless.length || !card.finishes.includes(exact.finish)) return null;
    // The catalog prices a 1st Edition after all, so an unnamed edition stays open.
    if (criteria.edition === "any" && isOneEditionSet(exact.set) && exact.edition === "unlimited" && saleVariant(card, exact.finish, "first-edition")) return null;
    const label = saleVariant(card, exact.finish, exact.edition);
    // An ambiguous or conflicting provider label must never fall back to generic foil.
    return label === null ? null : { card, variant: label ?? DEFAULT_VARIANT[exact.finish], labeled: label !== undefined };
}
