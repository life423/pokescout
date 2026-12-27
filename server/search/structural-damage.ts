/** Preserve independent affirmative clauses before normalizing denied wear lists. */
export function separateDamageClaims(text: string): string {
    // Keep "no scratches, clear creases, or dents" together. A new location
    // or predicate supplies separate evidence even in terse photo captions.
    // "On either side" and "at any corner" only finish the denial.
    return text.replace(/,\s*(?=no returns?\b|(?:the )?(?:card|copy) (?:has|is|shows)\b)/gi, "; ")
        .replace(/,\s*(?=(?:a |one )?(?:visible|noticeable|confirmed)\s+(?:crease|bend|dent|fold))/gi, "; ")
        .replace(/,\s*(?=(?:a |one )?(?:clear )?(?:crease|bend|dent|fold)\s+(?:(?:is )?visible|crosses|runs|extends|reaches|on|at|across|through)\b(?! (?:either|any)\b))/gi, "; ");
}

/** Only positive claims about the card can impose a structural damage cap. */
export function structuralDamage(text: string): boolean {
    const scoped = separateDamageClaims(text.replace(/\bif (?:held|viewed|seen) (?:up )?(?:to|under|in) (?:the )?(?:bright |direct )?light\b/gi, ""));
    return scoped.split(/[.!?;]|\b(?:but|however)\b/i).some(part => {
        const card = part.replace(/\b(?:visible |seen |viewed )?through (?:the |a )?(?:clear )?(?:sleeve|holder|toploader)\b/gi, "")
            // Boxes printed on a trading card, such as the text, evolution or rule box, are part of its face, not its packaging.
            .replace(/\b(?:text|evolution|stage|attack|ability|power|name|art|artwork|picture|image|illustration|portrait|weakness|resistance|retreat|info|description|flavor|rules?|hp|number)[ -]box\b/gi, "printed area");
        return /\b(?:creas(?:e[ds]?|ing)|bend(?:s|ing)?|bent|dent(?:s|ed)?|indentation[s]?|indent(?:s|ed)?|wrinkl(?:e[ds]?|ing)|pressure[- ]marks?|fold(?:ed|s)?)\b/i.test(card) &&
            !/\b(?:no|not|without|never|possible|possibly|may|might|could|if|cannot|unclear|uncertain|unconfirmed|suspected|sleeve|holder|slab|case|toploader|packaging|box|guide|example|would|potential|appears to be|can't|some cards|all cards|typical|free of|free from)\b|\b(?:crease|dent|bend|wrinkle|fold)[- ]free\b/i.test(card);
    });
}
