/** Preserve independent affirmative clauses before normalizing denied wear lists. */
export function separateDamageClaims(text: string): string {
    return text.replace(/,\s*(?=(?:no returns?\b|(?:(?:a |one )?(?:visible|noticeable|confirmed)|(?:a |one )clear)\s+(?:crease|bend|dent|fold)|(?:the )?(?:card|copy) (?:has|is|shows)))/gi, "; ");
}

/** Only positive claims about the card can impose a structural damage cap. */
export function structuralDamage(text: string): boolean {
    const scoped = separateDamageClaims(text.replace(/\bif (?:held|viewed|seen) (?:up )?(?:to|under|in) (?:the )?(?:bright |direct )?light\b/gi, ""));
    return scoped.split(/[.!?;]|\b(?:but|however)\b/i).some(part => {
        const card = part.replace(/\b(?:visible |seen |viewed )?through (?:the |a )?(?:clear )?(?:sleeve|holder|toploader)\b/gi, "")
            // On a trading card the text box is part of the face, not its packaging.
            .replace(/\btext[ -]box\b/gi, "text area");
        return /\b(?:creas(?:e[ds]?|ing)|bend(?:s|ing)?|bent|dent(?:s|ed)?|indentation[s]?|indent(?:s|ed)?|wrinkl(?:e[ds]?|ing)|pressure[- ]marks?|fold(?:ed|s)?)\b/i.test(card) &&
            !/\b(?:no|not|without|never|possible|possibly|may|might|could|if|cannot|unclear|uncertain|unconfirmed|suspected|sleeve|holder|slab|case|toploader|packaging|box|guide|example|would|potential|appears to be|can't|some cards|all cards|typical|free of|free from)\b|\b(?:crease|dent|bend|wrinkle|fold)[- ]free\b/i.test(card);
    });
}
