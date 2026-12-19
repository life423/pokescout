export function canonicalBaseSet2(key: string): string {
    return /^(?:2000 )?(?:game )?base (?:set (?:2|ii)|ii)$/.test(key) ? "base set 2" : key;
}

// A set's name as a lookup key, so the price sources' spellings match:
// "SWSH09: Brilliant Stars" and "Brilliant Stars" are the same set, and a
// printing in the name ("Base Set (Shadowless)") is still Base Set.
export function setKey(name: string): string {
    return canonicalBaseSet2(name
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/^[a-z0-9]+:\s*/, "")
        .replace(/\(.*?\)/g, " ")
        .replace(/\b(pokemon|shadowless|1st edition|first edition|unlimited)\b/g, " ")
        .replace(/[^a-z0-9]+/g, " ")
        .trim());
}

// Catalog names that sellers and slab labels shorten: nearly every listing and
// label says "Expedition", not "Expedition Base Set". Add a set here when its
// catalog name has words sellers leave out.
const SHORTENED: [catalog: string, written: string][] = [["Expedition Base Set", "Expedition"], ["Scarlet & Violet 151", "151"]];
/** The set name nearly every seller writes. eBay requires every query word, so
 * a word sellers leave out would hide their listings. */
export const sellerSetName = (set: string) => SHORTENED.find(([catalog]) => setKey(catalog) === setKey(set))?.[1] ?? set;
/** The catalog name for a shortened set name; any other name is returned unchanged. */
export const catalogSetName = (name: string) => SHORTENED.find(([, written]) => setKey(written) === setKey(name))?.[0] ?? name;
