import { plainText } from "./text.ts";

// Compare whole expansion names. An era, an extra promo qualifier, or a code
// paired with the wrong title must not turn a different printing into a match.
const expansionNames = new Map<string, string>();
function register(name: string, ...aliases: string[]) {
    for (const alias of [name, ...aliases]) expansionNames.set(plainText(alias), name);
}
for (const name of ["Dragon", "Sandstorm", "Hidden Legends", "Unseen Forces", "Crystal Guardians"])
    register("EX " + name, name);
register("Supreme Victors", "Platinum Supreme Victors");
register("Sun & Moon", "SM Base Set", "SM Base", "Sun & Moon Base Set", "Sun & Moon Base");
register("Wizards Black Star Promos", "Wizards Black Star Promo", "WoTC Promo", "WoTC Promos", "WoTC Black Star Promo",
    "WoTC Black Star Promos", "Wizards of the Coast Black Star Promo", "Wizards of the Coast Black Star Promos");
// Main English expansions in release order, so the position is the printed code.
for (const { code, era, names } of [
    { code: "SM", era: "Sun & Moon", names: ["Sun & Moon", "Guardians Rising", "Burning Shadows", "Crimson Invasion", "Ultra Prism", "Forbidden Light",
        "Celestial Storm", "Lost Thunder", "Team Up", "Unbroken Bonds", "Unified Minds", "Cosmic Eclipse"] },
    { code: "SWSH", era: "Sword & Shield", names: ["Sword & Shield", "Rebel Clash", "Darkness Ablaze", "Vivid Voltage", "Battle Styles", "Chilling Reign",
        "Evolving Skies", "Fusion Strike", "Brilliant Stars", "Astral Radiance", "Lost Origin", "Silver Tempest"] },
]) for (const [index, name] of names.entries()) {
    const codes = [code + (index + 1), code + String(index + 1).padStart(2, "0")];
    register(name, ...codes, ...codes.map(numbered => numbered + " " + name), code + " " + name, era + " " + name);
}
register("Evolutions", "XY Evolutions", "XY12 Evolutions", "XY12");
register("Flashfire", "XY Flashfire", "XY02 Flashfire", "XY2 Flashfire");
register("Roaring Skies", "XY Roaring Skies", "XY06 Roaring Skies", "XY6 Roaring Skies");

export function knownExpansionName(value: string): string | undefined {
    return expansionNames.get(plainText(value).replace(/^pokemon /, "").replace(/\b(sun|sword) and (moon|shield)\b/, "$1 $2"));
}

export function canonicalBaseSet2(key: string): string {
    return /^(?:2000 )?(?:game )?base (?:set (?:2|ii)|ii)$/.test(key) ? "base set 2" : key;
}

// A set's name as a lookup key, so the price sources' spellings match:
// "SWSH09: Brilliant Stars" and "Brilliant Stars" are the same set, and a
// printing in the name ("Base Set (Shadowless)") is still Base Set.
export function setKey(name: string): string {
    return canonicalBaseSet2((knownExpansionName(name) ?? name)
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
export const sellerSetName = (set: string) => SHORTENED.find(([catalog]) => setKey(catalog) === setKey(set))?.[1] ?? knownExpansionName(set)?.replace(/^EX /, "") ?? set;
/** The catalog name for a shortened set name; any other name is returned unchanged. */
export const catalogSetName = (name: string) => SHORTENED.find(([, written]) => setKey(written) === setKey(name))?.[0] ?? name;
