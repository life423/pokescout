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
