import type { CardSearchRequest, SearchListing } from "../../../shared/card-search.ts";
import { plainText } from "../../../shared/text.ts";
import { claimsFirstEdition } from "../listing-title.ts";
import { GRADE_WORDS } from "./label-read.ts";

// Every rule a graded search applies to a seller's title, in one place. Titles are
// seller text: they can skip a copy only when they name a different product, move a
// copy back in line, or keep a copy whose photo reading looks wrong. They never
// exclude a copy over its grade or language.

/** The listing title names the requested grader and grade together ("PSA 9", "PSA Mint 9"). */
export function titleClaimsSlab(title: string, criteria: Required<CardSearchRequest>) {
    const grade = criteria.grade.replace(".", "\\.");
    return new RegExp(`\\b${criteria.grader}\\b(?:\\s+(?:${GRADE_WORDS}))?\\s*${grade}(?![\\d.])`, "i").test(title);
}

/** Titles that name a different product than a trading card from the requested set:
 * other card makers and promotions, a later reprint set or its numbering. Andrew chose
 * (Dec 17) to skip these before the photo check; in a live Blastoise search 66 of the 183
 * listings cheaper than the picks named one, and none were genuine. Seller text about
 * grade or language never skips a copy. */
const OTHER_PRODUCTS: [RegExp, string, RegExp?][] = [
    [/\btopps\b/, "Topps"], [/\bburger king\b/, "Burger King"], [/\brummy\b/, "Rummy"], [/\bmerlin\b/, "Merlin"],
    [/\b(?:action )?flipz\b/, "Flipz"],
    [/\b(?:celebrations?|classic coll(?:ection)?|25th anniversary)\b/, "Celebrations", /celebrations?|classic collection|25th/],
    // Its code for the 2026 reprints, which keep the original's number: "Magikarp Holofoil [30C - 203/193]". Sellers also write
    // "30th Anniversary" on ordinary cards, so the photos settle those.
    [/\b30c\b/, "30th Celebration", /30th|30c|celebration/],
    [/\bbase (?:set )?(?:2|ii)\b/, "Base Set 2", /\bbase (?:set )?(?:2|ii)\b/],
];
export function namedOtherProduct(row: SearchListing, criteria: CardSearchRequest): string | null {
    // Fractions and "#2" stay one word, so "Base Set 2/102" or "Base Set #2" never reads as Base Set 2.
    const title = plainText(row.title.replace(/(\d+)\s*\/\s*(\d+)/g, "$1of$2").replace(/#\s*(\d+)/g, "no$1")), set = plainText(criteria.set ?? "");
    for (const [pattern, product, requested] of OTHER_PRODUCTS) {
        const match = pattern.exec(title);
        // "not Celebrations" or "no Topps" says the opposite.
        if (match && !(requested?.test(set)) && !/\b(?:not|no|non|vs)\s+(?:\w+\s+)?$/.test(title.slice(0, match.index))) return product;
    }
    return null;
}
export function titleNamesOtherProduct(row: SearchListing, criteria: CardSearchRequest): string | null {
    const product = namedOtherProduct(row, criteria);
    if (product) return product;
    // A later set's numbering, such as 2/130 for Base Set 2, when another total was requested.
    const total = criteria.number?.match(/\/\s*(\d+)/)?.[1];
    const other = total && [...row.title.matchAll(/\b\d{1,3}\s*\/\s*(\d{2,3})\b/g)].find(match => match[1] !== total && Number(match[1]) >= 30 && Number(match[1]) > Number(match[0].split("/")[0]));
    return other ? `card ${other[0].replace(/\s+/g, "")}` : null;
}

const YEAR = /\b(19[5-9]\d|20[0-4]\d)\b/g;
/** Seller wording that suggests another printing. It only moves a listing back
 * in line for its photo check; the photos decide. */
export function sellerSuggestsOtherPrinting(row: SearchListing, criteria: CardSearchRequest) {
    const title = row.title.normalize("NFKC");
    if (/\b(?:japanese|japan|jpn|jp)\b/i.test(title) || /[\u3040-\u30ff\u4e00-\u9faf]/.test(title)) return true;
    const years = [...title.matchAll(YEAR)].map(match => Number(match[1]));
    return Boolean(criteria.year && years.length && !years.includes(criteria.year) && years.every(year => year > criteria.year! + 1));
}

/** A 1st Edition search checks titles that say so before the rest. A silent title stays in line: some sellers leave the edition out. */
export const lacksRequestedEdition = (row: SearchListing, criteria: CardSearchRequest) =>
    criteria.edition === "first-edition" && !claimsFirstEdition(row.title);
