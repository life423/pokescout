import { FINISH_WORDS } from "../../shared/search-words.ts";
import { printedName } from "../identity/catalog-name.ts";
import type { IdentityField } from "../../shared/listing-review.ts";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import { compareCardNumbers, normalizeCardNumber } from "../../shared/card-number.ts";
import { plainText as norm } from "../../shared/text.ts";
import { knownExpansionName, setsAgree } from "../../shared/sets.ts";

// How an identity value from a photo, title or item specific is normalized and
// compared with the request. Shared by listing review and the slab evidence rules.

export function explicitBaseSetEdition(value: string): string | null {
    const match = norm(value).match(/^base(?: set)? (unlimited|shadowless|(?:1st|first) edition)(?: edition)?$/);
    if (!match) return null;
    return /^(?:1st|first)/.test(match[1]) ? "first-edition" : match[1];
}

// The title reader keeps the original span so the evidence and normalized value agree.
export const TITLE_FINISH = new RegExp(FINISH_WORDS, "gi");
export const REQUEST_FINISH = new RegExp(FINISH_WORDS + "|\\breverse\\b", "gi");

export function normalizedValue(field: IdentityField, value: string): string {
    // Preserve printed forms before ASCII normalization drops the symbols.
    if (field === "name") return norm(printedName(value).replace(/♀/g, " female ").replace(/♂/g, " male ")
        .replace(/[★☆]/g, " star ").replace(/δ/gi, " delta "));
    const text = norm(value);
    if (field === "finish") {
        if (/\b(?:reverse|rev) ?(?:holo|holofoil|holographic|foil)\b|\b(?:holo|holofoil|holographic|foil) (?:reverse|rev)\b/.test(text)) return "reverse-holo";
        if (/\bnon ?(?:holo|holofoil|holographic|foil)\b/.test(text)) return "non-holo";
        if (/\b(?:regular|normal) (?:holo|holofoil|holographic|foil)\b/.test(text)) return "holo";
        if (/\b(?:normal|regular)\b/.test(text)) return "non-holo";
        if (/\b(?:holo|holofoil|holographic|foil)\b/.test(text)) return "holo";
    }
    if (field === "edition") {
        if (/\b(?:1st|first) edition\b/.test(text)) return "first-edition";
        if (/\bshadowless\b/.test(text)) return "shadowless";
        if (/\bunlimited\b/.test(text)) return "unlimited";
    }
    if (field === "set") {
        // Sellers often include the printing in the set name. Compare the set
        // separately; reconciliation retains that explicit edition as evidence.
        if (explicitBaseSetEdition(value)) return "base set";
        const expansion = knownExpansionName(value);
        if (expansion) return norm(expansion);
        const aliases: Record<string, string> = { base: "base set", "scarlet violet 151": "151", "sv 151": "151", "sv3 5 151": "151", "sv scarlet violet 151": "151" };
        return aliases[text] ?? text;
    }
    if (field === "grader" && ["ungraded", "no"].includes(text)) return "raw";
    if (field === "grader") {
        if (/\bpsa\b|professional sports authenticator/.test(text)) return "psa";
        if (/\bcgc\b|certified guaranty company/.test(text)) return "cgc";
        if (/\bbgs\b|beckett/.test(text)) return "bgs";
        // "raw in sleeve/top loader" describes the holder of a raw card; it is not another grader.
        if (/\b(?:raw|ungraded|unslabbed|not graded)\b/.test(text)) return "raw";
    }
    if (field === "grade") return value.match(/^(\d{1,2}(?:\.5)?)(?:\s|$)/)?.[1] ?? text;
    return text;
}
export function normalizeObservedFinish(value: string | undefined): Exclude<NonNullable<CardSearchRequest["finish"]>, "any"> | undefined {
    const normalized = value ? normalizedValue("finish", value) : undefined;
    return normalized === "holo" || normalized === "reverse-holo" || normalized === "non-holo" ? normalized : undefined;
}
export function same(field: IdentityField, observed: string, wanted: string): boolean {
    if (field === "set" && setsAgree(observed, wanted)) return true;
    if (field !== "number") return normalizedValue(field, observed) === normalizedValue(field, wanted);
    const a = normalizeCardNumber(observed), b = normalizeCardNumber(wanted);
    return compareCardNumbers(observed, wanted) === true && (b?.total == null || a?.total === b.total && a?.totalPrefix === b.totalPrefix);
}
export function conflicts(field: IdentityField, a: string, b: string): boolean {
    // A missing denominator is incomplete evidence, never a different card by itself.
    if (field === "number") return compareCardNumbers(a, b) === false;
    // "Neo" alone names the series, not another set than Neo Genesis.
    if (field === "set" && [[a, b], [b, a]].some(([series, set]) => ["neo", "gym", "ex"].includes(norm(series!)) && norm(set!).startsWith(norm(series!) + " "))) return false;
    return !same(field, a, b);
}
/** Whether two readings of one listing can't both be right. A card's copyright and release years differ, and eBay's details often say 1999 for a
 * card its seller titles 2000. Years more than four apart disagree, such as a 2016 card and its 2021 reprint. A range such as 1995-2000 is one reading. */
export function disagree(field: IdentityField, a: string, b: string): boolean {
    if (field !== "year") return conflicts(field, a, b);
    const span = (value: string) => {
        const years = (value.match(/\b(?:19|20)\d\d\b/g) ?? []).map(Number);
        return years.length ? { from: Math.min(...years), to: Math.max(...years) } : null;
    };
    const left = span(a), right = span(b);
    return left && right ? Math.max(left.from - right.to, right.from - left.to) > 4 : conflicts(field, a, b);
}
