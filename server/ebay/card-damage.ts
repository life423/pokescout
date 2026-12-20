import { structuralDamage } from "../search/structural-damage.ts";

export function sellerDisclosesCardTape(notes: readonly string[]): boolean {
    return notes.some(note => note.split(/[.!?;]|\b(?:but|however)\b/i).some(part =>
        !/\b(?:no|not|without|possible|may|might|could|if|sleeve|holder|toploader|case|packaging|shipping|envelope|box)\b/i.test(part) &&
        /\b(?:taped|tape (?:repair|on (?:the )?(?:card|front|back|corner|edge))|repaired with tape)\b/i.test(part.replace(/\btaped between (?:two |2 )?(?:pieces of )?cardboard\b/gi, ""))));
}

export function sellerDisclosesCardInk(notes: readonly string[]): boolean {
    return notes.some(note => note.split(/[.!?;]|\b(?:but|however)\b/i).some(clause =>
        !/\b(?:no|not|never|without|free of|free from|may|might|could|possible|possibly|if|guide|example|sleeve|holder|case|slab|toploader|box|packaging|factory|print(?:ing)?|error)\b/i.test(clause) &&
        /\b(?:inked (?:edges?|corners?|borders?)|(?:ink|pen|marker)(?: marks?)? on (?:the )?(?:back|front|card|edge|corner|border))\b/i.test(clause)));
}

export { listedAsDamaged } from "../../shared/condition-wording.ts";

/** Only a direct condition statement about this copy qualifies. */
export function sellerDisclosesDamagedCondition(notes: readonly string[]): boolean {
    return notes.some(note => note.split(/[.!?;]|\b(?:but|however)\b/i).some(clause =>
        !/\b(?:no|not|never|without|may|might|could|possible|possibly|if|guide|example|sleeve|holder|case|slab|toploader|box|packaging)\b/i.test(clause) &&
        (/^\s*(?:seller description:\s*)?(?:(?:(?:this|the) )?(?:card|copy) is )?(?:damaged|dmg)\s*$/i.test(clause) ||
        /\b(?:in\s+(?:heavily[ -]played\s*\/\s*)?(?:damaged|dmg)\s+condition|condition\s*[:–—-]\s*(?:damaged|dmg))\b/i.test(clause))));
}

/** A specific seller disclosure is a reason to resolve a contradiction, not
 * a photograph or a numerical grade. Ignore speculative and negated language. */
// Also used on saved seller notes from earlier searches.
export function stripInspectionAdvice(text: string): string {
    return text.replace(/^(?:seller description:\s*)?[-\u2022*]?\s*creasing\s+(?:(?:&|and)\s+)?structural integrity\s*:\s*/i, "")
        .replace(/\b(?:check the back and edges for whitening,? and )?(?:view|inspect|check) the surface (?:at an angle )?for (?:dents? or creases?|creases? or dents?)(?=[,.!;]|$)/gi, "").trim();
}

export function sellerDisclosesCardCrease(notes: readonly string[]): boolean {
    return notes.some(note => structuralDamage(stripInspectionAdvice(note).replace(/\bto prevent bending\b/gi, "")));
}

/** A card peel needs a photographic resolution before it can be recommended.
 * A title such as "HP (Small Peel)" is a disclosure, not a numeric grade. */
export function sellerDisclosesCardPeel(notes: readonly string[]): boolean {
    return notes.some(note => note.split(/[.!?;]|\b(?:but|however)\b/i).some(clause => {
        const text = clause.toLowerCase();
        if (/\b(?:no|not|never|without|free of|free from|may|might|could|possible|possibly|if|sleeve|holder|case|slab|toploader|sticker)\b/.test(text)) return false;
        return /\b(?:small|minor|light|slight|visible|noticeable|surface|card|corner|edge)\s+peel(?:ing|ed)?\b|\bpeel(?:ing|ed)?\s+(?:on|at|of)\s+(?:the\s+)?(?:card|corner|edge|surface)\b/.test(text);
    }));
}

/** Explicit physical damage must not be mistaken for delivery instructions. */
export function sellerDisclosesSevereDamage(notes: readonly string[]): boolean {
    return notes.some(note => note.replace(/\b(?:attack|text|ability|weakness|resistance) box\b/gi, "card").split(/[.!?;]|\b(?:but|however)\b/i).some(part =>
        !/\b(?:no|not|without|never|free of|free from|possible|possibly|may|might|could|if|guide|example|sleeve|holder|case|box|packaging|shipping|transit|policy|prevent|protection|wear and tear)\b/i.test(part) &&
        (/\b(?:paper|surface|ink)[- ]loss\b/i.test(part) && !/\b(?:check|inspect|look)\b[^,;]*\bfor (?:paper|surface|ink)[- ]loss\b/i.test(part) ||
        /\b(?:(?:water(?:log(?:ged)?)?|liquid) damage(?:d)?|(?:small |visible |edge |corner |surface )?(?:tear|rip) (?:in|on|along|at|through) (?:the )?(?:card|front|back|edge|corner)|(?:torn|ripped|trimmed) (?:card|corner|edge)|card (?:is |was |has been )?(?:torn|ripped|trimmed))\b/i.test(part))));
}
