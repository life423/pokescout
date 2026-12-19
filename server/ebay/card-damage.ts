/** A seller's explicit condition label is a conflict check, never a grade.
 * Only inspect the listing title and condition field, not boilerplate guides. */
export function listedAsDamaged(title: string, condition?: string | null): boolean {
    return [title, condition ?? ""].some(text => text.split(/[.!?;|]|\b(?:but|however)\b/i).some(part => {
        const clause = part.replace(/\b(?:damaged|dmg)\s+(?:sleeve|case|holder|slab|toploader|packaging|box)\b/gi, "")
            .replace(/\b(?:sleeve|case|holder|slab|toploader|packaging|box)\s+(?:is\s+)?damaged\b/gi, "");
        return /\b(?:damaged|dmg)\b/i.test(clause) &&
            !/\b(?:never|not|no|possibly|might be|may be|could be)\s+(?:badly\s+)?(?:damaged|dmg)\b/i.test(clause);
    }));
}

/** A specific seller disclosure is a reason to resolve a contradiction, not
 * a photograph or a numerical grade. Ignore speculative and negated language. */
export function sellerDisclosesCardCrease(notes: readonly string[]): boolean {
    return notes.some(note => note.split(/[.!?;]|\b(?:but|however)\b/i).some(clause => {
        const text = clause.toLowerCase();
        if (/\b(?:no|not|never|without|free of|free from|may|might|could|possible|possibly|if|guide|example|sleeve|holder|case|slab|toploader)\b/.test(text) ||
            /\bcrease[- ]free\b/.test(text)) return false;
        return /\b(?:there (?:is|are)|has|have|with|shows?|contains?|a|an|the)\s+(?:(?:small|minor|light|visible|noticeable|deep|slight|little|major)\s+){0,3}crease(?:s|d)?\b/.test(text) ||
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
