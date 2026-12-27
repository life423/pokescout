import { heavyPlayWord, sellerConditionClass, spellOutDamaged } from "../../shared/condition-wording.ts";
import type { ConditionClass } from "../../shared/market-value.ts";
import { conditionCode, type ConditionCode } from "../../shared/photo-grade.ts";
import { titleCondition } from "./condition.ts";
import { defectWords, namedDefects, type NamedDefect } from "./named-defects.ts";

// What condition a past ungraded sale was in, from everything saved about the copy, strongest first:
//  1. photos    A checked photo grade that saw the front and the back.
//  2. field     eBay's "Card Condition" field: the seller's own pick from a list, so a claim like the title's and no check of the copy.
//  3. title     A condition the title states.
//  4. defects   Damage or wear the seller describes.
//  5. wording   Loose words ("clean", "pack fresh", "see photos"): noted, but the condition stays unknown, without chances.
//               Too few such sales have a second, independent source for their condition to learn what the words mean.
//  6. none      Nothing. The sale speaks for the printing as a whole.
// The strongest one sets the answer. The rest is kept beside it, and every disagreement is listed.
// The selling price is no part of this: it isn't in the input, and dollar amounts are cut from the seller's words. A sale
// filed by its own price would help set the very price it was filed by.
// What this answers is what was said about a copy, not what it is worth: filing sales by eBay's field did not make prices
// more accurate when tested, so nothing here should feed a price without a test of its own.
// Not used by the app yet.

export type Rung = "photos" | "field" | "title" | "defects" | "wording" | "none";
const RUNGS: readonly Rung[] = ["photos", "field", "title", "defects", "wording"];

/** Everything about one sale that may decide its condition. */
export interface SaleEvidence {
    title: string;
    /** The card's name and set: the "Tears" of "Misty's Tears" is no damage. */
    names?: readonly string[];
    /** `verified`: the photos are of this copy and this card, not a stock picture. */
    photos?: { condition: ConditionCode; front: boolean; back: boolean; verified: boolean } | null;
    /** eBay's "Card Condition" in English ("Lightly played (Excellent)"). */
    field?: string | null;
    /** The seller's notes on the copy, already cut from the description (sellerDescriptionNotes). */
    notes?: readonly string[] | null;
    /** The saved read of a title the rules couldn't settle. */
    titleRead?: { condition: ConditionClass; confidence: number } | null;
}

export interface Seen {
    rung: Exclude<Rung, "none">;
    /** What was seen, as the chances are filed: "field:LP", "defects:marked", "wording:clean". */
    signal: string;
    /** The condition it states, or null when it only hints. */
    says: ConditionCode | null;
    /** False when it is kept for the record but too weak to set the condition (photos of one side). */
    counts: boolean;
}
/** How often two sources gave the same condition, where both spoke ("field" and "title", say). Counted, never assumed. */
export function agreement(answers: readonly ConditionAnswer[], first: Seen["rung"], second: Seen["rung"]): { sales: number; same: number } {
    const pairs = answers.flatMap(({ seen }) => {
        const of = (rung: Seen["rung"]) => seen.find(item => item.rung === rung && item.says);
        const a = of(first), b = of(second);
        return a && b ? [agree(a, b)] : [];
    });
    return { sales: pairs.length, same: pairs.filter(Boolean).length };
}
export interface Conflict { signals: [stronger: string, weaker: string]; says: [ConditionCode, ConditionCode | "not NM"] }

/** Shares that add up to 1. eBay's field has no Damaged: what it calls heavily played may be either, so that part stays
 * in `heavyOrDamaged` and is never split by guess. */
export type Chances = Record<ConditionCode, number> & { heavyOrDamaged: number };
export interface ConditionAnswer {
    /** The condition the strongest evidence states. "unknown" when there is none, or only hints. */
    condition: ConditionClass;
    rung: Rung;
    /** How often copies with this evidence turned out to be each condition. Null when too few were ever checked to say,
     * and always for loose words. */
    chances: Chances | null;
    /** The past copies and cards behind the chances, or how many there were when they were too few. */
    checked: { signal: string; sales: number; cards: number } | null;
    seen: Seen[];
    /** Every defect the seller names, beside the condition and never instead of it. eBay's field adds none: "Fuzzy corners"
     * under "Lightly played" is its meaning of the level, not a remark on this copy. */
    defects: (NamedDefect & { source: "title" | "notes" })[];
    conflicts: Conflict[];
}

/** One past sale whose condition a different, independent source also gives. */
export interface CheckedSignal { card: string; signal: string; truth: ConditionCode | "HP/DMG" }
export type ChanceTable = ReadonlyMap<string, { sales: number; cards: number; chances: Chances }>;
/** Under this many checked sales, or cards, there are no chances: one card's sellers don't speak for every card's. */
export const ENOUGH_CHECKED = { sales: 20, cards: 5 } as const;

/** How often each signal went with each condition. Every signal is kept, so a thin one can say how thin it is. */
export function learnChances(checked: readonly CheckedSignal[]): ChanceTable {
    const groups = new Map<string, CheckedSignal[]>();
    for (const item of checked) groups.set(item.signal, [...groups.get(item.signal) ?? [], item]);
    return new Map([...groups].map(([signal, items]) => {
        const share = (truth: CheckedSignal["truth"]) => items.filter(item => item.truth === truth).length / items.length;
        return [signal, { sales: items.length, cards: new Set(items.map(item => item.card)).size,
            chances: { NM: share("NM"), LP: share("LP"), MP: share("MP"), HP: share("HP"), DMG: share("DMG"), heavyOrDamaged: share("HP/DMG") } }];
    }));
}

const withoutPrices = (text: string) => text.replace(/(?:US\s*)?\$\s*\d[\d,.]*|\b\d[\d,.]*\s*(?:dollars|usd)\b/gi, " ");

/** How bad the defects a seller names are. The title rules say which ones make a card Damaged. */
function defect(words: string, names: readonly string[]): "broken" | "marked" | "worn" | null {
    const found = namedDefects(words, names);
    if (titleCondition(`NM. ${defectWords(words, names)}`) === "DMG") return "broken";
    if (!found.length) return null;
    return found.every(item => WEAR.has(item.defect)) ? "worn" : "marked";
}
/** Ordinary play wear. Anything else is a mark of its own. */
const WEAR: ReadonlySet<string> = new Set(["whitening", "scuffs", "edge wear", "corner wear", "surface wear"]);

/** Words that lean one way without naming a condition. */
const WORDS: readonly [name: string, words: RegExp][] = [
    ["fresh", /\b(?:pack[\s-]*fresh|gem|minty|n\s*\.\s*m\b)/i],
    ["clean", /\b(?:clean|crisp|sharp|gorgeous|flawless|(?:great|nice|good|amazing|beautiful|fantastic)\s+(?:condition|shape|card|copy))\b/i],
    ["played", /\b(?:played|worn|wear|rough|well[\s-]loved)\b/i],
    ["look", /\b(?:see|read|check|view)\s+(?:the\s+|all\s+)?(?:pics?|pictures?|photos?|images?|scans?|desc(?:ription)?)\b/i],
];

/** Every piece of evidence, strongest first. */
function gather({ title, names = [], photos, field, notes, titleRead }: SaleEvidence): Seen[] {
    const seen: Seen[] = [], words = withoutPrices(title);
    const add = (rung: Seen["rung"], what: string, says: ConditionCode | null, counts = true) => {
        const signal = `${rung}:${what}`;
        if (!seen.some(item => item.signal === signal)) seen.push({ rung, signal, says, counts });
    };
    if (photos) {
        const whole = photos.front && photos.back && photos.verified;
        add("photos", whole ? photos.condition : `${photos.condition} in part`, photos.condition, whole);
    }
    const listed = conditionCode(sellerConditionClass(field));
    if (listed) add("field", listed, listed);
    const stated = titleCondition(words, names) ?? titleCondition(spellOutDamaged(words), names) ?? (heavyPlayWord(words) ? "HP" : null);
    if (stated) add("title", stated, stated);
    for (const text of [...notes ?? [], ...stated ? [] : [words]].map(withoutPrices)) {
        const found = defect(text, names);
        if (found) add("defects", found, found === "broken" ? "DMG" : null);
    }
    if (!stated) {
        if (titleRead && titleRead.condition !== "unknown") add("wording", `read ${titleRead.condition}`, null);
        for (const [name, pattern] of WORDS) if (pattern.test(words)) add("wording", name, null);
    }
    return seen.sort((a, b) => RUNGS.indexOf(a.rung) - RUNGS.indexOf(b.rung));
}

/** Every defect named anywhere, once per source. */
function defectsIn({ title, names = [], notes }: SaleEvidence): ConditionAnswer["defects"] {
    const from = (source: "title" | "notes", texts: readonly string[]) => {
        const found = texts.flatMap(text => namedDefects(withoutPrices(text), names));
        return found.filter((item, index) => found.findIndex(other => other.defect === item.defect) === index).map(item => ({ ...item, source }));
    };
    return [...from("title", [title]), ...from("notes", notes ?? [])];
}

/** eBay's lowest choice covers Damaged too, so "Heavily played (Poor)" and a damaged copy agree. */
const agree = (a: Seen, b: Seen) => a.says === b.says ||
    (a.rung === "field" && a.says === "HP" && b.says === "DMG") || (b.rung === "field" && b.says === "HP" && a.says === "DMG");

function conflictsIn(seen: readonly Seen[]): Conflict[] {
    return seen.flatMap((stronger, index) => seen.slice(index + 1).flatMap((weaker): Conflict[] => {
        const signals: Conflict["signals"] = [stronger.signal, weaker.signal];
        if (stronger.says && weaker.says) return agree(stronger, weaker) ? [] : [{ signals, says: [stronger.says, weaker.says] }];
        // A described dent or scratch names no condition, but it isn't what Near Mint means.
        return stronger.says === "NM" && weaker.signal === "defects:marked" ? [{ signals, says: ["NM", "not NM"] }] : [];
    }));
}

/** The condition of one past sale from what was saved about the copy. `table` holds the chances learned from checked sales. */
export function conditionFromEvidence(evidence: SaleEvidence, table: ChanceTable = new Map()): ConditionAnswer {
    const seen = gather(evidence), usable = seen.filter(item => item.counts), top = usable[0];
    const defects = defectsIn(evidence);
    if (!top) return { condition: "unknown", rung: "none", chances: null, checked: null, seen, defects, conflicts: conflictsIn(seen) };
    // Several hints on one rung: the one checked on the most sales speaks. A hint that states a condition comes before one that doesn't.
    const same = usable.filter(item => item.rung === top.rung), known = (item: Seen) => table.get(item.signal)?.sales ?? 0;
    const best = same.sort((a, b) => Number(Boolean(b.says)) - Number(Boolean(a.says)) || known(b) - known(a))[0]!;
    const learned = table.get(best.signal), enough = best.rung !== "wording" && learned && learned.sales >= ENOUGH_CHECKED.sales && learned.cards >= ENOUGH_CHECKED.cards;
    return { condition: best.says ?? "unknown", rung: best.rung, chances: enough ? learned.chances : null,
        checked: { signal: best.signal, sales: learned?.sales ?? 0, cards: learned?.cards ?? 0 }, seen, defects, conflicts: conflictsIn(seen) };
}

