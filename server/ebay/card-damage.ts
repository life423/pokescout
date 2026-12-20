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
        /\b(?:in\s+(?:heavily[ -]played\s*\/\s*)?(?:damaged|dmg)\s+condition|condition\s*[:–—-]\s*(?:damaged|dmg))\b/i.test(clause)));
}

/** A specific seller disclosure is a reason to resolve a contradiction, not
 * a photograph or a numerical grade. Ignore speculative and negated language. */
export function sellerDisclosesCardCrease(notes: readonly string[]): boolean {
    return notes.some(note => note.split(/[.!?;]|\b(?:but|however)\b/i).some(clause => {
        const text = clause.toLowerCase();
        if (/\b(?:no|not|never|without|free of|free from|may|might|could|possible|possibly|if|guide|example|sleeve|holder|case|slab|toploader|packaging|box)\b/.test(text) ||
            /\bcrease[- ]free\b/.test(text)) return false;
        return /\b(?:there (?:is|are)|has|have|with|shows?|contains?|a|an|the|multiple|several)\s+(?:(?:small|minor|light|visible|noticeable|deep|slight|little|major|surface)\s+){0,3}crease(?:s|d)?\b/.test(text) ||
            /\b(?:card|copy)\s+(?:is\s+)?creased\b/.test(text);
    }));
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
