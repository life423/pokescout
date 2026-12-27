import { compareCardNumbers, normalizeCardNumber } from "../../shared/card-number.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";
import { catalogSetName, setKey } from "../../shared/sets.ts";
import { canonicalCatalogName, sameCatalogName } from "../identity/catalog-name.ts";
import { resolveCatalog, type CatalogQuery } from "../search/catalog/catalog.ts";

type Identity = Pick<CatalogChoice, "name" | "set" | "number">;
type Request = { name: string; set?: string | null; number?: string | null };

// Match whole provider labels. A series code is evidence too: ME02 and ME02.5
// can never become the same set just because the words after the colon agree.
const SERIES = /^(xy|sm|sv|swsh|ex|me)(\d+(?:\.\d+)?)?\s*[-–—:]\s*/i;
const CATALOG_SERIES = /^(xy|sm|sv|swsh|ex|me)(\d+(?:\.\d+)?)/i;
const EX_SET = /^EX\s+(?=Unseen Forces$|Dragon$|Dragon Frontiers$|Sandstorm$|Hidden Legends$)/i;
export const priceSet = (name: string) => /^base$/i.test(name.trim()) ? "Base Set" : name;
const CLASSIC = "Celebrations Classic Collection";

function setName(label: string): string {
    const name = label.trim().replace(SERIES, "").replace(EX_SET, "")
        .replace(/\band\b/gi, "&")
        .replace(/^(Scarlet & Violet|Sun & Moon|Sword & Shield|XY) Base Set$/i, "$1")
        .replace(/^SM Base Set$/i, "Sun & Moon")
        .replace(/^Celebrations\s*:\s*Classic Collection$/i, CLASSIC)
        .replace(/:\s*(Trainer Gallery|Galarian Gallery)$/i, " $1");
    if (/^(?:Scarlet & Violet )?151$/i.test(name)) return "151";
    return catalogSetName(name);
}

function gallery(number?: string | null) {
    const part = normalizeCardNumber(number);
    if (!part?.number || (part.total != null && part.totalPrefix !== part.numberPrefix)) return null;
    if (part.numberPrefix === "TG") return "Trainer Gallery";
    if (part.numberPrefix === "GG") return "Galarian Gallery";
    return null;
}

function requestedSet(label: string, number?: string | null) {
    const name = setName(label), subset = gallery(number);
    return subset && !/\bGallery$/i.test(name) ? `${name} ${subset}` : name;
}

function matchesSet(reference: CatalogChoice, label: string, typedNumber?: string | null) {
    const key = (name: string) => setKey(priceSet(name.replace(/[()]/g, " ").trim()));
    if (key(setName(reference.set)) !== key(requestedSet(label, typedNumber))) return false;
    const name = label.trim();
    const series = SERIES.exec(name) ?? EX_SET.exec(name);
    if (!series) return !/^[a-z0-9]+:/i.test(name) || /^Celebrations\s*:\s*Classic Collection$/i.test(name);
    if (SERIES.test(name.slice(series[0].length))) return false;
    const id = CATALOG_SERIES.exec(reference.catalogId);
    // The "30th" id names no series, so an unnumbered "ME:" has nothing to disagree with.
    if (!id && series[1] && !series[2]) return true;
    return id?.[1]?.toLowerCase() === (series[1] ?? "ex").toLowerCase() &&
        (!series[2] || Number(id?.[2]) === Number(series[2]));
}

// TCGdex indexes the 25 Classic Collection reprints by checklist position.
// The cards retain their original collector numbers. Keep this translation
// exclusive to this set, so a Base Set original cannot inherit its 2021 date.
// https://api.tcgdex.net/v2/en/sets/cel25cc
// https://assets.pokemon.com/assets/cms2/pdf/trading-card-game/checklist/25th_web_cardlist_en.pdf
const classicNumbers: Record<string, readonly [name: string, number: string]> = {
    CC001: ["Blastoise", "2/102"], CC002: ["Charizard", "4/102"], CC003: ["Venusaur", "15/102"],
    CC004: ["Imposter Professor Oak", "73/102"], CC005: ["Dark Gyarados", "8/82"],
    CC006: ["Here Comes Team Rocket!", "15/82"], CC007: ["Rocket's Zapdos", "15/132"],
    // Birthday Pikachu prints just #24. The price catalog uses the promo series total of 53.
    CC008: ["_____'s Pikachu", "24/53"], CC009: ["Cleffa", "20/111"], CC010: ["Shining Magikarp", "66/64"],
    CC011: ["Team Magma's Groudon", "9/95"], CC012: ["Rocket's Admin.", "86/109"], CC013: ["Mew ex", "88/92"],
    CC014: ["Gardevoir ex", "93/101"], CC015: ["Umbreon ☆", "17/17"], CC016: ["Claydol", "15/106"],
    CC017: ["Luxray GL LV.X", "109/111"], CC018: ["Garchomp C LV.X", "145/147"], CC019: ["Donphan", "107/123"],
    CC020: ["Reshiram", "113/114"], CC021: ["Zekrom", "114/114"], CC022: ["Mewtwo EX", "54/99"],
    CC023: ["Xerneas EX", "97/146"], CC024: ["M Rayquaza EX", "76/108"], CC025: ["Tapu Lele GX", "60/145"],
};

export const CLASSIC_REPRINTS = "Celebrations: Classic Collection";
/** Whether this card also exists as a Classic Collection reprint. It keeps the original's number and set symbol, so a photo can hardly tell them apart.
 * A reading may leave off a form or a Star: "Umbreon" 17/17 still counts. */
export function hasClassicReprint(name: string, number: string | null): boolean {
    const words = (text: string) => canonicalCatalogName(text.replace(/☆/g, " star ")).split(" ").filter(Boolean), read = words(name);
    return Boolean(number && read.length) && Object.values(classicNumbers).some(([printed, own]) => {
        const all = words(printed);
        return (read.every(word => all.includes(word)) || all.every(word => read.includes(word))) && compareCardNumbers(number!, own) === true;
    });
}

// These two are also ordinary cards in the main Celebrations set.
const inBothCelebrations = new Set(["reshiram", "zekrom"]);
/** Collectors shorten the reprints' set to "Classic Collection" or plain "Celebrations". A plain
 * "Celebrations" means the reprints only when the card's name and printed number fit one of them. */
function classicSet(card: Request, year?: number | null): string | null | undefined {
    const set = card.set?.trim();
    if (year !== 2021 || !set) return card.set;
    if (/^classic collection$/i.test(set)) return CLASSIC;
    if (!/^celebrations$/i.test(set)) return card.set;
    const name = sameCatalogName(card.name, deltaGardevoir) ? "Gardevoir ex" : card.name;
    const reprint = Object.values(classicNumbers).some(([printedName, printed]) => sameCatalogName(printedName, name) &&
        (normalizeCardNumber(card.number)?.total != null ? matchesNumber(card.number!, printed)
            : !inBothCelebrations.has(printedName.toLowerCase()) && (!card.number || matchesNumber(card.number, printed))));
    return reprint ? CLASSIC : card.set;
}

const deltaGardevoir = "Gardevoir ex (Delta Species)";
function priceCardName(choice: CatalogChoice) {
    return choice.catalogId === "cel25cc-CC014" && choice.year === 2021 && choice.set === CLASSIC && sameCatalogName(choice.name, "Gardevoir ex")
        ? deltaGardevoir : choice.name;
}

function matchesName(choice: CatalogChoice, name: string) {
    return sameCatalogName(choice.name, name) || sameCatalogName(priceCardName(choice), name);
}

function printedChoice(choice: CatalogChoice): CatalogChoice {
    if (choice.year !== 2021 || choice.set !== CLASSIC || choice.catalogId !== "cel25cc-" + choice.number) return choice;
    const card = classicNumbers[choice.number];
    return card && sameCatalogName(card[0], choice.name) ? { ...choice, number: card[1] } : choice;
}

function matchesNumber(requested: string, actual: string) {
    return compareCardNumbers(requested, actual) === true &&
        (normalizeCardNumber(requested)?.total == null || normalizeCardNumber(actual)?.total != null);
}

/** A promo series runs for years under one catalog date, so that date can't confirm or refute a
 * typed year. Its set and number already name one card, so the year is left out of the match. */
export function numberedPromo(card: { set?: string | null; number?: string | null }) {
    return /\bpromos?\b/i.test(card.set ?? "") && normalizeCardNumber(card.number)?.number != null;
}

export async function valueCatalog(query: CatalogQuery, options?: Parameters<typeof resolveCatalog>[1], lookup = resolveCatalog) {
    if (query.year == null) return lookup(query, options);
    if (numberedPromo(query)) return lookup({ ...query, year: undefined }, options);
    const typedSet = classicSet(query, query.year);
    const set = typedSet && requestedSet(typedSet, query.number);
    const number = query.number;
    const mayBeClassic = query.year === 2021 && (!set || set.toLowerCase() === CLASSIC.toLowerCase());
    const name = mayBeClassic && sameCatalogName(query.name, deltaGardevoir) ? "Gardevoir ex" : query.name;
    // When no set was typed both a normal printing and the reprint can fit.
    // Read the dated name page once and compare their actual printed numbers.
    const classic = number && mayBeClassic
        && Object.values(classicNumbers).some(([printedName, printed]) => sameCatalogName(printedName, name) && matchesNumber(number, printed));
    const request = { ...query, name, ...(set && { set }) };
    // With a number typed, the price record settles the finish. TCGdex's own can be wrong.
    if (number) delete request.finish;
    if (classic) delete request.number;
    else if (number && gallery(number)) request.number = number.split("/")[0];
    const result = await lookup(request, { ...options, preferred: null });
    const candidates = result.candidates.map(printedChoice).filter(choice => !classic || matchesNumber(number, choice.number));
    if (candidates.length === result.candidates.length) return { ...result, candidates };
    return { ...result, candidates, status: result.truncated || candidates.length > 1 ? "ambiguous" as const :
        candidates.length ? "matched" as const : "not-found" as const };
}

function allowsYear(set: string, year: number) {
    return (set.match(/\b(?:(?:19|20)\d{2}|2100)\b/g) ?? []).every(token => Number(token) === year);
}

export function matchesRequest(card: Request, choice: CatalogChoice, year: number) {
    const set = classicSet(card, year);
    return choice.year === year && allowsYear(choice.set, year) && !/\bpromos?\b/i.test(choice.set) &&
        matchesName(choice, card.name) && (!set || matchesSet(choice, set, card.number)) &&
        (!card.number || matchesNumber(card.number, choice.number) ||
            Boolean(gallery(card.number)) && compareCardNumbers(card.number, choice.number) === true);
}

export function matchesDatedCard(reference: CatalogChoice, card: Identity) {
    const a = normalizeCardNumber(reference.number), b = normalizeCardNumber(card.number);
    return reference.year != null && allowsYear(card.set, reference.year) && matchesName(reference, card.name) &&
        matchesSet(reference, card.set) && compareCardNumbers(reference.number, card.number) === true &&
        (a?.total === b?.total && a?.totalPrefix === b?.totalPrefix || a?.total == null && gallery(card.number) != null);
}

export function matchesDatedOption(reference: CatalogChoice, option: Identity & { finish: CatalogChoice["finishes"][number] }, requested?: string | null) {
    // The two catalogs often disagree on a card's finish (30th Celebration above all). The name,
    // set, number and year already name one card, so its price record says which finishes exist.
    return matchesDatedCard(reference, option) &&
        (!requested || matchesNumber(requested, option.number));
}

export function priceQuery(choice: CatalogChoice, set: string, requested?: string | null): CatalogQuery {
    const number = requested && gallery(requested) ? requested : choice.number;
    // For series whose providers use different set labels, look up the name
    // and number once. matchesDatedCard checks the exact set before display.
    const alias = CATALOG_SERIES.test(choice.catalogId) || choice.catalogId.startsWith("cel25cc-") || /&|\band\b/i.test(choice.set);
    return { name: priceCardName(choice), number, ...(!alias && { set: priceSet(set) }) };
}
