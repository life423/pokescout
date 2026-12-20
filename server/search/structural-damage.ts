/** Only positive claims about the card can impose a structural damage cap. */
export function structuralDamage(text: string): boolean {
    return text.split(/[.!?;]|\b(?:but|however)\b/i).some(part => {
        const card = part.replace(/\b(?:visible |seen |viewed )?through (?:the |a )?(?:clear )?(?:sleeve|holder|toploader)\b/gi, "");
        return /\b(?:creas(?:e[ds]?|ing)|bend(?:s|ing)?|bent|dent(?:s|ed)?|indentation[s]?|indent(?:s|ed)?|wrinkl(?:e[ds]?|ing)|pressure[- ]marks?|fold(?:ed|s)?)\b/i.test(card) &&
            !/\b(?:no|not|without|never|possible|possibly|may|might|could|if|cannot|unclear|uncertain|unconfirmed|suspected|sleeve|holder|slab|case|toploader|packaging|box|guide|example|would|potential|appears to be|can't|some cards|all cards|typical|free of|free from)\b|\b(?:crease|dent|bend|wrinkle|fold)[- ]free\b/i.test(card);
    });
}
