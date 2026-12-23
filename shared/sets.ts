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
    { code: "XY", era: "XY", names: ["XY", "Flashfire", "Furious Fists", "Phantom Forces", "Primal Clash", "Roaring Skies", "Ancient Origins", "BREAKthrough", "BREAKpoint",
        "Fates Collide", "Steam Siege", "Evolutions"] },
    { code: "SV", era: "Scarlet & Violet", names: ["Scarlet & Violet", "Paldea Evolved", "Obsidian Flames", "Paradox Rift", "Temporal Forces", "Twilight Masquerade", "Stellar Crown",
        "Surging Sparks", "Journey Together", "Destined Rivals"] },
    { code: "ME", era: "Mega Evolution", names: ["Mega Evolution", "Phantasmal Flames", "Perfect Order", "Chaos Rising", "Pitch Black", "Delta Reign"] },
]) for (const [index, name] of names.entries()) {
    const codes = [code + (index + 1), code + String(index + 1).padStart(2, "0")];
    register(name, ...codes, ...codes.map(numbered => numbered + " " + name), code + " " + name, era + " " + name);
}
register("XY", "XY Base Set");
register("Sword & Shield", "SWSH01 Sword & Shield Base Set", "Sword & Shield Base Set");
register("Scarlet & Violet", "SV01 Scarlet & Violet Base Set", "Scarlet & Violet Base Set");
// Sets between the numbered ones, which the catalog files as "SV: Paldean Fates".
for (const [code, era, names] of [
    ["SM", "Sun & Moon", ["Shining Legends", "Dragon Majesty", "Hidden Fates", "Detective Pikachu"]],
    ["SWSH", "Sword & Shield", ["Champion's Path", "Shining Fates", "Crown Zenith"]],
    ["XY", "XY", ["Generations", "Double Crisis"]],
    ["SV", "Scarlet & Violet", ["Paldean Fates", "Shrouded Fable", "Prismatic Evolutions", "Black Bolt", "White Flare"]],
    ["ME", "Mega Evolution", ["Ascended Heroes", "30th Celebration"]],
] as [string, string, string[]][]) for (const name of names) register(name, code + " " + name, era + " " + name);
// Promo sets whose cards print the era in their number (SM241, SWSH179), and what the catalog calls them.
const CODED_PROMOS = new Map<string, string>();
for (const [name, ...eras] of [["SM", "Sun & Moon"], ["SWSH", "Sword & Shield", "SWSH Sword & Shield"], ["XY"], ["BW", "Black & White", "Black and White"],
    ["HGSS", "HeartGold SoulSilver", "HeartGold & SoulSilver"], ["DP", "Diamond & Pearl", "Diamond and Pearl"]]) {
    const promo = `${name} Black Star Promos`;
    CODED_PROMOS.set(promo, plainText(name));
    register(promo, ...[name, ...eras].flatMap(era => ["Black Star Promo", "Black Star Promos", "Promo", "Promos", "Promo Cards"].map(kind => `${era} ${kind}`)));
}

export function knownExpansionName(value: string): string | undefined {
    return expansionNames.get(plainText(value).replace(/^pokemon /, "").replace(/\b(sun|sword) and (moon|shield)\b/, "$1 $2"));
}

export function canonicalBaseSet2(key: string): string {
    return /^(?:2000 )?(?:game )?base (?:set (?:2|ii)|ii)$/.test(key) ? "base set 2" : key;
}

// A set's name as a lookup key, so the price sources' spellings match:
// "SWSH09: Brilliant Stars" and "Brilliant Stars" are the same set, and a
// printing in the name ("Base Set (Shadowless)") is still Base Set.
export const setKey = (name: string): string => writtenKey(knownExpansionName(name) ?? name);
/** The key for a name as it's written, without joining the sources' different names for one set. */
function writtenKey(name: string): string {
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

// Cards that came in a set's packs with numbers of their own (RC32/RC32, GG70/GG70).
const SUBSET = /^(.+?)\s*(?::\s*|\s)(radiant collection|galarian gallery|trainer gallery|shiny vault)$/i;
/** Whether two names can both be right for one card. The card shows only its main set's symbol, so "Generations" and "Radiant
 * Collection" both fit "Generations: Radiant Collection", a plain "Black Star Promo" or "Promo" fits any promo with the era in its
 * number, and so does that era alone ("SM"). The card's number is compared separately, and tells those apart. */
export function setsAgree(a: string, b: string): boolean {
    // A code paired with another set's title ("SWSH02: Fusion Strike") stays a different name.
    const whole = (name: string) => plainText(knownExpansionName(name) ?? name);
    const halves = [a, b].map(name => SUBSET.exec(name.trim())?.slice(1).map(whole) ?? null);
    if (halves[0] && halves[1]) return halves[0].every((half, index) => half === halves[1]![index]);
    if (halves[0] ? halves[0].includes(whole(b)) : halves[1]?.includes(whole(a))) return true;
    const fitsPromo = (written: string, name: string) => {
        const era = CODED_PROMOS.get(knownExpansionName(name) ?? ""), text = plainText(written);
        return era !== undefined && (text === era || /^(?:pokemon )?(?:black star )?promos?(?: cards?)?$/.test(text));
    };
    return fitsPromo(a, b) || fitsPromo(b, a);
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

// Names PKMNPrices files a set under when they aren't the printed one.
const FILED: Record<string, string> = { "Sun & Moon": "SM Base Set", "Wizards Black Star Promos": "WoTC Promo" };
/** What to look a set up by in a catalog that matches names literally: as written first, then its
 * other names. setKey is only for comparing: "ex dragon" finds nothing where the set is "Dragon". */
export const setSearchNames = (set: string): string[] =>
    [...new Set([set, sellerSetName(set), catalogSetName(set), FILED[knownExpansionName(set) ?? ""] ?? set].map(writtenKey).filter(Boolean))];

// Full English expansion names, for telling which set a photo note is about. An era that
// prefixes other sets' names ("Sun & Moon: Team Up") is left out, because it settles nothing.
const EXPANSIONS = ["Base Set", "Base Set 2", "Jungle", "Fossil", "Team Rocket", "Gym Heroes", "Gym Challenge", "Neo Genesis", "Neo Discovery", "Neo Revelation", "Neo Destiny",
    "Legendary Collection", "Expedition", "Expedition Base Set", "Aquapolis", "Skyridge", "Ruby & Sapphire", "Sandstorm", "Dragon", "Team Magma vs Team Aqua", "Hidden Legends",
    "FireRed & LeafGreen", "Team Rocket Returns", "Deoxys", "Emerald", "Unseen Forces", "Delta Species", "Legend Maker", "Holon Phantoms", "Crystal Guardians", "Dragon Frontiers",
    "Power Keepers", "Mysterious Treasures", "Secret Wonders", "Great Encounters", "Majestic Dawn", "Legends Awakened", "Stormfront", "Rising Rivals", "Supreme Victors", "Arceus",
    "Unleashed", "Undaunted", "Triumphant", "Call of Legends", "Emerging Powers", "Noble Victories", "Next Destinies", "Dark Explorers", "Dragons Exalted", "Dragon Vault",
    "Boundaries Crossed", "Plasma Storm", "Plasma Freeze", "Plasma Blast", "Legendary Treasures", "Flashfire", "Furious Fists", "Phantom Forces", "Primal Clash", "Double Crisis",
    "Roaring Skies", "Ancient Origins", "BREAKthrough", "BREAKpoint", "Generations", "Fates Collide", "Steam Siege", "Evolutions", "Guardians Rising", "Burning Shadows",
    "Shining Legends", "Crimson Invasion", "Ultra Prism", "Forbidden Light", "Celestial Storm", "Dragon Majesty", "Lost Thunder", "Team Up", "Detective Pikachu", "Unbroken Bonds",
    "Unified Minds", "Hidden Fates", "Cosmic Eclipse", "Rebel Clash", "Darkness Ablaze", "Champion's Path", "Vivid Voltage", "Shining Fates", "Battle Styles", "Chilling Reign",
    "Evolving Skies", "Celebrations", "Fusion Strike", "Brilliant Stars", "Astral Radiance", "Lost Origin", "Silver Tempest", "Crown Zenith", "Paldea Evolved", "Obsidian Flames",
    "Paradox Rift", "Paldean Fates", "Temporal Forces", "Twilight Masquerade", "Shrouded Fable", "Stellar Crown", "Surging Sparks", "Prismatic Evolutions", "Journey Together",
    "Destined Rivals", "Black Bolt", "White Flare", "Mega Evolution", "Phantasmal Flames", "Ascended Heroes"].map(plainText).sort((a, b) => b.length - a.length);
const EXPANSION_NAME = new RegExp(`\\b(?:${EXPANSIONS.join("|")})\\b`, "g");

/** Whether a note about a photographed symbol names an expansion other than this one.
 * "A flower symbol" names none, and "not the Jungle symbol" doesn't count. */
export function namesAnotherExpansion(note: string, set: string): boolean {
    const own = plainText(set);
    return note.split(/[.,;]/).filter(part => !/\b(?:no|not|without)\b/i.test(part))
        .some(part => (plainText(part).match(EXPANSION_NAME) ?? []).some(name => !(own.match(EXPANSION_NAME) ?? [own]).includes(name)
            && plainText(catalogSetName(name)) !== own));
}
