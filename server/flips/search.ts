import { normalizeCardNumber } from "../../shared/card-number.ts";
import { sellerSetName } from "../../shared/sets.ts";
import type { CardPrinting } from "../../shared/market-value.ts";
import { EBAY_SEARCH_CALL_CAP } from "../ebay/search-budget.ts";
import { canonicalCatalogName } from "../identity/catalog-name.ts";
import { ebayPriceCap } from "../../shared/calculators/ceiling.ts";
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
const MAX_QUERY = 100;
/** Cards grouped so one search covers each group's numbers. A bare number such as "131" matches far too much to watch. */
export function numberGroups(cards: readonly FlipCandidate[]): { query: string; cards: FlipCandidate[] }[] {
    const groups: { query: string; cards: FlipCandidate[] }[] = [];
    for (const card of cards) {
        const { number } = card.printings[0]!.printing;
        if (!/\d/.test(number) || !/[a-z/]/i.test(number)) continue;
        const last = groups.at(-1), asked = last?.query.slice(1, -1).split(",") ?? [];
        const query = `(${[...new Set([...asked, ...numbers(number)])].join(",")})`;
        if (last && query.length <= MAX_QUERY) { last.query = query; last.cards.push(card); }
        else groups.push({ query: `(${numbers(number).join(",")})`, cards: [card] });
    }
    return groups;
}
/** eBay needs every word outside the brackets and any one inside them. A full number finds the card without its
 * set's name, which on its own would fill the page with the set's other cards. */
export function flipQuery({ name, number, set }: CardPrinting, target: FlipKind): string {
    const slab = target.kind === "graded" ? ` ${target.grader} ${target.grade}` : "";
    // A promo's number ("SWSH020") names its set, and sellers rarely write the catalog's name for it.
    const printing = /^[a-z]{2,}\d+$/i.test(number) ? number : number.includes("/") ? `(${numbers(number).join(",")})` : `${number} ${sellerSetName(set).replace(/[^\p{L}\p{N}&' ]+/gu, " ")}`;
    return `${canonicalCatalogName(name)} ${printing}${slab}`.replace(/\s+/g, " ").slice(0, MAX_QUERY);
}
export function flipParameters(card: FlipCandidate, target: FlipKind, maxBuyCents?: number | null): URLSearchParams {
    const prices = guides(card);
    // Far below the cheapest price are proxies, code cards and other cards.
    const low = Math.floor(Math.min(...prices) * (target.kind === "raw" ? TOO_CHEAP : .25));
    // Price-capped: Buy It Now at the ceiling, Best Offer up to 15% over it.
    const high = maxBuyCents != null ? Math.ceil(ebayPriceCap(maxBuyCents) / 100) : target.kind === "raw" ? Math.ceil(worth(card) * 1.5) : "";
    const range = prices.length ? `,price:[${low}..${high}],priceCurrency:USD` : "";
    return listingParameters(flipQuery(card.printings[0]!.printing, target), "price", target, range);
}
/** The newest listings of a group of cards, capped at what those cards can still flip for. */
export function newestParameters({ query, cards }: { query: string; cards: readonly FlipCandidate[] }, maxBuyCents?: number | null): URLSearchParams {
    const prices = cards.flatMap(guides);
    const high = maxBuyCents != null ? Math.ceil(ebayPriceCap(maxBuyCents) / 100) : Math.ceil(Math.max(...prices));
    return listingParameters(query, "newlyListed", { kind: "raw" }, `,price:[${Math.floor(Math.min(...prices) * TOO_CHEAP)}..${high}],priceCurrency:USD`);
}
function listingParameters(q: string, sort: "price" | "newlyListed", target: FlipKind, range: string): URLSearchParams {
    return new URLSearchParams({
        q, category_ids: "183454", sort,
        // Sellers in the US only, so no copy arrives with an import charge the listing didn't show.
        filter: `buyingOptions:{FIXED_PRICE},deliveryCountry:US,itemLocationCountry:US,conditionIds:{${target.kind === "raw" ? "4000" : "2750"}}${range}`,
        limit: String(FLIP_PAGE_SIZE),
    });
}
