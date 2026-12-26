import type { ListingReview } from "../../shared/listing-review.ts";
import { sellerDamageWarning } from "../../shared/condition-wording.ts";
import { SELLER_NOTE } from "../../shared/ebay-condition-notes.ts";
import { structuralDamage } from "../search/structural-damage.ts";
import { foreignCrease } from "./foreign-crease.ts";

export function sellerDisclosesCardTape(notes: readonly string[]): boolean {
    return notes.some(note => note.split(/[.!?;]|\b(?:but|however)\b/i).some(part =>
        !/\b(?:no|not|without|possible|may|might|could|if|sleeve|holder|toploader|case|packaging|shipping|envelope|box)\b/i.test(part) &&
        /\b(?:taped|tape (?:repair|on (?:the )?(?:card|front|back|corner|edge))|repaired with tape)\b/i.test(part.replace(/\btaped between (?:two |2 )?(?:pieces of )?cardboard\b/gi, ""))));
}

export function sellerDisclosesCardInk(notes: readonly string[]): boolean {
    return notes.some(note => note.replace(/played(?=(?:ink|no\s+ink|pen|marker)\b)/gi, "played ").split(/[.!?;]|\b(?:but|however)\b/i).some(clause =>
        !/\b(?:no|not|never|without|free of|free from|may|might|could|possible|possibly|if|guide|example|sleeve|holder|case|slab|toploader|box|packaging|factory|print(?:ing)?|error)\b/i.test(clause) &&
        /\b(?:inked (?:edges?|corners?|borders?)|(?:ink|pen|marker)(?: marks?)? on (?:the )?(?:back|front|card|edge|corner|border))\b/i.test(clause)));
}

export { listedAsDamaged } from "../../shared/condition-wording.ts";

/** A specific defect can contradict near mint. A seller's condition label alone cannot. */
export function sellerDisclosesMintConflict(notes: readonly string[]): boolean {
    return notes.some(note => stripInspectionAdvice(note).split(/[.!?;]|\b(?:but|however)\b/i).some(part =>
        !/\b(?:no|not|never|without|free of|free from|may|might|could|possible|possibly|if|check|inspect|look for|guide|example|sleeve|holder|case|box|packaging|top[ -]?loader|slab)\b/i.test(part) &&
        ((/\bwhitening\b/i.test(part) && /\b(?:edges?|corners?|borders?|back|front|card)\b/i.test(part)) ||
         (/\bedge[ -]wear\b/i.test(part) && /\bsurface scratch(?:es|ing)?\b/i.test(part)))));
}

/** Only a direct condition statement about this copy qualifies. */
export function sellerDisclosesDamagedCondition(notes: readonly string[]): boolean {
    return notes.some(note => note.split(/[.!?;]|\b(?:but|however)\b/i).some(clause =>
        !/\b(?:no|not|never|without|may|might|could|possible|possibly|if|guide|example|sleeve|holder|case|slab|toploader|box|packaging)\b/i.test(clause) &&
        (/^\s*(?:seller description:\s*)?(?:(?:(?:this|the) )?(?:card|copy) is )?(?:damaged|dmg)\s*$/i.test(clause) ||
        /\b(?:in\s+(?:heavily[ -]played\s*\/\s*)?(?:damaged|dmg)\s+condition|condition(?:\s*[:–—-]\s*|\s+)(?:damaged|dmg)(?!\s+(?:during|in transit)))\b/i.test(clause))));
}

/** A specific seller disclosure is a reason to resolve a contradiction, not
 * a photograph or a numerical grade. Ignore speculative and negated language. */
// Also used on saved seller notes from earlier searches.
export function stripInspectionAdvice(text: string): string {
    return text.replace(/^(?:seller description:\s*)?[-\u2022*]?\s*creasing\s+(?:(?:&|and)\s+)?structural integrity\s*:\s*/i, "")
        .replace(/\b(?:check the back and edges for whitening,? and )?(?:view|inspect|check) the surface (?:at an angle )?for (?:dents? or creases?|creases? or dents?)(?=[,.!;]|$)/gi, "").trim();
}

/** Titles often have no commas: "LP+ Back indentation No Crease" names one flaw and rules out another. */
const FLAW_THEN_DENIAL = /\b(creas(?:e[ds]?|ing)|bends?|bent|dent(?:s|ed)?|indent(?:s|ed|ations?)?|wrinkl(?:e[ds]?|ing)|folds?|folded)\s+(?=(?:no|without)\s+(?:creas|bend|dent|indent|wrinkl|fold|scratch|scuff|stain|tear|rip|whiten))/gi;

export function sellerDisclosesCardCrease(notes: readonly string[]): boolean {
    return notes.some(note => {
        // "Little crease on right corner, no bends": what a seller goes on to rule out doesn't take back the crease.
        const text = stripInspectionAdvice(note).replace(/\bto prevent bending\b/gi, "").replace(/\s*,?\s*(?:,|\band\b)\s*(?=(?:no|without)\s+\w)/gi, "; ").replace(FLAW_THEN_DENIAL, "$1; ");
        return structuralDamage(text) || foreignCrease(note.replace(SELLER_NOTE, ""));
    });
}

/** A card peel needs a photographic resolution before it can be recommended.
 * A title such as "HP (Small Peel)" is a disclosure, not a numeric grade. */
export function sellerDisclosesCardPeel(notes: readonly string[]): boolean {
    return notes.some(note => note.split(/[.!?;]|\b(?:but|however)\b/i).some(clause => {
        const text = clause.toLowerCase();
        if (/\b(?:no|not|never|without|free of|free from|may|might|could|possible|possibly|if|sleeve|holder|case|slab|toploader|sticker)\b/.test(text)) return false;
        if (/\b(?:corners?|edges?|surface)\s+(?:(?:is|are)\s+)?lifting\b|\blifting\s+(?:on|at|along)\s+(?:the\s+)?(?:corners?|edges?|surface)\b/.test(text)) return true;
        return /\b(?:small|minor|light|slight|visible|noticeable|surface|card|corner|edge)\s+peel(?:ing|ed)?\b|\bpeel(?:ing|ed)?\s+(?:on|at|of)\s+(?:the\s+)?(?:card|corner|edge|surface)\b/.test(text);
    }));
}

/** Explicit physical damage must not be mistaken for delivery instructions. */
export function sellerDisclosesSevereDamage(notes: readonly string[]): boolean {
    return notes.some(note => note.replace(/\b(?:attack|text|ability|weakness|resistance) box\b/gi, "card").split(/[.!?;]|\b(?:but|however)\b/i).some(part =>
        !/\b(?:no|not|without|never|free of|free from|possible|possibly|may|might|could|if|guide|example|sleeve|holder|case|box|packaging|shipping|transit|policy|prevent|protection|wear and tear)\b/i.test(part) &&
        (/\b(?:paper|surface|ink)[- ]loss\b/i.test(part) && !/\b(?:check|inspect|look)\b[^,;]*\bfor (?:paper|surface|ink)[- ]loss\b/i.test(part) ||
        /\b(?:(?:water(?:log(?:ged)?)?|liquid) damage(?:d)?|(?:small |visible |edge |corner |surface )?(?:tear(?:ing)?|rip(?:ping)?) (?:in|on|along|at|through) (?:the )?(?:(?:upper|lower|top|bottom|left|right)[ -]){0,2}(?:card|front|back|edge|corner)|(?:torn|ripped|trimmed) (?:card|corner|edge)|card (?:is |was |has been )?(?:torn|ripped|trimmed))\b/i.test(part))));
}

// A strong mismatch plus an unresolved mark needs a closer view. This only
// affects selection and price deferral. Seller text cannot set a photo grade.
export function unresolvedEdgeMark(review: ListingReview, title: string, label?: string | null): boolean {
    const assessment = review.conditionAssessment;
    if (!assessment || assessment.confidence === "high" || !sellerDamageWarning(title, label) ||
        !["lightly-played", "near-mint", "mint"].includes(assessment.condition ?? "")) return false;
    return assessment.findings.some(f => f.photoIndices.length > 0 && ["front", "back", "edges", "corners"].includes(f.area) &&
        f.severity !== "none-visible" && f.detail.split(/[.!?;]/).some(part =>
            /\b(?:mark|line)s?\b/i.test(part) && /\b(?:edge|border|corner)s?\b/i.test(part) &&
            !/\b(?:no|without|reflection|glare|print line|sleeve)\b/i.test(part)));
}
