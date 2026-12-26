// Holder wear is separate from the condition of the card inside. Never quote
// untrusted seller prose in a warning or pass these notes to the photo reviewer.
/** Mildest first. Light marks are told to the buyer; a heavily scratched or cracked case is never a pick. */
export const wearKinds = ["light", "heavy", "cracked"] as const;
export const holderSides = ["front", "back", "unknown"] as const;
type Wear = { kind: typeof wearKinds[number]; side: typeof holderSides[number] };
export type PhotoWear = Wear & { photoIndex: number };

const holderName = /\b(slab|holder|case)\b/;
const uncertain = /\b(no|not|without|never|might|may|could|possibly|possible|if|free of|free from|isn't|doesn't)\b|\b(?:crack|scratch|scuff)s?[- ]free\b/;
const structural = /\b(?:cracked|cracks|broken|shattered|tampered|resealed|split open|(?:a|small|hairline|has) crack|crack (?:in|on)|(?:slab|holder|case) (?:was |has been |is )?opened|(?:damaged|chipped) (?:slab|holder|case)|(?:slab|holder|case) (?:is |was |has (?:a |some )?)?(?:damaged?|chip(?:ped|s)?))\b/;

function cosmeticIssue(part: string): Wear["kind"] | undefined {
    if (!/\b(?:scratch\w*|scuff\w*|abrasion\w*)\b/.test(part) ||
        /\b(?:scratch\w*|scuff\w*) (?:on|to) (?:the )?card\b/.test(part)) return;
    // "A deeper scratch" only compares it with fainter ones, so the photos decide how bad it is.
    return /\b(?:obscur\w*|block\w*|hard to see|hides?|impair\w*|deep(?:ly)?|heav(?:y|ily)|large|major|significant(?:ly)?|bad(?:ly)?|severe(?:ly)?)\b/.test(part)
        ? "heavy" : "light";
}

/** Only explicit disclosures about this slab. A blank or ambiguous note
 * cannot establish that the holder is damaged or that it is pristine. */
export function sellerHolderIssue(notes: string[]): Wear | undefined {
    let found: Wear | undefined;
    for (const note of notes) {
        // "Cracked Ice" is a foil pattern on the card, and "not on card" clears only the card.
        const text = note.toLowerCase().replace(/\s+/g, " ").replace(/\bcracked[- ]ice\b|\bnot (?:on |to )?(?:the )?card\b/g, "");
        if (!holderName.test(text) ||
            /\b(guide|policy|packaging|display case|protective case|in case|slab (?:protector|sleeve))\b/.test(text)) continue;
        let holder = false;
        // A seller can describe two separate marks on the same holder in one sentence.
        for (const part of text.split(/[;.!?]|\b(?:but|however|except|besides|although|and(?= (?:no|without)\b))\b/)) {
            if (/\b(sleeve|protector|toploader|card itself)\b/.test(part)) { holder = false; continue; }
            const named = holderName.test(part);
            if (named) holder = true;
            else if (/\bcard\b/.test(part) && !/\b(?:obscur\w*|block\w*|hides?)\b/.test(part)) holder = false;
            if (!holder || uncertain.test(part)) continue;
            // Do not drop a copy for a suggestion to crack and resubmit it.
            const kind = named && structural.test(part) ? "cracked" : cosmeticIssue(part);
            if (!kind || found && wearKinds.indexOf(kind) <= wearKinds.indexOf(found.kind)) continue;
            const side = /\b(?:back|rear|reverse)\b/.test(part) ? "back" : /\bfront\b/.test(part) ? "front" : "unknown";
            found = { kind, side };
        }
    }
    return found;
}

/** A case too marked to show as a pick. */
export const badCase = (wear: Wear | undefined) => wear?.kind === "heavy" || wear?.kind === "cracked";

export function caseWarning(wear: Wear | PhotoWear): string {
    const source = "photoIndex" in wear ? `Photo ${wear.photoIndex} shows ` : "Seller reports ";
    // Whoever reads a photo's warning can see which side it shows, and the reader sometimes names the wrong one.
    const location = "photoIndex" in wear || wear.side === "unknown" ? "the case" : `the ${wear.side} of the case`;
    if (wear.kind === "cracked") return `${source}damage to ${location}.`;
    return `${source}${wear.kind === "heavy" ? "heavy scratches" : "photoIndex" in wear ? "light scratches" : "scratches"} on ${location}.`;
}
