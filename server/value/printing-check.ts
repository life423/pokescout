import type { CardPrinting, DropReason, Mismatch } from "../../shared/market-value.ts";
import { POKEMON_NAMES } from "../../shared/card-text.ts";
import { compareCardNumbers } from "../../shared/card-number.ts";
import { hasClassicPrinting } from "../search/catalog/backup-scans.ts";
import { isModernSet, namesAnotherExpansion, setKey } from "../../shared/sets.ts";

// Whether a title's own words say it is another product than this printing: a later reprint that kept the name and number, a
// tournament deck copy, a stamped or patterned version, another finish, another language, a slab from a small grader, more than
// one card. One place for these, so what may price a card (clean.ts) and what may be bought as it (flips/match.ts) agree.
// Every answer names its reason. The price is never looked at: a cheap or dear sale is no proof that it is another card.

/** How each mismatch is filed among the reasons a sale can be left out. */
export const MISMATCH_REASON: Record<Mismatch, DropReason> = {
    "world-championships": "wrong-card", "anniversary-reprint": "wrong-card", "later-print": "wrong-card", "another-set": "wrong-card", finish: "wrong-card",
    stamped: "special-printing", "foil-pattern": "special-printing", "print-error": "special-printing",
    language: "other-language", "several-cards": "lot", "small-grader": "graded-as-raw", altered: "altered",
};

/** Tournament deck copies of real cards: the same front with a gold signature, another back, and not legal to play. */
const WORLDS = /\bworld'?s?[\s-]+champion(?:s|ships?)?\b|\bchampionships?\b|\bworlds\s+(?:deck|(?:19|20)\d\d)\b|\bwcd\b/i;
const CELEBRATIONS = /\bcelebrations?\b|\bclassic[\s-]+coll(?:ection)?\b|\bccc\b/i;
const OF_25 = /\b25th\b|\bcelebrations?\s+2021\b|\b2021\b(?=.*\bcelebrations?\b)/i, OF_30 = /\b30(?:th|c)\b/i;
/** What a seller says the card would be good for ("perfect for Pokemon 30th anniversary"). */
const OCCASION = /\b(?:perfect|great|ready|ideal)\s+for\s+(?:the\s+)?(?:pok[eé]mon\s+)?(?:(?:25th|30th)\s*)?(?:anniversary|celebrations?)?/gi;
/** An anniversary, but not another one ("20th Anniversary"). */
const ANNIVERSARY = /(?<!\b(?!25|30)\d\dth\s+)\banniversary\b(?!\s+(?:gift|sale|present)\b)|\b25th\b|\b30th\b/i;
/** A seller ruling one of those out ("not a 2004 World Championship Deck", "non-WCD"): only the words right after the denial. */
const RULED_OUT = /\b(?:not|non|no)[\s-]+(?:(?:from|a|the|an|(?:19|20)\d\d)[\s-]+)*(?:world'?s?[\s-]+championships?(?:[\s-]+decks?)?|championships?[\s-]+decks?|wcd|(?:25th|30th)(?:[\s-]+anniversary)?(?:[\s-]+celebrations?)?|celebrations?(?:[\s:-]+classic[\s-]+coll(?:ection)?)?|classic[\s-]+coll(?:ection)?|ccc)\b/gi;
/** A year no card from before the XY era was printed in. */
const LATER_YEAR = /(?<!\b(?:graded|bought|sold|scanned|authenticated)\s(?:in\s)?)\b20(?:1[4-9]|[2-9]\d)\b(?!\s*\/)/i;

const STAMPED = /\bprize packs?\b|\bplay!\s?pok[eé]mon\b|\bpok[eé]mon league\b|\bleague (?:promo|stamp\w*)\b|\bpok[eé]mon cent(?:er|re) (?:stamp\w*|promo)\b|\btrick or trade\b|\bbattle academy\b|\bburger king\b|\bgame\s?stop\b|\beb games\b|\bbuild[\s-]a[\s-]bear\b|\btoys r us\b|\bholiday calendar\b|\bfirst partner\b|\be3\b/i;
const PATTERN = /\bcracked ice\b|\bgalaxy (?:foil|holo)\b|\b(?:master|pok[eé]|great|ultra|quick|dusk|friend|love)\s?ball (?:pattern|foil|holo|reverse|mirror|parallel)\b|\bmirror holo\b/i;
const PRINT_ERROR = /\binsufficient ink\b|\bmissing (?:symbol|stamp|ink|rarity)\b|\bno rarity\b|\bcrimped\b|\bprint(?:ing)? error\b/i;

const NOT_HOLO = /\b(?:non?|not)[\s-]?(?:a[\s-])?(?:holo(?:foil|graphic)?|foil)\b(?!\s*bleed)/i;
const REVERSE = /\brev(?:erse)?\b(?!iew)|\breverse[\s-]?holo/i, NOT_REVERSE = /\b(?:non?|not)[\s-](?:a[\s-])?rev(?:erse)?\b/i;

// Spellings and codes beyond the full language names clean.ts knows.
const LANGUAGE = /\b(?:portug\w*|brazil\w*|jap|jpn?|dutch|polish|russian|deutsche?|francais|espanol)\b|[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\p{Script=Hangul}]/iu;
/** Japanese set codes, such as SV2a, S12a, SM8b and M2a. English codes and card numbers have no such letter after the digits. */
const JAPANESE_SET = /\b(?:sv|sm|s|m)\d{1,2}[abdhiklmprsvw]\b/i;
/** A bare language code as a seller's form writes it ("Holo Rare IT 1999"). In capitals inside a title that isn't, and never beside
 * another word in capitals, where it is just a word ("READ IT"). */
const LANGUAGE_CODE = /(?<![A-Z]{2,}[^A-Za-z0-9]{1,3})\b(?:IT|ES|FR|PT|KR|CN|FRA|ESP|POR|GER)\b(?!['’]|[^A-Za-z0-9]{1,3}[A-Z]{2,}\b)/;

/** Small graders, and any company's half grade ("CHC 9.5"). The large ones are clean.ts's. */
const SMALL_GRADER = /\b(?:arena club|cmg|pgs|egs|ksa|rcg|psg|bccg|cga|mgc|tga|tqg|chc|brg|pgi|wcg|ucg)\s*(?:10|[1-9](?:\.5)?)\b|\b(?:psa|cgc|bgs|sgc|beckett)[\s-]*(?:slab(?:bed)?\s*)?authentic(?:ated)?\b/i;
const HALF_GRADE = /\b(?!HOLO|RARE|CARD|WOTC)[A-Z]{3,4}\s?[4-9]\.5\b/;

const REMADE = /\b(?:gold(?:en)?[\s-]*(?:metal|plated)|24k|metal|novelty|fan[\s-]?made|inked|re-?colou?red|restored|re-?backed|repaired|counterfeit|unlicensed|inauthentic|unofficial|not (?:authentic|real|genuine|official))\b/i;
/** On a card from before gold secret rares, a "gold card" is a novelty copy. */
const GOLD = /\bgold(?:en)?[\s-]*(?:foil|card)\b/i;
const CHOICE = /\b(?:you pick|pick (?:your|a) card|choose (?:your|a) card|(?:your|card) choice)\b/i;

const names = [...POKEMON_NAMES].map(name => name.toLowerCase()).filter(name => name.length > 3).sort((a, b) => b.length - a.length)
    .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
/** Another Pokemon joined to the title with a plus or an "and": two cards in one sale. */
const JOINED = new RegExp(String.raw`(?:\+|&|\band\b|\bw\/|\bwith\b)\s*(?:a\s+)?(?:dark\s+|light\s+|shining\s+|mega\s+)?(${names})\b|\b(${names})(?:\s+(?:ex|gx|v|vmax|vstar))?\s*(?:\+|&|\band\b)`, "gi");
/** A case or sleeve with that Pokemon on it, thrown in with the card. */
const HOLDER = /^\s*(?:hard\s+|card\s+)?(?:case|sleeves?|top\s?loader|holder|pin|coin|sticker)\b/i;
function namesTwo(title: string, own: string): boolean {
    return [...title.matchAll(JOINED)].some(match => !HOLDER.test(title.slice(match.index + match[0].length)) && !own.includes((match[1] ?? match[2])!.toLowerCase()));
}
/** The title with the card's own name out of it, which can hold a set's ("Espeon & Deoxys GX", "Team Rocket's Mewtwo ex"). */
const withoutName = (title: string, name: string) => name.split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 2)
    .reduce((rest, word) => rest.replace(new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, "giu"), " "), title.replace(/[.,;]/g, " "));
/** Whether the Classic Collection the title means has this card: only then can the words tell a reprint from the original.
 * Those checklists have no set totals, so another card with the same name and number (Charizard 4/130) stays in doubt, and out. */
const reprinted = (title: string, printing: CardPrinting) =>
    !OF_30.test(title) && hasClassicPrinting(printing, "25") || !OF_25.test(title) && hasClassicPrinting(printing, "30");
/** "Deck Exclusives" is a catalog's name for cards that only came in decks. It isn't printed on them, and sellers write "Base Set". */
const deckOnly = (set: string) => setKey(set) === "deck exclusives";
const BASE_SET = /\bbase\s+set\b(?!\s*(?:2|two|ii)\b)/gi;
/** The anniversary set this printing itself is from. */
const anniversaryOf = (set: string) => OF_30.test(set) ? 30 : /\bcelebrations\b|\b25th\b/i.test(set) ? 25 : null;

/** What in the title says this is another product, or null. `written` has had the words that only look like a problem taken out
 * (clean.ts's ownWords), so "Metal Energy" isn't a metal copy. */
export function printingMismatch(written: string, printing: CardPrinting): Mismatch | null {
    const ruledOut = written.match(RULED_OUT)?.join(" ") ?? "", title = written.replace(RULED_OUT, " ").replace(OCCASION, " ");
    const own = `${printing.name} ${printing.set}`.toLowerCase(), modern = isModernSet(printing.set);
    // A promo's number is its own, and its event or anniversary is part of what it is (SWSH145, XY91).
    const promo = /\bpromos?\b/i.test(printing.set);
    /** The words are in the title and aren't this card's own. */
    const says = (rule: RegExp) => { const found = rule.exec(title)?.[0]; return found !== undefined && !rule.test(own) && !own.includes(found.toLowerCase()); };
    if (!promo && says(WORLDS) || WORLDS.test(ruledOut) && WORLDS.test(own)) return "world-championships";
    const anniversary = anniversaryOf(printing.set);
    if (anniversary && (CELEBRATIONS.test(ruledOut) || (anniversary === 25 ? OF_25 : OF_30).test(ruledOut))) return "anniversary-reprint";
    if (anniversary === 25 ? OF_30.test(title) : anniversary === 30 ? OF_25.test(title) : !promo && (says(CELEBRATIONS) || says(ANNIVERSARY)) && reprinted(title, printing)) return "anniversary-reprint";
    if (!modern && !/\b20\d\d\b/.test(printing.set) && LATER_YEAR.test(title)) return "later-print";
    // This card's full number, or a promo's coded one (XY110), settles its set; sellers misname the set of one often enough.
    const numbered = /^[a-z]{2,}\d+$/i.test(printing.number) && new RegExp(`\\b${printing.number}\\b`, "i").test(title) || (title.match(/\b[a-z]*\d+[a-z]*\s*\/\s*[a-z]*\d+[a-z]*\b/ig) ?? []).some(number => compareCardNumbers(number, printing.number) === true);
    if (!numbered && anniversary === null && setKey(printing.set) !== "base set 2" && !title.toLowerCase().includes(setKey(printing.set)) && namesAnotherExpansion(withoutName(deckOnly(printing.set) ? title.replace(BASE_SET, " ") : title, printing.name), printing.set)) return "another-set";
    const plain = NOT_HOLO.test(title), reverse = REVERSE.test(title) && !NOT_REVERSE.test(title);
    // A number past the set's total is a secret rare, which only comes in foil: "non-foil" there is a slip.
    const [place, total] = printing.number.split("/").map(Number), secret = Boolean(place && total && place > total);
    if (printing.finish === "holo" && (plain && !secret || reverse)) return "finish";
    // Sellers' forms call every rare a "Holo Rare", so "holo" alone says nothing against a non-holo card.
    if (printing.finish === "non-holo" && reverse) return "finish";
    if (printing.finish === "reverse-holo" && NOT_REVERSE.test(title)) return "finish";
    if (says(STAMPED)) return "stamped";
    // "Cosmos" is the ordinary foil of older holos; on a modern one it is the version from a deck or a blister.
    if (says(PATTERN) || modern && says(/\bcosmos\b/i)) return "foil-pattern";
    if (says(PRINT_ERROR)) return "print-error";
    if (LANGUAGE.test(title) || JAPANESE_SET.test(title) || /[a-z]/.test(title) && LANGUAGE_CODE.test(title)) return "language";
    if (CHOICE.test(title) || namesTwo(title, own)) return "several-cards";
    if (SMALL_GRADER.test(title) || HALF_GRADE.test(title)) return "small-grader";
    if (says(REMADE) || !modern && says(GOLD)) return "altered";
    return null;
}
