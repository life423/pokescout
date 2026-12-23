import { normalizeCardNumber } from "../../shared/card-number.ts";
import { sellerSetName } from "../../shared/sets.ts";
import type { CardPrinting } from "../../shared/market-value.ts";
import { EBAY_SEARCH_CALL_CAP } from "../ebay/search-budget.ts";
import { canonicalCatalogName } from "../identity/catalog-name.ts";
import { TOO_CHEAP, type FlipKind, type FlipPrinting } from "./match.ts";

// The eBay side of a flip search: one Browse call per card, most valuable card first.

export const FLIP_PAGE_SIZE = 200;
/** Most would-be flips one search photo-checks; each reads its full listing once. */
export const PHOTO_CHECKS = 8;
/** Cards one search covers, one eBay call each. The rest of the 30-call cap is kept for the photo checks. */
export const FLIP_CARDS = EBAY_SEARCH_CALL_CAP - PHOTO_CHECKS;
/** One card's printings, which one eBay search covers. */
export interface FlipCandidate {
    cardId: number;
    printings: FlipPrinting[];
    /** The variants asked for, when the search named one; the others only claim their own listings. */
    only?: string[];
}

const guides = (card: FlipCandidate) => card.printings.flatMap(({ guide }) => Object.values(guide));
export const worth = (card: FlipCandidate) => Math.max(0, ...guides(card));
export const byWorth = (cards: readonly FlipCandidate[]) => [...cards].sort((a, b) => worth(b) - worth(a));

/** Sellers write 56/094 and 056/094 alike, and eBay matches whole words. */
function numbers(number: string): string[] {
    const parsed = normalizeCardNumber(number), [local = "", total] = number.split("/");
    return [...new Set([number, ...parsed?.numberPrefix === "" && total && /^\d+$/.test(local) ? [`${local.padStart(3, "0")}/${total}`] : []])];
}
/** eBay needs every word outside the brackets and any one inside them. A full number finds the card without its
 * set's name, which on its own would fill the page with the set's other cards. */
export function flipQuery({ name, number, set }: CardPrinting, target: FlipKind): string {
    const slab = target.kind === "graded" ? ` ${target.grader} ${target.grade}` : "";
    const printing = number.includes("/") ? `(${numbers(number).join(",")})` : `${number} ${sellerSetName(set).replace(/[^\p{L}\p{N}&' ]+/gu, " ")}`;
    return `${canonicalCatalogName(name)} ${printing}${slab}`.replace(/\s+/g, " ").slice(0, 100);
}
export function flipParameters(card: FlipCandidate, target: FlipKind): URLSearchParams {
    const prices = guides(card);
    // Far below the cheapest price are proxies, code cards and other cards; far above the best one nothing affects a flip.
    const low = Math.floor(Math.min(...prices) * (target.kind === "raw" ? TOO_CHEAP : .25)), high = target.kind === "raw" ? Math.ceil(worth(card) * 1.5) : "";
    const range = prices.length ? `,price:[${low}..${high}],priceCurrency:USD` : "";
    return new URLSearchParams({
        q: flipQuery(card.printings[0]!.printing, target), category_ids: "183454", sort: "price",
        // Sellers in the US only, so no copy arrives with an import charge the listing didn't show.
        filter: `buyingOptions:{FIXED_PRICE},deliveryCountry:US,itemLocationCountry:US,conditionIds:{${target.kind === "raw" ? "4000" : "2750"}}${range}`,
        limit: String(FLIP_PAGE_SIZE),
    });
}
