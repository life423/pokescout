// Sellers on eBay's other sites describe a crease in their own language. English is read by
// structuralDamage; these are the same rules for Italian, German, French and Spanish: a crease word
// counts unless the clause denies it, guesses at it, or is about the sleeve, the post or cards in general.

interface Wording { crease: RegExp; denied: RegExp; elsewhere: RegExp }

const words = (list: string) => new RegExp(`\\b(?:${list})\\b`, "i");

// Written without accents, because the text is compared without them.
const LANGUAGES: Wording[] = [
    { // Italian
        crease: words("piega|pieghe|piegatur[ae]|piegat[ao]|grinz[ae]|sgualcitur[ae]|sgualcit[ao]|ammaccatur[ae]"),
        denied: words("non|senza|nessun[ao]?|ne|mai|priv[ao] di|assenza|potrebbe(?:ro)?|puo|possono|possibil[ei]|eventual[ei]|se"),
        elsewhere: words("bustin[ae]|bust[ae]|custodi[ae]|confezione|scatola|imballaggio|spedizione|sleeve|toploader|carte"),
    },
    { // German
        crease: words("knick(?:e|en|s)?(?![ -]?knack)|geknickt|knickspur(?:en)?|knickfalten?|falten?|gefaltet|eindellung(?:en)?"),
        denied: words("kein(?:e|en|er|em|erlei)?|ohne|nicht|nie|niemals|frei|weder|konnten?|kann|konnen|moglich(?:e|er|en|erweise)?|eventuell(?:e|en)?|evtl|falls|wenn"),
        elsewhere: words("hullen?|schutzhullen?|verpackung|umschlag|karton|versand|box|sleeve|toploader|karten"),
    },
    { // French. "Pli" is also a letter in the post.
        crease: words("plis?|pliures?|pliees?|froissures?|froissee?|enfoncements?"),
        denied: words("pas|sans|aucune?|ni|jamais|non|peut|peuvent|pourrai(?:t|ent)|possibles?|eventuel(?:le)?s?|si"),
        elsewhere: words("pochettes?|etuis?|boite|emballage|enveloppe|envoi|envoye[es]*|expedi\\w*|sous plis?|courrier|suivi|sleeve|toploader|cartes"),
    },
    { // Spanish
        crease: words("doblez|dobleces|pliegues?|doblad[ao]|arrugas?|arrugad[ao]|abolladuras?"),
        denied: words("no|sin|ningun[ao]?|ni|nunca|puede[n]?|podria[n]?|posibles?|si"),
        elsewhere: words("fundas?|caja|estuche|embalaje|envio|sleeve|toploader|cartas"),
    },
];

/** True when the seller says, in Italian, German, French or Spanish, that this card is creased. */
export function foreignCrease(note: string): boolean {
    const clauses = note.normalize("NFD").replace(/\p{M}/gu, "").split(/[.!?;:\n]|\b(?:ma|pero|aber|jedoch|mais|cependant)\b/i);
    return LANGUAGES.some(({ crease, denied, elsewhere }) => clauses.some(clause => {
        // "Leggera piega, nessun graffio" denies only the scratch. "Senza graffi, pieghe" denies both.
        const claims: string[] = [];
        for (const part of clause.split(",")) {
            if (!claims.length || denied.test(part)) claims.push(part);
            else claims[claims.length - 1] += "," + part;
        }
        return claims.some(claim => crease.test(claim) && !denied.test(claim) && !elsewhere.test(claim));
    }));
}
