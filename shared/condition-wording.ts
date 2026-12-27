import { decideCondition, worseThan, type ConditionGroup } from "./condition-decision.ts";
import type { AiCardCondition } from "./listing-review.ts";

// Card condition comes only from the phase 2 photo assessment. These helpers keep
// the seller's condition wording out of every AI request, so the photos decide alone.

const CONDITION_WORDS = new RegExp([
    String.raw`\bgem\s*-?\s*mint\b`,
    String.raw`\bnear\s*-?\s*mint(?:\s*(?:-|/|to)\s*mint)?\s*\+?`,
    String.raw`\bnm\s*(?:[-/]\s*(?:mt|m|mint)\b)?\s*\+?`,
    String.raw`\bmint\b\s*\+?`,
    String.raw`\b(?:lightly|moderately|heavily)\s+played\b`,
    String.raw`\bplayed\b`,
    String.raw`\b(?:lp|mp|dmg|dm)\b\s*\+?`,
    // HP is also hit points ("80 HP"), which have two or three digits. After a year it is a condition word.
    String.raw`(?<!(?<!\/)\b\d{2,3}\s?)\bhp\b`,
    String.raw`\b(?:excellent|exc|very\s+good|vg|poor|damaged|pack\s+fresh)\b`,
    String.raw`\b(?:great|good|nice|perfect)\s+(?:condition|shape)\b`,
].join("|"), "gi");

/** The listing title with condition words removed; card name, set, number and slab grades stay. */
export function withoutConditionWording(title: string): string {
    return title.replace(CONDITION_WORDS, " ").replace(/\s{2,}/g, " ").replace(/\s+([,.;:)])/g, "$1").trim();
}

/** Item specifics without condition fields such as "Card Condition" or "Condition Description". */
export function withoutConditionSpecifics(aspects: Record<string, string>): Record<string, string> {
    return Object.fromEntries(Object.entries(aspects).filter(([key]) => !/condition/i.test(key)));
}

type ConditionClass = AiCardCondition;
/** Card shops also write "DM" for damaged: in capitals, right after the card number or on its own at the end or before a dash or bracket.
 * With a word of asking beside it, it means a message. Dragon Majesty shortens to it too. */
const DM = /(?:(?<=[\d\])]\s*)\bDM\b|\bDM\b(?=\s*(?:$|[-–,/|)\]])))/g, DRAGON_MAJESTY = /dragon majesty|\d\s*\/\s*70\b/i;
const ASKED_BEFORE = /\b(?:please|pls|just|or|can|send|open|offers?|via|by|my|a|me|to|ask|contact)\s+$/i;
const ASKED_AFTER = /^\s*(?:[:'’?!]|[-–,]?\s*(?:me|us|for|to|with|if|before|offers?|your|any|open|welcome|and|or|questions?|deals?|info|details|prices?|trades?|now|first|please|pls)\b)/i;
/** The title with a "DM" that means damaged written as "DMG". */
export const spellOutDamaged = (title: string) => DRAGON_MAJESTY.test(title) ? title
    : title.replace(DM, (word, at: number) => ASKED_BEFORE.test(title.slice(0, at)) || ASKED_AFTER.test(title.slice(at + word.length)) ? word : "DMG");
/** A seller's explicit condition label is a conflict check, never a grade.
 * Only inspect the listing title and condition field, not boilerplate guides. */
export function listedAsDamaged(title: string, condition?: string | null): boolean {
    return [title, condition ?? ""].some(text => spellOutDamaged(text).split(/[.!?;|]|\b(?:but|however)\b/i).some(part => {
        const clause = part.replace(/\b(?:damaged|dmg)\s+(?:sleeve|case|holder|slab|toploader|packaging|box)\b/gi, "")
            .replace(/\b(?:sleeve|case|holder|slab|toploader|packaging|box)\s+(?:is\s+)?damaged\b/gi, "");
        return /\b(?:damaged|dmg)\b/i.test(clause) &&
            !/\b(?:never|not|no|possibly|might be|may be|could be)\s+(?:badly\s+)?(?:damaged|dmg)\b/i.test(clause);
    }));
}

/** The seller's own word for heavy play. "80 HP" is hit points, not a condition, but "1999 HP" is a year and a condition. */
export function heavyPlayWord(value: string): string | undefined {
    const text = value.replace(/(?<!\/)\b\d{2,3}\s*hp\b|\bhp\s*\d{2,3}\b/gi, "")
        .replace(/\b(?:not|no|without)\s+(?:heavily[ -]played|heavy play(?:ed)?|hp)\b/gi, "");
    return /\b(?:heavily[ -]played|heavy play(?:ed)?|hp)\b/i.exec(text)?.[0];
}

/** Buyer-facing warning. Do not convert the seller's words into a photo grade. */
export function sellerDamageWarning(title: string, label: string | null | undefined): boolean {
    return sellerWarningText(title, label) !== null;
}

export function sellerWarningText(title: string, label?: string | null): string | null {
    const condition = label?.trim() ?? "";
    if (listedAsDamaged(condition)) return `Seller’s condition is “${condition}”.`;
    if (listedAsDamaged(title)) {
        const short = /\bdmg\b/i.exec(title)?.[0].toUpperCase() ?? (spellOutDamaged(title) === title ? null : "DM");
        return short ? `Seller’s title says “${short}” (damaged).` : "Seller’s title says “Damaged”.";
    }
    if (heavyPlayWord(condition)) return `Seller’s condition is “${condition}”.`;
    const word = heavyPlayWord(title);
    return word ? `Seller’s title says “${word}”${/^hp$/i.test(word) ? " (heavily played)" : ""}.` : null;
}

/** Display only: the class a seller's eBay label claims. */
export function sellerConditionClass(label: string | null | undefined): ConditionClass | null {
    const value = (label ?? "").toLowerCase();
    if (/\bnear[\s-]*mint\b|\bnm\b/.test(value)) return "near-mint";
    if (/\bmint\b/.test(value)) return "mint";
    if (/\blightly played\b|\bexcellent\b/.test(value)) return "lightly-played";
    if (/\bmoderately played\b|\bvery good\b/.test(value)) return "moderately-played";
    if (/\bheavily played\b|\bpoor\b/.test(value)) return "heavily-played";
    if (/\bdamaged\b/.test(value)) return "damaged";
    return null;
}

/** Display only: whether the photos bear out the seller's label. "Near mint or better" leaves room for Mint. Without a label there is nothing to differ from. */
export function agreesWithSeller(label: string | null | undefined, condition: string): boolean {
    const claimed = sellerConditionClass(label);
    return claimed === null || claimed === condition ||
        condition === "mint" && claimed === "near-mint" && /\bor better\b/i.test(label ?? "");
}

type Assessed = { condition: ConditionClass | null; grade?: number | null; cgcGrade?: number | null; closeTo?: ConditionClass | null; summary: string };
/** A mixed title counts as the better of its words: "HP/DMG" as heavily played, "LP/MP" as lightly played, "NM/LP" as near mint. */
const CLEAN_CLAIM = /\b(?:near[ -]?mint|nm|mint)\b/i, LIGHT_CLAIM = /\b(?:light(?:ly)?[ -]play(?:ed)?|lp)\b/i, MODERATE_CLAIM = /\b(?:moderate(?:ly)?[ -]play(?:ed)?|mp)\b/i;
const NEAR_MINT_CLAIM = /\b(?:near[ -]?mint|nm)\b/i;
/** "NM/M", "Near mint or better", "pack fresh" and "Mint" leave the copy room to be mint. */
const ROOM_FOR_MINT = /\b(?:near[ -]?mint|nm)\+?\s*(?:(?:or|and|&)\s*(?:better|up|above)|(?:[-/]|to|or)\s*(?:mint|mt|m)\b)|\b(?:gem|pack[ -]?fresh)\b|(?<!near[ -]?)\bmint\b/i;
/** "MP or better" leaves the copy room to be better than it says, and so does "Excellent" on its own. */
const OPEN_CLAIM = /\bexcellent\b|\b(?:played|play|lp|mp)\+?\s*(?:or|and|&)\s*(?:better|up|above)\b/i;
type SellerCeiling = ConditionGroup;
const WORST_FIRST: (ConditionClass | null)[] = ["damaged", "heavily-played", "moderately-played", "lightly-played", "near-mint"];
const NO_CLAIM = /\b(?:not|no|non|isn'?t|never)\s+(?:quite\s+)?(?:near[ -]?mint|nm|mint|lp|mp)\b/gi;
/** "Poor" and "Fair" are conditions below played, and eBay calls heavily played "Poor". Both also describe a price, a photo or the centering,
 * so "Fair" counts only where it stands as a condition: "Fair-", "Fair condition", "Fair/Poor" or the last word.
 * Scyther 10/64, December 26: a "Fair-" copy with one photo led the picks. */
const NOT_THE_CARD = String.raw`(?!\s+(?:cent(?:er|re|ering|ring)|pic|photo|picture|image|light|quality\s+(?:pic|photo|image)|price|deal|offer|value|trade|market|packag))`;
const POOR_WORD = new RegExp(String.raw`(?<!\b(?:not|no|never|isn'?t)\s+)\bpoor\b${NOT_THE_CARD}`, "i");
const FAIR_WORD = /(?<!\b(?:not|no|never|isn'?t|a|very|the|card|world|world's|worlds|state|county|toy|book|trade)\s+)(?<!\bgood\s*(?:\/|-|to|or)\s*)\bfair(?:\s*[-+](?!\w)|\s+(?:condition|shape|cond)\b|\s*(?:\/|-|to)\s*poor\b|\s*(?:$|[)\],|]))/i;
/** The best class one text leaves open. */
function claimedCeiling(text: string): SellerCeiling | null {
    const claim = text.replace(NO_CLAIM, "");
    if (NEAR_MINT_CLAIM.test(claim)) return ROOM_FOR_MINT.test(claim) ? null : "near-mint";
    if (CLEAN_CLAIM.test(claim) || OPEN_CLAIM.test(claim.replace(/\(excellent\)/i, ""))) return null;
    return LIGHT_CLAIM.test(claim) ? "lightly-played" : MODERATE_CLAIM.test(claim) ? "moderately-played"
        : heavyPlayWord(text) || POOR_WORD.test(claim) || FAIR_WORD.test(claim.trim()) ? "heavily-played" : listedAsDamaged(text) ? "damaged" : null;
}
/** The best class left open by a seller who calls the copy near mint, played or damaged, in the title or the condition field: the lower of the two,
 * so a kinder word in one never takes back the other. Koga's Beedrill 9/132, December 26: a $22 copy titled "LP" was graded 7
 * from two photos and led over a clean $35 one shown in ten. */
export function sellerCeiling(title: string, label?: string | null): SellerCeiling | null {
    const claims = [claimedCeiling(title), claimedCeiling(label ?? "")];
    return WORST_FIRST.find((ceiling): ceiling is SellerCeiling => ceiling !== null && claims.includes(ceiling as SellerCeiling)) ?? null;
}

const CLASS_NAME = "near[ -]?mint|mint|(?:lightly|moderately|heavily)[ -]played|damaged|NM|LP|MP";
/** A clause that sums the card up, not one that says where wear is: "supports a lightly played assessment", "overall damaged". */
const VERDICT = new RegExp(`\\b((?:supports?|suggests?|indicates?|fits?|matches|is|are|appears?|looks?|makes?|places?|keeps?|puts?|consistent with|overall)\\b[^.!?;]*?)(["“”']?)\\b(${CLASS_NAME})(?:(?:\\s*(?:/|–|-)\\s*|\\s+(?:to|or)\\s+)(${CLASS_NAME}))?\\b(?=["“”']?\\s*(?:$|[.!?;,)]|and\\b|with\\b|but\\b|based\\b|rather\\b|because\\b|due\\b|overall\\b|for\\b|card\\b|copy\\b|condition\\b|assessment\\b|estimate\\b|grade\\b|range\\b|level\\b|territory\\b))`, "gi");
const SHORT_CLASS: Record<string, ConditionClass> = { nm: "near-mint", lp: "lightly-played", mp: "moderately-played" };
const className = (word: string) => SHORT_CLASS[word.toLowerCase()] ?? word.toLowerCase().replace(/^near ?mint$/, "near-mint").replace(" ", "-");
const DENIED = /\b(?:not|no|never|below|under|than|short of|out of|from|without|isn[’']t)\s+(?:an?\s+|quite\s+)*$/i;
/** "Whitening keeps it out of near mint", below a near mint grade: the next condition up is what it is kept out of. */
const KEPT_OUT = new RegExp(`\\b((?:keeps?|kept|holds?|held)\\b[^.!?;,]{0,30}?\\b(?:out of|below|short of|from)\\s+(?:an?\\s+)?)(${CLASS_NAME})\\b`, "i");
const NEXT_UP: Record<string, string> = { "near-mint": "mint", "lightly-played": "near mint", "moderately-played": "lightly played", "heavily-played": "moderately played" };
/** The condition is settled, so the notes that explain it can't sum the card up as another one.
 * Only that name changes: the wear the notes describe stays as it was read. */
export function agreeingNotes<T extends Assessed & { findings: { detail: string }[] }>(assessment: T): T {
    const { condition } = assessment;
    if (!condition) return assessment;
    const agree = (text: string) => text.split(/(?<=[.!?;])(?=\s)/).map(clause => /^\s*The seller calls it /.test(clause) ? clause
        : clause.replace(KEPT_OUT, (phrase, before: string, name: string) => className(name) !== condition || !NEXT_UP[condition] ? phrase
            : before + (/^[A-Z]/.test(name) ? NEXT_UP[condition]!.replace(/\b[a-z]/g, letter => letter.toUpperCase()) : NEXT_UP[condition]!)).replace(VERDICT, (phrase, before: string, quote: string, first: string, second?: string) => {
            if (DENIED.test(before) || [first, second].some(name => name && className(name) === condition)) return phrase;
            const name = condition.replace("-", " "), titled = /^[A-Z]/.test(first);
            return before + quote + (titled ? name.replace(/\b[a-z]/g, letter => letter.toUpperCase()) : name);
        })).join("");
    const summary = agree(assessment.summary), findings = assessment.findings.map(item => {
        const detail = agree(item.detail);
        return detail === item.detail ? item : { ...item, detail };
    });
    return summary === assessment.summary && findings.every((item, index) => item === assessment.findings[index]) ? assessment : { ...assessment, summary, findings };
}

/** Said of a copy whose seller names a crease that our photo check didn't find, so the buyer isn't surprised by it. */
export const SELLER_CREASE = "Seller mentions a crease or dent.";

const SELLER_CALLS = /\s*The seller calls it (?:near mint|(?:lightly|moderately|heavily) played|damaged)(?: at best)?, so it isn’t shown as better than that\./g;

const SELLER_CALLED = /The seller calls it (near mint|(?:lightly|moderately|heavily) played|damaged)/;
/** The newest condition known from the seller's box. A search page often says only "Ungraded" where the listing names one, so what an
 * earlier look at the listing found still counts, and so does the word its notes gave. */
export const knownBox = (labels: readonly (string | null | undefined)[], notes: string): string | null =>
    labels.find(label => sellerConditionClass(label)) ?? SELLER_CALLED.exec(notes)?.[1] ?? null;

/** The condition this listing's copy counts as: what its photos show, held to its seller's word, with eBay's condition box deciding a copy
 * on the line between two conditions. The seller's word never raises a copy whose photos clearly show more wear. */
export function withinSellerCeiling<T extends Assessed>(assessment: T, title: string, label?: string | null): T {
    const ceiling = sellerCeiling(title, label), seen = assessment.condition;
    const condition = decideCondition({ photos: seen, closeTo: assessment.closeTo, box: sellerConditionClass(label), ceiling });
    if (condition === seen || !condition || !seen) return assessment;
    // The box settled a close call for the better, or for the worse without being a limit.
    if (!ceiling || condition !== ceiling || !worseThan(condition, seen) && seen !== "mint") return { ...assessment, condition };
    const reason = `The seller calls it ${ceiling.replace("-", " ")}${ceiling === "moderately-played" ? " at best" : ""}, so it isn’t shown as better than that.`;
    // A search result can give the title's word and the listing itself a lower one. Only the lower is said.
    return { ...assessment, condition, summary: `${assessment.summary.replace(SELLER_CALLS, "")} ${reason}`.trim() };
}

const SEVERAL_COPIES = "The seller has several of these, so the one you get may not be the one in the photos.";
/** With several copies for sale, the photos show one of them and the buyer may get another. So the listing counts as near mint
 * at best, or lightly played when its seller says so, and no number stands for a copy nobody has seen. Alakazam 1/110, December 26: a photo graded 9 led with 4 for sale. */
export function withinSeveralCopies<T extends Assessed>(assessment: T, copies: number | undefined, title: string, label?: string | null): T {
    if (!copies || copies < 2 || !assessment.condition) return assessment;
    const played = [label ?? "", title].some(text => /\b(?:lightly[ -]played|lp)\b/i.test(text.replace(NO_CLAIM, "")));
    const most = played ? "lightly-played" : "near-mint";
    if (worseThan(assessment.condition, most) || assessment.summary.includes(SEVERAL_COPIES)) return assessment;
    return { ...assessment, condition: most, grade: null, cgcGrade: null, summary: `${assessment.summary} ${SEVERAL_COPIES}`.trim() };
}

/** The photo check's own summary, without what our rules added about the listing. */
export const withoutListingNotes = (summary: string) => summary.replace(SELLER_CALLS, "").replaceAll(SEVERAL_COPIES, "").replaceAll(SELLER_CREASE, "").replace(/\s{2,}/g, " ").trim();
