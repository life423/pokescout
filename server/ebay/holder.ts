// Holder wear is separate from the condition of the card inside. Never quote
// untrusted seller prose in a warning or pass these notes to the photo reviewer.
export const wearKinds = ["scuff", "deep-scratch", "obscured"] as const;
export const holderSides = ["front", "back", "unknown"] as const;
type Wear = { kind: typeof wearKinds[number]; side: typeof holderSides[number] };
export type PhotoWear = Wear & { photoIndex: number };
type Disclosure = Wear | { kind: "structural" };

const holderName = /\b(slab|holder|case)\b/;
const uncertain = /\b(no|not|without|never|might|may|could|possibly|possible|if|free of|free from|isn't|doesn't)\b|\b(?:crack|scratch|scuff)s?[- ]free\b/;
const structural = /\b(?:cracked|cracks|broken|shattered|tampered|resealed|split open|(?:a|small|hairline|has) crack|crack (?:in|on)|(?:slab|holder|case) (?:was |has been |is )?opened)\b/;

function cosmeticIssue(part: string): Wear["kind"] | undefined {
    if (!/\b(?:scratch\w*|scuff\w*|abrasion\w*)\b/.test(part) ||
        /\b(?:scratch\w*|scuff\w*) (?:on|to) (?:the )?card\b/.test(part)) return;
    if (/\b(?:obscur\w*|block\w*|hard to see|hides?|impair\w*)\b/.test(part)) return "obscured";
    if (/\bdeep(?:er|ly)?\b/.test(part) && /scratch/.test(part)) return "deep-scratch";
    if (/\b(?:heavy|noticeable|large|major|significant|obvious)\b/.test(part)) return "scuff";
    if (!/\b(?:light|minor|faint|tiny|micro|hairline|fine|slight|surface)\b/.test(part)) return "scuff";
}

/** Only explicit disclosures about this slab. A blank or ambiguous note
 * cannot establish that the holder is damaged or that it is pristine. */
export function sellerHolderIssue(notes: string[]): Disclosure | undefined {
    let found: Wear | undefined;
    for (const note of notes) {
        const text = note.toLowerCase().replace(/\s+/g, " ");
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
            if (named && structural.test(part)) return { kind: "structural" };
            const kind = cosmeticIssue(part);
            if (!kind || found && wearKinds.indexOf(kind) <= wearKinds.indexOf(found.kind)) continue;
            const side = /\b(?:back|rear|reverse)\b/.test(part) ? "back" : /\bfront\b/.test(part) ? "front" : "unknown";
            found = { kind, side };
        }
    }
    return found;
}

export function holderWarning(seller: Disclosure | undefined, photo?: PhotoWear) {
    if (seller?.kind === "structural") return "Seller reports a damaged or tampered holder.";
    const wear = photo && (!seller || wearKinds.indexOf(photo.kind) > wearKinds.indexOf(seller.kind)) ? photo : seller;
    if (!wear) return undefined;
    const source = "photoIndex" in wear ? "Photo " + wear.photoIndex + " shows " : "Seller reports ";
    // Whoever reads a photo's warning can see which side it shows, and the reader sometimes names the wrong one.
    const location = "photoIndex" in wear || wear.side === "unknown" ? "on the holder" : "on the " + wear.side + " of the holder";
    if (wear.kind === "obscured") return source + "wear " + location + " that obscures the card. Check the photos.";
    return source + (wear.kind === "deep-scratch" ? "a deep scratch " : "scuffs or scratches ") + location + ".";
}
