import type { IdentityField } from "../../shared/listing-review.ts";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import { compareCardNumbers, normalizeCardNumber } from "../../shared/card-number.ts";
import { plainText as norm } from "../../shared/text.ts";

// How an identity value from a photo, title or item specific is normalized and
// compared with the request. Shared by listing review and the slab evidence rules.

export function explicitBaseSetEdition(value: string): string | null {
    const match = norm(value).match(/^base(?: set)? (unlimited|shadowless|(?:1st|first) edition)(?: edition)?$/);
    if (!match) return null;
    return /^(?:1st|first)/.test(match[1]) ? "first-edition" : match[1];
}

const EX_EXPANSIONS = new Map([["dragon", "EX Dragon"], ["sandstorm", "EX Sandstorm"], ["hidden legends", "EX Hidden Legends"]]);

/** Only whole expansion names, before any catalog helper drops qualifiers. */
export function exExpansionName(value: string): string | undefined {
    return EX_EXPANSIONS.get(norm(value).replace(/^(?:pokemon )?(?:ex )?/, ""));
}

// Consume the complete qualifier before matching bare "holo". The title
// reader keeps the original span so the evidence and normalized value agree.
const reverseSuffix = /(?:\s*\(\s*(?:reverse|rev)\.?\s*\)|\s*\[\s*(?:reverse|rev)\.?\s*\]|[\s\u2010-\u2015-]+(?:reverse|rev)\b)/i;
const foil = /(?:holo(?:graphic|foil)?|foil)\b/i;
const explicitFinish = String.raw`\b(?:(?:reverse|rev\.?|non)[\s\u2010-\u2015-]*${foil.source}|(?:(?:regular|normal)[ -]+)?${foil.source}${reverseSuffix.source}?)`;
export const TITLE_FINISH = new RegExp(explicitFinish, "gi");
export const REQUEST_FINISH = new RegExp(explicitFinish + "|\\breverse\\b", "gi");

export function normalizedValue(field: IdentityField, value: string): string {
    // Preserve printed forms before ASCII normalization drops the symbols.
    if (field === "name") return norm(value.replace(/♀/g, " female ").replace(/♂/g, " male ")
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
        const expansion = exExpansionName(value);
        if (expansion) return norm(expansion);
        const aliases: Record<string, string> = { base: "base set", "scarlet violet 151": "151", "sv 151": "151", "sv3 5 151": "151",
            "sword shield evolving skies": "evolving skies", "swsh evolving skies": "evolving skies", "swsh07 evolving skies": "evolving skies" };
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
    if (field !== "number") return normalizedValue(field, observed) === normalizedValue(field, wanted);
    const a = normalizeCardNumber(observed), b = normalizeCardNumber(wanted);
    return compareCardNumbers(observed, wanted) === true && (b?.total == null || a?.total === b.total && a?.totalPrefix === b.totalPrefix);
}
export function conflicts(field: IdentityField, a: string, b: string): boolean {
    // A missing denominator is incomplete evidence, never a different card by itself.
    if (field === "number") return compareCardNumbers(a, b) === false;
    return !same(field, a, b);
}
