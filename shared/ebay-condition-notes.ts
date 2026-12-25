// eBay lists the same possible flaws under every card of a condition ("Moderate creasing", "Leggera sgualcitura"), in the
// language of the site it was listed on. In 9,477 saved listings that field never held the seller's own words: those come
// from the description, and are saved with this prefix.
export const SELLER_NOTE = "Seller description: ";

/** The seller's own notes from a saved listing, without eBay's stock text about the condition. */
export const sellerNotes = (notes: readonly string[]): string[] => notes.filter(note => note.startsWith(SELLER_NOTE));

const CONDITION = "Card Condition";
const NEAR_MINT = "Near mint or better", LIGHT = "Lightly played (Excellent)", MODERATE = "Moderately played (Very good)", HEAVY = "Heavily played (Poor)";
/** What eBay calls the card's condition on its Italian, German and French sites, and our English name for each value. */
const TRANSLATED: Record<string, Record<string, string>> = {
    "condizione della carta": { "near mint o migliore": NEAR_MINT, "lightly played (excellent)": LIGHT, "moderately played (very good)": MODERATE, "heavily played (poor)": HEAVY },
    "kartenzustand": { "nahezu neuwertig oder besser (near mint or better)": NEAR_MINT, "leicht bespielt (exzellent/excellent)": LIGHT,
        "gebraucht (sehr gut/very good)": MODERATE, "stark bespielt (minderwertig/poor)": HEAVY },
    "état de la carte": { "lightly played/excellent (légers défauts)": LIGHT, "moderately played/very good (état moyen)": MODERATE, "heavily played/poor (très abîmée)": HEAVY },
};
const plain = (text: string) => text.normalize("NFC").trim().toLowerCase();

/** A condition field in English. A value we don't know keeps its own words. */
export function englishCondition(name: string, value: string): [name: string, value: string] {
    const values = Object.hasOwn(TRANSLATED, plain(name)) ? TRANSLATED[plain(name)]! : null;
    return values ? [CONDITION, Object.hasOwn(values, plain(value)) ? values[plain(value)]! : value] : [name, value];
}
