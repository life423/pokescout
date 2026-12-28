function normalizeText(text: unknown): string {
    return String(text ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
}

// Catalog artwork/finish labels describe a numbered card rather than changing
// its printed name. Keep this suffix list explicit: unknown residual words,
// owners and forms must still fail an exact comparison.
const DESCRIPTIVE_SUFFIX = /(?:^|\s)(?:(?:(?:reverse|rev|non)\s*)?(?:holo(?:graphic|foil)?|foil)|(?:alternate|alt)(?:\s+full)?\s+art|full\s+art)$/;
// PKMNPrices appends these rarity/artwork labels to numbered modern cards.
// Require the parenthetical catalog suffix: an unbracketed Secret or other
// unknown wording may belong to the printed name and must stay distinct.
const CATALOG_RARITY_SUFFIX = /\s+\((?:(?:(?:alternate|alt)(?:\s+full)?\s+art\s+)?secret|(?:full\s+art\s+)?secret\s+rare|secret\s+full\s+art|secret\s+shining)\)\s*$/i;

export function withoutCatalogRarity(name: string): string {
    return name.replace(CATALOG_RARITY_SUFFIX, "");
}

export function canonicalCatalogName(value: unknown): string {
    let name = normalizeText(withoutCatalogRarity(String(value ?? "")).replace(/[‘’]/g, "'")
        .replace(/♀/g, " female ").replace(/♂/g, " male ")
        .replace(/[★☆]/g, " star ").replace(/δ/gi, " delta "))
        // Apostrophes are part of printed owners and names, including
        // Blaine's Arcanine and Farfetch'd. Other punctuation is spacing.
        .replace(/[^a-z0-9']+/g, " ").trim();
    for (;;) {
        const shorter = name.replace(DESCRIPTIVE_SUFFIX, "").trim();
        if (shorter === name) return name;
        name = shorter;
    }
}

export function sameCatalogName(left: unknown, right: unknown): boolean {
    const name = canonicalCatalogName(left);
    return Boolean(name) && name === canonicalCatalogName(right);
}

/** The name printed on the card: the catalog's "Sylveon EX (Full Art)" reads "Sylveon EX".
 * Only a label that describes the artwork or finish comes off. */
export function printedName(name: string): string {
    const shorter = name.replace(/\s*\([^()]*\)\s*$/, "");
    return shorter && shorter !== name && sameCatalogName(shorter, name) ? printedName(shorter) : name;
}

const ALWAYS_FOIL = /[\s-](?:ex|gx|break)$|[\u2605\u2606]$/i;
/** Pokémon GX, EX, ex, BREAK and gold stars were only ever printed in foil, whatever a catalog lists. */
export const alwaysFoil = (name: string): boolean => ALWAYS_FOIL.test(name.trim());
