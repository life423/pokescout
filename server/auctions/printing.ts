import { printingEdition } from "../../shared/catalog-photo.ts";
import { sameCatalogName } from "../identity/catalog-name.ts";
import { photographedEdition } from "../search/listing-printing.ts";
import { compareCardNumbers } from "../../shared/card-number.ts";
import { setKey } from "../../shared/sets.ts";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { CardPrinting, CardValue } from "../../shared/market-value.ts";

// Predictions come only from the exact printing the search is about. The catalog ID arrives
// from the browser, so the server checks the printing PKMNPrices returns for it against the
// search (card, number, set, finish, edition) and, where the search allows any finish or
// edition, against what each copy's photos show. Anything that doesn't match gets no prediction.

/** The value, only when its catalog printing is the one requested. */
export function boundValue(value: CardValue | null, catalogId: string | null, criteria: Required<CardSearchRequest>): CardValue | null {
    if (!value || !catalogId) return null;
    const printing = value.printing;
    const sameNumber = !criteria.number || compareCardNumbers(printing.number, criteria.number) === true;
    const sameSet = !criteria.set || setKey(printing.set) === setKey(criteria.set);
    const sameFinish = criteria.finish === "any" || printing.finish === criteria.finish;
    const sameEdition = criteria.edition === "any" || printing.edition === criteria.edition || printing.edition === null && criteria.edition === "unlimited";
    return printing.catalogId === catalogId && sameCatalogName(printing.name, criteria.name) && sameNumber && sameSet && sameFinish && sameEdition ? value : null;
}

const FINISHES: Record<string, CardPrinting["finish"]> = { holo: "holo", "holo-rare": "holo", "reverse-holo": "reverse-holo", "non-holo": "non-holo", normal: "non-holo" };
function photographedFinish(review: ListingReview): CardPrinting["finish"] | null {
    const facts = (review.resolvedIdentity ?? []).filter(fact => fact.field === "finish" && fact.source === "photo" && fact.photoIndices.length > 0);
    const values = new Set(facts.map(fact => FINISHES[fact.value.trim().toLowerCase().replace(/\s+/g, "-")] ?? null));
    return values.size === 1 ? [...values][0]! : null;
}

/** True when this copy is the value's printing: always when the search named the finish and edition,
 * otherwise only when the photos show the same ones. */
export function copyIsPrinting(review: ListingReview, printing: CardPrinting, criteria: Required<CardSearchRequest>): boolean {
    if (criteria.edition === "any") {
        const expected = printing.edition ?? printingEdition(printing.set, null);
        const observed = photographedEdition(review);
        if (expected ? observed !== expected : observed && observed !== "unlimited") return false;
    }
    if (criteria.finish === "any" && photographedFinish(review) !== printing.finish) return false;
    return true;
}
