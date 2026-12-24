import { normalizeCardNumber } from "../../shared/card-number.ts";
import { sellerSetName } from "../../shared/sets.ts";
import type { CardPrinting } from "../../shared/market-value.ts";
import { EbayError } from "../ebay/api.ts";
import { EBAY_SEARCH_CALL_CAP } from "../ebay/search-budget.ts";
import { createLimiter } from "../lib/concurrency.ts";
import { canonicalCatalogName } from "../identity/catalog-name.ts";
import { knownByName, TOO_CHEAP, type FlipKind, type FlipPrinting } from "./match.ts";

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
    if (knownByName(name)) return canonicalCatalogName(name) + (target.kind === "graded" ? ` ${target.grader} ${target.grade}` : "");
    const slab = target.kind === "graded" ? ` ${target.grader} ${target.grade}` : "";
    // A promo's number ("SWSH020") names its set, and sellers rarely write the catalog's name for it.
    const printing = /^[a-z]{2,}\d+$/i.test(number) ? number : number.includes("/") ? `(${numbers(number).join(",")})` : `${number} ${sellerSetName(set).replace(/[^\p{L}\p{N}&' ]+/gu, " ")}`;
    return `${canonicalCatalogName(name)} ${printing}${slab}`.replace(/\s+/g, " ").slice(0, MAX_QUERY);
}
export function flipParameters(card: FlipCandidate, target: FlipKind): URLSearchParams {
    const prices = guides(card);
    // Far below the cheapest price are proxies, code cards and other cards; far above the best one nothing affects a flip.
    const low = Math.floor(Math.min(...prices) * (target.kind === "raw" ? TOO_CHEAP : .25)), high = target.kind === "raw" ? Math.ceil(worth(card) * 1.5) : "";
    const range = prices.length ? `,price:[${low}..${high}],priceCurrency:USD` : "";
    return listingParameters(flipQuery(card.printings[0]!.printing, target), "price", target, range);
}
/** The newest listings of a group of cards. */
export function newestParameters({ query, cards }: { query: string; cards: readonly FlipCandidate[] }): URLSearchParams {
    const prices = cards.flatMap(guides);
    return listingParameters(query, "newlyListed", { kind: "raw" }, `,price:[${Math.floor(Math.min(...prices) * TOO_CHEAP)}..${Math.ceil(Math.max(...prices))}],priceCurrency:USD`);
}
type CardGroup = ReturnType<typeof numberGroups>[number];
/** Reads one page per group. eBay refuses a search that matches too much ("too large to return"), so a refused group is read
 * again as two halves, down to single cards, for as long as `spare` extra calls last. `refused` counts the cards left unread. */
export async function readGroups<T>(groups: readonly CardGroup[], read: (group: CardGroup) => Promise<T>, spare: number): Promise<{ pages: { group: CardGroup; page: T }[]; calls: number; refused: number }> {
    const limit = createLimiter(3);
    let calls = 0, refused = 0, extra = spare;
    const readOne = async (group: CardGroup): Promise<{ group: CardGroup; page: T }[]> => {
        try { return [{ group, page: await limit(() => { calls++; return read(group); }) }]; }
        catch (error) {
            if (!(error instanceof EbayError) || error.status !== 400) throw error;
            const middle = Math.ceil(group.cards.length / 2), halves = [group.cards.slice(0, middle), group.cards.slice(middle)].flatMap(numberGroups);
            if (group.cards.length < 2 || extra < halves.length) { refused += group.cards.length; return []; }
            extra -= halves.length;
            return (await Promise.all(halves.map(readOne))).flat();
        }
    };
    const pages = (await Promise.all(groups.map(readOne))).flat();
    return { pages, calls, refused };
}
/** A group of cards' auctions that end by `until`, soonest first. */
export function endingParameters({ query, cards }: { query: string; cards: readonly FlipCandidate[] }, until: Date): URLSearchParams {
    const range = `,price:[..${Math.ceil(Math.max(...cards.map(worth)))}],priceCurrency:USD,itemEndDate:[..${until.toISOString().replace(/\.\d{3}Z$/, "Z")}]`;
    return listingParameters(query, "endingSoonest", { kind: "raw" }, range, "AUCTION");
}
function listingParameters(q: string, sort: "price" | "newlyListed" | "endingSoonest", target: FlipKind, range: string, option: "FIXED_PRICE" | "AUCTION" = "FIXED_PRICE"): URLSearchParams {
    return new URLSearchParams({
        q, category_ids: "183454", sort,
        // Sellers in the US only, so no copy arrives with an import charge the listing didn't show.
        filter: `buyingOptions:{${option}},deliveryCountry:US,itemLocationCountry:US,conditionIds:{${target.kind === "raw" ? "4000" : "2750"}}${range}`,
        limit: String(FLIP_PAGE_SIZE),
    });
}
