import { plainText } from "./text.ts";

// Compare whole expansion names. An era, an extra promo qualifier, or a code
// paired with the wrong title must not turn a different printing into a match.
const expansionNames = new Map<string, string>();
function register(name: string, ...aliases: string[]) {
    for (const alias of [name, ...aliases]) expansionNames.set(plainText(alias), name);
}
for (const name of ["Dragon", "Sandstorm", "Hidden Legends", "Unseen Forces", "Crystal Guardians"])
    register("EX " + name, name);
// Nearly every seller writes "Expedition". As two sets, 90 of 110 checked copies of Charizard 6/165 were ruled out.
register("Expedition Base Set", "Expedition", "Expedition Base", "E-Card Expedition", "Expedition E-Card", "E-Reader Expedition");
register("Supreme Victors", "Platinum Supreme Victors");
register("Sun & Moon", "SM Base Set", "SM Base", "Sun & Moon Base Set", "Sun & Moon Base");
register("Wizards Black Star Promos", "Wizards Black Star Promo", "WoTC Promo", "WoTC Promos", "WoTC Black Star Promo",
    "WoTC Black Star Promos", "Wizards of the Coast Black Star Promo", "Wizards of the Coast Black Star Promos");
/** Every set from the XY era on, by its registered name. */
const modernSets = new Set<string>(["SM Black Star Promos", "SWSH Black Star Promos", "XY Black Star Promos", "SVP Black Star Promos", "MEP Black Star Promos"]);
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
    modernSets.add(name);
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
] as [string, string, string[]][]) for (const name of names) {
    register(name, code + " " + name, era + " " + name);
    modernSets.add(name);
}
// Promo sets whose cards print the era in their number (SM241, SWSH179), and what the catalog calls them.
const CODED_PROMOS = new Map<string, string>();
for (const [name, ...eras] of [["SM", "Sun & Moon"], ["SWSH", "Sword & Shield", "SWSH Sword & Shield"], ["XY"], ["BW", "Black & White", "Black and White"],
    ["HGSS", "HeartGold SoulSilver", "HeartGold & SoulSilver"], ["DP", "Diamond & Pearl", "Diamond and Pearl"]]) {
    const promo = `${name} Black Star Promos`;
    CODED_PROMOS.set(promo, plainText(name));
    register(promo, ...[name, ...eras].flatMap(era => ["Black Star Promo", "Black Star Promos", "Promo", "Promos", "Promo Cards"].map(kind => `${era} ${kind}`)));
}
// Scarlet & Violet and Mega Evolution promos print a plain number (085) beside "SVP EN" or "MEP EN". Without the era in the number,
// a bare "Promo" doesn't fit them: it could be the Wizards or Nintendo card with that number.
const PLAIN_PROMOS: [code: string, short: string, era: string][] = [["SVP", "SV", "Scarlet & Violet"], ["MEP", "ME", "Mega Evolution"]];
for (const [code, short, era] of PLAIN_PROMOS) {
    const kinds = ["Black Star Promo", "Black Star Promos", "Promo", "Promos", "Promo Card", "Promo Cards"], printed = [code, `${code} EN`];
    register(`${code} Black Star Promos`, ...printed, ...[short, era, `${short} ${era}`, ...printed, ...printed.flatMap(mark => [`${mark} ${short}`, `${mark} ${code}`, `${mark} ${era}`])]
        .flatMap(name => kinds.map(kind => `${name} ${kind}`)), ...printed.flatMap(mark => kinds.map(kind => `${era} ${kind} ${mark}`)));
}
const plainPromo = (set: string) => PLAIN_PROMOS.find(([code]) => knownExpansionName(set) === `${code} Black Star Promos`);
/** A number read together with this promo set's printed mark ("SVP EN 053", "053 SVP") without the mark, as the catalog writes it. In a search
 * for any other set the mark stays, because it tells the SVP promo 027 from the Wizards one. */
export function promoNumber(value: string, set: string): string {
    const code = plainPromo(set)?.[0];
    return code && new RegExp(`^(?:[A-J][ -]?)?${code}(?:[ -]?EN)?[ #-]*(\\d{1,3})$|^#?(\\d{1,3})[ /-]*${code}(?:[ -]?EN)?$`, "i").exec(value.trim())?.slice(1).find(Boolean) || value;
}
/** Whether part of a seller's title was read as a set, while the whole title names this promo set. "Mew ex SVP 053 Black Star Promo" and
 * "Mew ex 053 Promo Holo SV Scarlet & Violet" both mean the SVP promos, though "Black Star Promo" and "Scarlet & Violet" alone don't. */
export function titleNamesPromo(title: string, part: string, set: string): boolean {
    const promo = plainPromo(set);
    if (!promo) return false;
    const [code, short, era] = promo.map(plainText) as [string, string, string], text = plainText(title);
    if (!new RegExp(`\\b${code}\\d*\\b`).test(text) && !(/\bpromos?\b/.test(text) && new RegExp(`\\b(?:${short}|${era})\\b`).test(text))) return false;
    const words = new Set(["en", "black", "star", "promo", "promos", "card", "cards", code, short, ...era.split(" ")]);
    return plainText(part).split(" ").every(word => words.has(word) || /^0\d\d$/.test(word) || new RegExp(`^${code}\\d{1,3}$`).test(word));
}
/** The words sellers and labels use for an era's promo set, whose catalog name almost no title spells out. */
export function promoWords(set: string): string[] | undefined {
    const name = knownExpansionName(set) ?? "", code = PLAIN_PROMOS.some(([plain]) => name === `${plain} Black Star Promos`) || CODED_PROMOS.has(name) ? name.split(" ")[0]! : null;
    return code ? ["Promo", code] : undefined;
}

export function knownExpansionName(value: string): string | undefined {
    return expansionNames.get(plainText(value).replace(/^pokemon /, "").replace(/\b(sun|sword) and (moon|shield)\b/, "$1 $2"));
}

/** Whether a catalog set is from the XY era (2013) or later. A set it can't place counts as older. */
export function isModernSet(name: string): boolean {
    const set = name.trim();
    if (/^(?:XY|SM|SWSH|SV|ME)\d*\s*[:-]|^(?:Celebrations|Pok[eé]mon GO)\b|^151$/i.test(set)) return true;
    // Black Star Promos go by their era or its code: "SV: Scarlet & Violet Promo Cards", "SVP Black Star Promos", "Sword & Shield Promo".
    if (/^(?:XY|SMP?|SWSHP?|SVP?|MEP?|Sun (?:&|and) Moon|Sword (?:&|and) Shield|Scarlet (?:&|and) Violet|Mega Evolution)(?: EN)? (?:Black Star )?Promos?\b/i.test(set)) return true;
    // McDonald's has had a set nearly every year since 2011, named by the year; the 25th anniversary one is from 2021.
    if (/^McDonald['’]?s\b/i.test(set)) return /\b25th\b/i.test(set) || Number(/\b20\d\d\b/.exec(set)?.[0] ?? 0) > 2013;
    // A subset ("Hidden Fates: Shiny Vault") is as old as the set it came in.
    return [set, set.split(":")[0]!].some(known => modernSets.has(knownExpansionName(known) ?? ""));
}

// Early sets have no code, era or other spelling to register, only a name.
const EARLY_SETS = new Set(["base set", "jungle", "fossil", "base set 2", "team rocket", "gym heroes", "gym challenge", "neo genesis", "neo discovery", "neo revelation", "neo destiny",
    "legendary collection", "expedition", "expedition base set", "aquapolis", "skyridge", "celebrations", "evolutions", "151", "evolving skies"]);
/** Whether typed words are a whole expansion name. A lone word that is also a card or an everyday word doesn't count. */
export function isExpansionName(words: string): boolean {
    const text = plainText(words);
    if (EARLY_SETS.has(canonicalBaseSet2(text))) return true;
    return Boolean(knownExpansionName(words)) && !/^(?:dragon|sandstorm|xy|sm|swsh|bw|dp|hgss|\w* ?promos?)$/.test(text);
}

export function canonicalBaseSet2(key: string): string {
    return /^(?:2000 )?(?:game )?base (?:set (?:2|ii)|ii)$/.test(key) ? "base set 2" : key;
}

// A set's name as a lookup key, so the price sources' spellings match:
// "SWSH09: Brilliant Stars" and "Brilliant Stars" are the same set, and a
// printing in the name ("Base Set (Shadowless)") is still Base Set.
export const setKey = (name: string): string => writtenKey(fullSetName(name) ?? name);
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

// The code printed beside the number on newer cards ("MEW EN"), and the short codes stores write for older sets.
// Source: PokemonTCG/pokemon-tcg-data sets/en.json. Codes that also mean an era, a promo or a subset are left out.
const SET_CODES = new Map(Object.entries({
    JU: "Jungle", FO: "Fossil", TR: "Team Rocket", G1: "Gym Heroes", G2: "Gym Challenge", N1: "Neo Genesis", N2: "Neo Discovery", N3: "Neo Revelation", N4: "Neo Destiny",
    LC: "Legendary Collection", TRR: "Team Rocket Returns", BLW: "Black & White", EPO: "Emerging Powers", NVI: "Noble Victories", NXD: "Next Destinies", DEX: "Dark Explorers",
    DRX: "Dragons Exalted", DRV: "Dragon Vault", BCR: "Boundaries Crossed", PLS: "Plasma Storm", PLF: "Plasma Freeze", PLB: "Plasma Blast", LTR: "Legendary Treasures",
    FLF: "Flashfire", FFI: "Furious Fists", PHF: "Phantom Forces", PRC: "Primal Clash", DCR: "Double Crisis", ROS: "Roaring Skies", AOR: "Ancient Origins", BKT: "BREAKthrough",
    BKP: "BREAKpoint", GEN: "Generations", FCO: "Fates Collide", STS: "Steam Siege", EVO: "Evolutions", SUM: "Sun & Moon", GRI: "Guardians Rising", BUS: "Burning Shadows",
    SLG: "Shining Legends", CIN: "Crimson Invasion", UPR: "Ultra Prism", FLI: "Forbidden Light", CES: "Celestial Storm", DRM: "Dragon Majesty", LOT: "Lost Thunder", TEU: "Team Up",
    DET: "Detective Pikachu", UNB: "Unbroken Bonds", UNM: "Unified Minds", HIF: "Hidden Fates", CEC: "Cosmic Eclipse", SSH: "Sword & Shield", RCL: "Rebel Clash",
    DAA: "Darkness Ablaze", CPA: "Champion's Path", VIV: "Vivid Voltage", SHF: "Shining Fates", BST: "Battle Styles", CRE: "Chilling Reign", EVS: "Evolving Skies", FST: "Fusion Strike",
    BRS: "Brilliant Stars", ASR: "Astral Radiance", PGO: "Pokémon GO", LOR: "Lost Origin", SIT: "Silver Tempest", CRZ: "Crown Zenith", SVI: "Scarlet & Violet", PAL: "Paldea Evolved",
    OBF: "Obsidian Flames", MEW: "151", PAR: "Paradox Rift", PAF: "Paldean Fates", TEF: "Temporal Forces", TWM: "Twilight Masquerade", SFA: "Shrouded Fable", SCR: "Stellar Crown",
    SSP: "Surging Sparks", PRE: "Prismatic Evolutions", JTG: "Journey Together", DRI: "Destined Rivals", BLK: "Black Bolt", WHT: "White Flare", MEG: "Mega Evolution",
    PFL: "Phantasmal Flames", ASC: "Ascended Heroes", POR: "Perfect Order", CRI: "Chaos Rising", PBL: "Pitch Black", DLR: "Delta Reign",
}).map(([code, name]) => [code.toLowerCase(), name]));
/** Sets that sellers write with the era in front ("EX Deoxys"). Not registered above: "Deoxys" or "Emerald" alone may be a card or a word. */
const ERA_FIRST = new RegExp(["ex (?=(?:ruby sapphire|team magma vs team aqua|firered leafgreen|team rocket returns|deoxys|emerald|delta species|legend maker|holon phantoms|dragon frontiers|power keepers)$)",
    "(?:dp|diamond pearl) (?=(?:mysterious treasures|secret wonders|great encounters|majestic dawn|legends awakened|stormfront)$)", "(?:pl|platinum) (?=(?:rising rivals|arceus)$)",
    "(?:hgss|hs|heartgold soulsilver) (?=(?:unleashed|undaunted|triumphant)$)",
    "(?:bw|black white) (?=(?:emerging powers|noble victories|next destinies|dark explorers|dragons exalted|boundaries crossed|plasma storm|plasma freeze|plasma blast|legendary treasures)$)",
].map(era => `^${era}`).join("|"));
/** The older sets that are left out above, by the spelling two names are compared in. */
const ERA_SETS = new Map(["Ruby & Sapphire", "Team Magma vs Team Aqua", "FireRed & LeafGreen", "Team Rocket Returns", "Deoxys", "Emerald", "Delta Species", "Legend Maker", "Holon Phantoms", "Dragon Frontiers", "Power Keepers",
    "Diamond & Pearl", "Mysterious Treasures", "Secret Wonders", "Great Encounters", "Majestic Dawn", "Legends Awakened", "Stormfront", "Rising Rivals", "Arceus", "Unleashed", "Undaunted", "Triumphant",
    "Black & White", "Emerging Powers", "Noble Victories", "Next Destinies", "Dark Explorers", "Dragons Exalted", "Boundaries Crossed", "Plasma Storm", "Plasma Freeze", "Plasma Blast", "Legendary Treasures",
].map(name => [comparable(name), name]));
/** The catalog's name for a value already known to be a set. "EX Emerald" is Emerald: with the era left on, the catalog found no card at all. */
export const fullSetName = (value: string): string | undefined => knownExpansionName(value) ?? ERA_SETS.get(comparable(value));
/** One spelling for a set's name, for comparing two of them. */
function comparable(name: string): string {
    const text = plainText(knownExpansionName(name) ?? name).replace(/^pokemon (?=.)/, "").replace(/ and /g, " ").replace(/\bfire red leaf green\b/, "firered leafgreen")
        // The edition is compared on its own.
        .replace(/^((?:neo|gym) \w+|jungle|fossil|(?:team )?rocket)(?: set)?(?: (?:(?:1st|first) edition|unlimited))?$/, "$1")
        .replace(/^(diamond pearl|black white) base(?: set)?$/, "$1").replace(ERA_FIRST, "").replace(/^rocket$/, "team rocket");
    return text.replace(/^(?:sv )?(?:scarlet violet )?151$/, "151");
}
/** A set read from a card or listing: "OBF EN" and "Obsidian Flames (OBF)" are Obsidian Flames. A code beside another set's
 * name is left as written. Only for a value known to be a set, because "Mew" and "Gen" are ordinary words anywhere else. */
export function observedSetName(value: string): string {
    return knownSetName(value) ?? labelSetName(value) ?? value;
}
function knownSetName(value: string): string | undefined {
    const text = plainText(value);
    for (const [, before, code, after] of [/^()(\S+)(?: en)?(?: (.+))?$/, /^(.+) (\S+)(?: en)?()$/].map(form => form.exec(text) ?? [])) {
        const name = SET_CODES.get(code ?? ""), rest = before || after;
        if (name && (!rest || comparable(rest) === comparable(name))) return name;
    }
    return knownExpansionName(value);
}

// Label names that differ from the card's own set name by more than the year, "Pokemon" and the era.
// Source: PSA's population report and certificate pages.
const LABEL_NAMES: Record<string, string> = { "rocket": "Team Rocket", "fire red leaf green": "FireRed & LeafGreen", "team magma vs aqua": "Team Magma vs Team Aqua",
    "furious fist": "Furious Fists", "game base ii": "Base Set 2" };
const LABEL_ERA = /^(?:ex|diamond pearl|platinum|black white|heartgold soulsilver|hgss) (?=.)/;
/** The set a grading label names. PSA prints the year, "Pokemon" and often the era before it: "2000 POKEMON ROCKET" is Team Rocket and
 * "2004 POKEMON EX TEAM ROCKET RETURNS" is Team Rocket Returns. What remains must be a whole set name, so "Pokemon Japanese Rocket"
 * and "Pokemon Celebrations Classic Collection" stay as written. Base Set does too: its label is checked against the photos. */
function labelSetName(value: string): string | undefined {
    const text = plainText(value), year = /^(?:19|20)\d\d(?: (?:(?:19|20)\d\d|\d\d))? (?=pokemon )/;
    const label = text.replace(year, "").replace(/^pokemon /, "");
    if (label === text) return undefined;
    const rest = label.replace(/ (?:(?:1st|first) edition|unlimited)$/, "");
    for (const name of [rest, rest.replace(LABEL_ERA, "")]) {
        const known = LABEL_NAMES[name] ?? knownSetName(name) ?? EXPANSION_NAMES.get(name);
        if (known && known !== "Base Set") return catalogSetName(known);
    }
    return undefined;
}

const CODE_NOTE = new Set(("a an the and is are at in of on by to near beside next with or its small tiny black dark white boxed box distinct separate visible visibly clear clearly printed print appears shown " +
    "reads reading mark marks marking stamp code set prerelease lower bottom left right corner edge side area card front collector number english language regulation").split(" "));
/** Whether a note about a mark on a card describes only the set code printed beside the number. Prismatic Evolutions prints
 * "PRE EN" there, which reads like a prerelease stamp. The printed word PRERELEASE, or anything else in the note, keeps it a stamp. */
export function describesSetCode(note: string): boolean {
    let codes = 0;
    const rest = note.replace(/[“”"‘’']/g, " ").replace(/\d+\s*\/\s*\d+/g, " ").replace(/\b([A-Z][A-Z0-9]{2})(?: EN)?\b/g, (text, code: string) => {
        if (!SET_CODES.has(code.toLowerCase())) return text;
        codes++;
        return " ";
    });
    return codes > 0 && !/\bPRE[ -]?RELEASE\b/.test(rest) && (rest.match(/[\p{L}\p{N}]+/gu) ?? []).every(word => /^[A-Z]$/.test(word) || CODE_NOTE.has(word.toLowerCase()));
}

// Cards that came in a set's packs with numbers of their own (RC32/RC32, GG70/GG70).
const SUBSET = /^(.+?)\s*(?::\s*|\s)(radiant collection|galarian gallery|trainer gallery|shiny vault)$/i;
/** A set with its year beside it, as sellers fill in eBay's Set field: "2000 Gym Challenge", "Gym Challenge 2000". The year has to fit
 * the set's era, because old cards were reprinted under their old names in 2021. */
function datedSetName(value: string): string | undefined {
    const dated = /^(?:((?:19|20)\d\d) )?(.+?)(?: ((?:19|20)\d\d))?$/.exec(plainText(value)), year = Number(dated?.[1] ?? dated?.[3]);
    const rest = dated?.[2]?.replace(/^pokemon /, "") ?? "", name = year ? knownExpansionName(rest) ?? (EARLY_SETS.has(rest) ? rest : undefined) : undefined;
    return name && isModernSet(name) === year >= 2013 ? name : undefined;
}
/** Whether two names can both be right for one card. The card shows only its main set's symbol, so "Generations" and "Radiant
 * Collection" both fit "Generations: Radiant Collection", a plain "Black Star Promo" or "Promo" fits any promo with the era in its
 * number, and so does that era alone ("SM"). The card's number is compared separately, and tells those apart. */
export function setsAgree(a: string, b: string): boolean {
    // A code paired with another set's title ("SWSH02: Fusion Strike") stays a different name.
    const whole = (name: string) => comparable(datedSetName(name) ?? observedSetName(name));
    if (whole(a) === whole(b)) return true;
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
export const sellerSetName = (set: string) => SHORTENED.find(([catalog]) => setKey(catalog) === setKey(set))?.[1] ?? fullSetName(set)?.replace(/^EX /, "") ?? set;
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
export const EXPANSIONS: readonly string[] = ["Base Set", "Base Set 2", "Jungle", "Fossil", "Team Rocket", "Gym Heroes", "Gym Challenge", "Neo Genesis", "Neo Discovery", "Neo Revelation", "Neo Destiny",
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
    "Destined Rivals", "Black Bolt", "White Flare", "Mega Evolution", "Phantasmal Flames", "Ascended Heroes"];
const EXPANSION_NAMES = new Map(EXPANSIONS.map(name => [plainText(name), name]));
/** Whether a value already read as a set names a real one. Unlike isExpansionName, single words such as "Deoxys" count. */
export const isSetName = (value: string): boolean => isExpansionName(value) || EXPANSION_NAMES.has(plainText(value));
const EXPANSION_NAME = new RegExp(`\\b(?:${[...EXPANSION_NAMES.keys()].sort((a, b) => b.length - a.length).join("|")})\\b`, "g");

/** Whether a note about a photographed symbol names an expansion other than this one.
 * "A flower symbol" names none, and "not the Jungle symbol" doesn't count. */
export function namesAnotherExpansion(note: string, set: string): boolean {
    const own = plainText(set);
    return note.split(/[.,;]/).filter(part => !/\b(?:no|not|without)\b/i.test(part))
        .some(part => (plainText(part).match(EXPANSION_NAME) ?? []).some(name => !(own.match(EXPANSION_NAME) ?? [own]).includes(name)
            && plainText(catalogSetName(name)) !== own));
}

// The EX sets, 2003 to 2007. Their reverse holos have the foil in the artwork, and from Team Rocket Returns on also the set's name printed there.
const EX_SETS = ["Ruby & Sapphire", "Sandstorm", "Dragon", "Team Magma vs Team Aqua", "Hidden Legends", "FireRed & LeafGreen"].map(setKey);
const STAMPED_REVERSES = ["Team Rocket Returns", "Deoxys", "Emerald", "Unseen Forces", "Delta Species", "Legend Maker", "Holon Phantoms", "Crystal Guardians", "Dragon Frontiers", "Power Keepers"].map(setKey);
export const stampsItsReverses = (set: string): boolean => STAMPED_REVERSES.includes(setKey(set));
/** Whether a reverse holo of this set has its foil in the artwork, where other sets put a holo's. */
export const foilsArtworkOfReverses = (set: string): boolean => EX_SETS.includes(setKey(set)) || stampsItsReverses(set);
/** Whether a note about a stamp names only the set, which marks the reverse holos of these sets. An event's name beside it is an added stamp. */
export function namesReverseStamp(note: string, set: string): boolean {
    return stampsItsReverses(set) && (" " + plainText(note) + " ").includes(" " + setKey(set) + " ") && !/\b(?:pre-?release|staff|winner|league|championships?|promo\w*)\b/i.test(note);
}
/** Whether a card's only foil version is its reverse holo, with the foil in the artwork where other sets put a holo's. That is FireRed & LeafGreen
 * from 18 to 103, except 32: "holo" in a photo note or a seller's words means the reverse holo there. */
export function reverseIsOnlyFoil(set: string, number: number | null | undefined): boolean {
    return setKey(set) === "firered leafgreen" && number != null && number >= 18 && number <= 103 && number !== 32;
}
