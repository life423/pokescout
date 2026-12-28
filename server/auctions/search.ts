import type { CardSearchRequest } from "../../shared/card-search.ts";
import { sellerSetName } from "../../shared/sets.ts";

// The one eBay Browse query behind Auctions: live auctions for the card that end within the
// window, soonest first. Each page is one call against the search's 30-call cap.

export const AUCTION_PAGE_SIZE = 200;
export const AUCTION_PAGES = 2;
export { AUCTION_REVIEW_LIMIT } from "../../shared/auctions/types.ts";

/** Browse requires every word, so the query names the card and its number or set (any of them), as Find does. */
export function auctionQuery(request: Required<CardSearchRequest>): string {
    const printing = [request.number, request.set && sellerSetName(request.set)].filter(Boolean);
    const alternatives = printing.length > 1 ? `(${printing.join(",")})` : printing[0] ?? "";
    return [request.name, alternatives, request.grader === "raw" ? "" : `${request.grader} ${request.grade}`].filter(Boolean).join(" ");
}

export function auctionParameters(request: Required<CardSearchRequest>, now: Date, windowHours: number, page: number): URLSearchParams {
    const until = new Date(now.getTime() + windowHours * 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    // Ungraded (4000) or graded (2750) card condition IDs, as Find uses.
    const holder = request.grader === "raw" ? "4000" : "2750";
    return new URLSearchParams({
        q: auctionQuery(request), category_ids: "183454", sort: "endingSoonest",
        filter: `buyingOptions:{AUCTION},deliveryCountry:US,conditionIds:{${holder}},itemEndDate:[..${until}]`,
        limit: String(AUCTION_PAGE_SIZE), offset: String(page * AUCTION_PAGE_SIZE),
    });
}

export interface AuctionSummary { itemId: string; title?: string; buyingOptions?: string[]; itemGroupType?: string; itemEndDate?: string }

/** Auctions still running inside the window, one per item, soonest first (then by item ID, so eBay's order never decides). */
export function auctionsInWindow<T extends AuctionSummary>(items: readonly T[], now: Date, windowHours: number): T[] {
    const start = now.getTime(), end = start + windowHours * 3_600_000, seen = new Set<string>();
    return items.filter(item => {
        const ends = Date.parse(item.itemEndDate ?? "");
        if (seen.has(item.itemId) || !/^v1\|\d{9,15}\|0$/.test(item.itemId) || item.itemGroupType || !item.buyingOptions?.includes("AUCTION") ||
            !(ends > start && ends <= end)) return false;
        seen.add(item.itemId);
        return true;
    }).sort((a, b) => Date.parse(a.itemEndDate!) - Date.parse(b.itemEndDate!) || a.itemId.localeCompare(b.itemId));
}

/** Spend the limited photo checks on the most useful auctions first: lower ranks go first, and the order within a rank is kept. */
export function checkOrder<T>(rows: readonly T[], rank: (row: T) => number): T[] {
    return rows.map(row => ({ row, rank: rank(row) })).sort((a, b) => a.rank - b.rank).map(entry => entry.row);
}

const FOREIGN = /\b(?:japanese|japan|jpn|korean|chinese|german|french|italian|spanish|portuguese)\b/i;

/** The title names the card in English and, when the search has one, its number. */
export function titleNamesCard(title: string, request: Required<CardSearchRequest>): boolean {
    const number = request.number.split("/")[0]!.trim().replace(/^0+(?=\d)/, "").replace(/[^a-z0-9]/gi, "");
    return title.toLowerCase().includes(request.name.trim().toLowerCase()) && !FOREIGN.test(title) &&
        (!number || new RegExp(`(?<![a-z0-9])0*${number}(?![a-z0-9])`, "i").test(title));
}

/** An anniversary reprint has the original's name and number. A half of all "Charizard 4/102" auctions were one on Dec 26 2026. */
const REPRINT = /\b(?:celebrations?|(?:25|30)th(?: anniversary)?|anniversary|classic collection|metal)\b/i;
function namesOtherRelease(title: string, request: Required<CardSearchRequest>): boolean {
    if (REPRINT.test(title) && !REPRINT.test(`${request.name} ${request.set}`)) return true;
    const plain = (number: string) => number.replace(/\s/g, "").replace(/(^|\/)0+(?=\d)/g, "$1");
    const printed = title.match(/\b\d+\s*\/\s*\d+\b/g) ?? [];
    return /^\d+\/\d+$/.test(request.number) && printed.length > 0 && !printed.some(number => plain(number) === plain(request.number));
}

/** The title names the card, in English, and no other release of it. */
export const likelyTitle = (title: string, request: Required<CardSearchRequest>) =>
    title.toLowerCase().includes(request.name.trim().toLowerCase()) && !FOREIGN.test(title) && !namesOtherRelease(title, request);

/** Title hints only decide which auctions get the photo check first (as in Find): titles naming
 * the card in English, and no other release of it, go ahead of the rest, soonest first within each group. Nothing is thrown out. */
export function byTitleHint<T extends { title: string }>(rows: readonly T[], request: Required<CardSearchRequest>): T[] {
    const likely = (row: T) => likelyTitle(row.title, request);
    return [...rows.filter(likely), ...rows.filter(row => !likely(row))];
}
