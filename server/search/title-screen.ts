import type { CardSearchRequest, SearchListing } from "../../shared/card-search.ts";
import { normalizeCardNumber } from "../../shared/card-number.ts";
import { plainText } from "../../shared/text.ts";
import { namedOtherProduct } from "./graded/title-rules.ts";
import { claimsFirstEdition, numberInTitle } from "./listing-title.ts";

// Titles that plainly name another card, so an ungraded search doesn't pay for a photo check of them. Each rule was
// measured on 130 saved searches against what the photos went on to show. Rules that would have skipped right cards are
// left out: Base Set 2, another set's total ("Alakazam 1/102 Base Set 2"), reverse holo, grades ("PSA 1 contender") and EX or GX.

// Short tags and foreign words were measured the same way. "DE", "IT", "carta" and "edizione" alone are left out: English cards use them too.
const LANGUAGES = /\b(japanese|japenese|japan|jpn|jap|jp|sv2a|korean|kor|kr|chinese|german|ger|deutsche?|french|fr|italian|italian[oa]|ita|prima edizione|spanish|portuguese|dutch)\b/;
const ENGLISH = /\b(?:english|eng|inglese)\b/;
const FOREIGN_SCRIPT = /[\u3040-\u30ff\u4e00-\u9faf\uac00-\ud7af]/;

/** One digit changed, added or left out, as in 11/111 or 124/102 for 10/111 and 24/102. */
function oneDigitOff(a: string, b: string): boolean {
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    if (long.length - short.length > 1) return false;
    let at = 0;
    while (at < short.length && short[at] === long[at]) at++;
    return short.slice(short.length === long.length ? at + 1 : at) === long.slice(at + 1);
}

/** The title's card number, when every one it gives is another card's. Small totals are grades, counts and dates. A title that
 * also names the requested card stays when the number looks mistyped: one digit off, or a total that isn't the named set's. */
function otherCardNumber(row: SearchListing, criteria: CardSearchRequest): string | null {
    const wanted = normalizeCardNumber(criteria.number), title = plainText(row.title);
    if (wanted?.number == null || wanted.total == null) return null;
    const numbers = numberInTitle(row.title).map(text => ({ text, read: normalizeCardNumber(text)! }))
        .filter(({ read }) => read.number != null && read.total != null && read.total > 31);
    const named = title.includes(plainText(criteria.name)), inSet = Boolean(criteria.set) && title.includes(plainText(criteria.set!));
    const another = numbers.length > 0 && numbers.every(({ read }) => {
        if (read.number === wanted.number && read.numberPrefix === wanted.numberPrefix) return false;
        const sameTotal = read.total === wanted.total && read.totalPrefix === wanted.totalPrefix;
        return !named || (sameTotal ? !oneDigitOff(String(read.number), String(wanted.number)) : !inSet);
    });
    return another ? numbers[0]!.text.replace(/\s+/g, "") : null;
}

/** Older Japanese cards print a Pokedex number instead of a set number, and sellers copy it: "Slowking No.199". */
function pokedexNumber(row: SearchListing, criteria: CardSearchRequest): boolean {
    const wanted = normalizeCardNumber(criteria.number), named = /\bno\.?\s*(\d{3})\b/i.exec(row.title);
    return wanted?.total != null && named != null && Number(named[1]) !== wanted.number && !numberInTitle(row.title).length;
}

/** Some Unlimited Jungle holos were printed without the set symbol. Collectors count and price that error as its own card. Only
 * Jungle has it: Base Set prints no symbol at all, and sellers say so of ordinary copies. */
const NO_SYMBOL = /\b(?:no|missing|without)(?: the)?(?: jungle| set| expansion)? symbol\b/;

/** Why the title names a card other than the one requested, or null when the photos should decide. */
export function titleNamesOtherCard(row: SearchListing, criteria: CardSearchRequest): string | null {
    if (criteria.grader && criteria.grader !== "raw") return null;
    const title = plainText(row.title), language = LANGUAGES.exec(title);
    const denied = language && /\b(?:not|no|non)\s+$/.test(title.slice(0, language.index));
    if ((language && !denied || FOREIGN_SCRIPT.test(row.title) || pokedexNumber(row, criteria)) && !ENGLISH.test(title)) return "The title says this card isn't in English.";
    const number = otherCardNumber(row, criteria);
    if (number) return `The title names card ${number}, a different card.`;
    const product = criteria.set ? namedOtherProduct(row, criteria) : null;
    // Sellers mix up Base Set and Base Set 2, so the photos settle those.
    if (product && product !== "Base Set 2") return `The title names ${product}, a different product.`;
    if (plainText(criteria.set ?? "") === "jungle" && NO_SYMBOL.test(title)) return "The title says this is the No Symbol error card, a different printing.";
    if (criteria.edition === "unlimited" && claimsFirstEdition(row.title) && !/\bunlimited\b/.test(title)) return "The title says 1st Edition. You asked for Unlimited.";
    return null;
}
