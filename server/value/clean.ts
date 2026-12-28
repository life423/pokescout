import { compareCardNumbers, normalizeCardNumber } from "../../shared/card-number.ts";
import { setKey } from "../../shared/sets.ts";
import type { CardPrinting, CheckedSale, DropReason, SoldSale, ValueTarget } from "../../shared/market-value.ts";
import { titleCondition, type TitleRead } from "./condition.ts";
import { decidePrintings } from "./printing.ts";
import type { SaleRecord } from "./sale-records.ts";
import { MISMATCH_REASON, printingMismatch } from "./printing-check.ts";

// The checks that decide which eBay sales may price a card. Each sale is judged once, with one reason.
// PKMNPrices matches each sale to a card and drops unpriced Best Offers, but it doesn't remove lots,
// proxies, autographs, sealed packs or foreign copies, so those rules live here.
//  1. Not this card: another number, language, lot, proxy, slab (rules here and the title read), or
//     another printing (printing.ts). These never plot.
//  2. The same item twice. Country and date filters need the selected condition (estimate.ts).
// Each raw sale also gets its condition: the title's own words, else the title read, else unknown.
// Outliers and the window are decided where the value is computed (estimate.ts).

/** Sellers abroad are left out only when US sellers alone give this many sales. */
export const US_SALES_ENOUGH = 20;

// A grader's name with a grade, words between allowed ("PSA EX 5", "BGS Gem Mint 9.5"): "ACE SPEC" and "TAG TEAM" cards are not slabs.
const GRADERS = /\b(?:psa|spa|cgc|bgs|beckett|sgc|ace|tag|ags|gma|mnt|hga|pca|dcm)\s*(?:(?:gem\s*(?:mint|mt)|blue|mint\+?|nm(?:[\s/-]*(?:mt|mint|m))?\+?|ex[\s/-]*(?:mt|nm)\+?|vg[\s/-]*ex\+?|ex|vg|good|fair|poor|authentic|grade[d]?)\s*)?\d{1,2}(?:\.5)?\b/i;
// PSA's own label wording with the grader left out ("BLASTOISE-HOLO #2 NM 7") or one we don't know ("GEM MINT MEW 10"): each grade word goes with one number. Not a fraction or a count.
const PSA_LABEL = /\b(?:gem\s*(?:mt|mint)(?:\s+[a-z]+){0,2}\s*(?:9(?:\.5)?|10)|mint\s*9|(?:nm|near[\s-]?mint)\s*7|vg\s*3)\b(?!\.\d|\s*(?:[/%-]|of\b|x\b))/i;
// "NM Grade 6": a number after "grade" is a grader's, unless the seller is only guessing ("could grade 10", "grade 8+", an app's "FoilSnap grade 8") or it's the card's number ("high grade 4/102").
const NUMBERED_GRADE = /(?<!\b(?:could|would|should|might|may|can|will|to|foilsnap)\s+)\bgrade\s*(?:10|[1-9](?:\.5)?)\b(?!\s*(?:\/|\+|contender|candidate|potential|ready|worthy|hopeful|possible|\?))/i;
// One copy ("1x", "x1") is no lot, and the X of "LV.X 145/147" or "Mega Charizard X 13/94" belongs to the card's name.
const LOT = /\b(?:lot|bundle|playset|binder|set of|(?!0*1\s?x)\d+\s?x|x\s?(?!0*1\b)\d+(?!\s*\/)|\d+\s?cards)\b/i;
const ALTERED = /\b(?:proxy|replica|custom|fan[\s-]?art|orica|fake|altered|trimmed|signed|auto(?:graph(?:ed)?)?|sketch|remarque|reprint|metal|gold[\s-]?(?:plated|foil card)|jumbo|oversized?)\b/i;
// PSA's flaw letters after a grade ("8(OC)", "PSA 8 MK"): such a slab sells well under the plain grade. "ST" and "OF" need their brackets, being words too.
const QUALIFIER = /\b(?:10|[1-9])\s*(?:\(\s*(?:OC|MC|MK|PD|ST|OF)\s*\)|(?:OC|MC|MK|PD)\b)/i;
// A graded or sealed pack, box or wrapper that names the card on its art, not the card itself.
const SEALED = /\b(?:booster|blister|long|foil|sealed|art)\s+pack\b|\bpack\s+(?:art|sealed)\b|\b(?:booster|display)\s+box\b|\bwrappers?\b|\bpsa\s+pack\b/i;
// Words that would read as an alteration, a slab or a special printing but say nothing of the kind: the Metal type, a raw
// copy its seller thinks would grade well ("PSA 10 contender"), and the ordinary 1st Edition stamp.
const HARMLESS = /\bnon[\s-]?metal\b|\bmetal[\s-]+(?:type|energy)\b|\b(?:psa|cgc|bgs)\s*(?:gem\s*(?:mint|mt)\s*)?10\s*(?:contender|candidate|potential|ready|worthy|hopeful)\b|\b(?:1st|first)\s+ed(?:ition|\.)?\s+stamp(?:ed)?\b/gi;
const SPECIAL = /\b(?:error|misprint|miscut|mis[\s-]?cut|black dot|4th print|fourth print|1999[\s-]2000|uk print|stamped|stamp|prerelease|pre[\s-]release|staff|test print|no symbol|crystal)\b/i;
const LANGUAGE = /\b(?:japanese|japan|jpn|jp|korean|kor|chinese|german|deutsch|french|fran[cç]ais|italian|italiano|spanish|espa[nñ]ol|portuguese|thai|indonesian|dutch|ita)\b/i;
// A title in Japanese, Chinese or Korean script, or with the "DE" German sellers put after the set.
const FOREIGN_SCRIPT = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]|\bDE\b(?=.*[a-z]|(?<=[a-z].*))/;

/** "Base Set 2", "Base 2" and "BASE II" name the 2000 reprint of the first set, whose cards share names and sometimes numbers with it.
 * "Base 2/102" is a card number. */
const BASE_SET_2 = /\bbase\s*(?:set\s*)?(?:2|ii|two)\b(?!\s*\/)/i;
/** A title that names the reprint, when the card is from the first set. */
export const namesReprint = (title: string, set: string) => /^base set(?! ?2)\b/.test(setKey(set)) && BASE_SET_2.test(title);

/** Aquapolis and Skyridge number their crystal cards past the set's total (149/147), and the 30th Celebration reprints keep that number.
 * On any other card, "crystal" is a misprint. */
function isCrystalCard({ number }: CardPrinting): boolean {
    const own = normalizeCardNumber(number);
    return own !== null && own.numberPrefix === "" && (own.total === 147 || own.total === 144) && (own.number ?? 0) > own.total;
}

/** The title without the words that only look like a problem: the harmless ones, the card's own ("Metal Energy", "Charizard X"),
 * and "1999-2000", which marks a late printing of the first set alone. */
export function ownWords(title: string, { name, set }: CardPrinting): string {
    let rest = title.replace(HARMLESS, " ");
    // "Reverse Valley", "Reverse World's Giratina": the word after it tells the name from the finish.
    const reversed = /\breverse\s+([a-z]+)/i.exec(name)?.[1];
    if (reversed) rest = rest.replace(new RegExp(`\\breverse\\s+${reversed}\\b`, "gi"), ` ${reversed} `);
    if (/\bmetal\b/i.test(name)) rest = rest.replace(/\bmetal\b/gi, " ");
    // Only the X after the word it belongs to: "LV.X x2" is still two cards.
    const before = /([a-z]+)[\s.-]*\bx\b/i.exec(name)?.[1];
    if (before) rest = rest.replace(new RegExp(`\\b${before}[\\s.-]*x\\b`, "gi"), ` ${before} `);
    return /^base set(?! ?2)\b/.test(setKey(set)) ? rest : rest.replace(/\b1999[\s-]2000\b/g, " ");
}

function nameWords(printing: CardPrinting) { return `${printing.name} ${printing.set}`.toLowerCase(); }

/** Why a sale isn't this card, and the exact mismatch where one reason covers several. */
type Problem = Pick<CheckedSale, "mismatch"> & { reason: DropReason };
/** Filter 1, the card itself (its printing aside, which printing.ts decides): null when the sale is this card at this grade. */
export const identityProblem = (...args: Parameters<typeof findProblem>): DropReason | null => findProblem(...args)?.reason ?? null;
function findProblem(sale: SoldSale, printing: CardPrinting, target: ValueTarget, read?: TitleRead, record?: SaleRecord): Problem | null {
    if (sale.currency !== "USD") return { reason: "not-usd" };
    const own = nameWords(printing), title = ownWords(sale.title, printing);
    const numbers = title.match(/\b[a-z]*\d+[a-z]*\s*\/\s*[a-z]*\d+[a-z]*\b/ig) ?? [];
    if (numbers.some(number => compareCardNumbers(number, printing.number) === false)) return { reason: "wrong-card", mismatch: "another-number" };
    if (printing.finish !== "reverse-holo" && /\breverse\b/i.test(title)) return { reason: "wrong-card", mismatch: "finish" };
    if (namesReprint(title, printing.set)) return { reason: "wrong-card", mismatch: "base-set-2" };
    // The reprint and the original share a name and number, and the original is worth far more.
    if (isCrystalCard(printing) && (/\b30th\b/i.test(printing.set) ? /\b(?:aquapolis|skyridge|2003)\b/i : /\b(?:30th|2026)\b/i).test(title)) return { reason: "wrong-card", mismatch: "anniversary-reprint" };
    if (LANGUAGE.test(title) || FOREIGN_SCRIPT.test(title)) return { reason: "other-language" };
    if (LOT.test(title) || read?.lot) return { reason: "lot" };
    if (ALTERED.test(title) || read?.altered) return { reason: "altered" };
    if (SEALED.test(title)) return { reason: "lot" };
    // "Cosmos" is the ordinary foil of older holos, but on a reverse holo it is another printing.
    if (printing.finish === "reverse-holo" && /\bcosmos\b/i.test(title) && !own.includes("cosmos")) return { reason: "special-printing" };
    const special = title.match(SPECIAL)?.[0];
    if (special && !own.includes(special.toLowerCase()) && !(/^crystal$/i.test(special) && isCrystalCard(printing))) return { reason: "special-printing" };
    const mismatch = printingMismatch(title, printing);
    // A slab's own grader and grade are checked below.
    if (mismatch && !(mismatch === "small-grader" && target.kind === "graded")) return { reason: MISMATCH_REASON[mismatch], mismatch };
    if (target.kind === "raw") {
        if (sale.grader || sale.grade) return { reason: "other-grade" };
        // A numbered grading label such as "NM/MT 6" is not evidence that a
        // raw card is Near Mint, even when the company name is absent.
        if (/\b(?:nm\s*[/\-]\s*mt|ex\s*[/\-]\s*mt|vg\s*[/\-]\s*ex)\s*(?:10|[1-9](?:\.5)?)\b/i.test(title)) return { reason: "graded-as-raw" };
        if ((GRADERS.test(title) || /\b(?:graded|slab(?:bed)?|gem mint 10)\b/i.test(title) || NUMBERED_GRADE.test(title)) && !/\bungraded\b/i.test(title)) return { reason: "graded-as-raw" };
        // The number may be the card's own ("Blastoise NM 7" for a card numbered 7), so that one proves nothing.
        const label = title.match(PSA_LABEL)?.[0].match(/[\d.]+$/)?.[0];
        if (label && !/\bungraded\b/i.test(title) && label !== printing.number.split("/")[0]!.replace(/^0+/, "")) return { reason: "graded-as-raw" };
        if (record?.shows === "reprint") return { reason: "wrong-card", mismatch: "anniversary-reprint" };
        if (record?.shows === "other") return { reason: "wrong-card", mismatch: "other-in-picture" };
        if (read?.graded || record?.graded) return { reason: "graded-as-raw" };
        return null;
    }
    if (sale.grader !== target.grader || sale.grade === null || Number(sale.grade) !== Number(target.grade)) return { reason: "other-grade" };
    if ((sale.qualifier ?? null)?.toLowerCase() !== (target.qualifier ?? null)?.toLowerCase()) return { reason: "other-grade" };
    // PKMNPrices can miss the letters, so the title is read for them too.
    if (QUALIFIER.test(title)) return { reason: "other-grade" };
    const named = [...title.matchAll(/\b(PSA|CGC|BGS|SGC|TAG|ACE)\s*(?:gem\s*mint\s*|mint\s*|nm[\s-]?mt\s*|grade\s*)?(\d{1,2}(?:\.5)?)\b/ig)];
    if (named.some(match => match[1]!.toUpperCase() !== target.grader || Number(match[2]) !== Number(target.grade))) return { reason: "other-grade" };
    if (target.grade === "10" && !target.qualifier && /\b(?:pristine|black label)\b/i.test(title)) return { reason: "other-grade" };
    return null;
}


/** The raw sales whose condition the title rules can't settle, and that may still be this card: the ones worth a title read. */
export function needsRead(sales: readonly SoldSale[], printing: CardPrinting, target: ValueTarget): SoldSale[] {
    if (target.kind !== "raw") return [];
    return sales.filter(sale => !titleCondition(sale.title, [printing.name, printing.set]) && identityProblem(sale, printing, target) === null);
}

/** Original and anniversary Lugia share a number. Even the year and set in a title can be copied.
 * Require a confirmed original even if photo records are temporarily unavailable. */
export function needsOriginalPhoto(printing: CardPrinting, target: ValueTarget): boolean {
    return target.kind === "raw" && printing.cardId === 15587 && printing.set === "Aquapolis" && printing.name === "Lugia";
}

/** From this share of anniversary reprints among a printing's photo-checked sales, an unchecked one is taken for a reprint more likely than not. */
const REPRINT_SHARE = 0.5;
/** Fewer sales confirmed as this card, in a known condition, than this and TCGplayer's number prices no condition of a mixed printing by itself. */
export const ORIGINALS_FOR_MARKET = 3;
/** Whether most of an old card's checked sales are its anniversary reprint. The two share a name and number, and sellers copy the old set and
 * year, so only pictures tell. An unchecked sale then waits for its own: it isn't rejected, and its price is never the reason. */
export function mostlyReprints(sales: readonly SoldSale[], printing: CardPrinting, target: ValueTarget, reads: ReadonlyMap<number, TitleRead>, records: ReadonlyMap<number, SaleRecord>): boolean {
    if (target.kind !== "raw") return false;
    const shown = sales.flatMap(sale => { const shows = records.get(sale.id)?.shows; return shows && !findProblem(sale, printing, target, reads.get(sale.id)) ? [shows] : []; });
    return shown.includes("reprint") && shown.filter(what => what === "reprint").length >= REPRINT_SHARE * shown.length;
}

/** Filters 1 and 2, the printing call and each raw sale's condition. Sales come back newest first. `records`: what a sale's own page says. */
export function checkSales(input: readonly SoldSale[], printing: CardPrinting, target: ValueTarget, reads: ReadonlyMap<number, TitleRead> = new Map(),
    records: ReadonlyMap<number, SaleRecord> = new Map()): CheckedSale[] {
    const items = [...input].sort((a, b) => b.soldOn.localeCompare(a.soldOn) || b.id - a.id);
    const stated = new Map(items.map(sale => [sale.id, target.kind === "raw" ? titleCondition(sale.title, [printing.name, printing.set]) : null]));
    const conditionOf = (sale: SoldSale) => {
        if (target.kind !== "raw") return null;
        const read = reads.get(sale.id)?.condition;
        // Generic praise such as "Nice!" isn't a claim of Near Mint. Apply
        // this to saved reads too, without paying to classify the title again.
        const inferred = read === "NM" && !/\b(?:pack[ -]?fresh|gem|minty|n\s*\.\s*m\.?)\b/i.test(sale.title) ? "unknown" : read;
        return stated.get(sale.id) ?? inferred ?? "unknown";
    };
    const problems = new Map(items.map(sale => [sale.id, findProblem(sale, printing, target, reads.get(sale.id), records.get(sale.id))]));
    const mixed = needsOriginalPhoto(printing, target), reprinted = mostlyReprints(items, printing, target, reads, records);
    const printings = decidePrintings(items, printing, sale => reads.get(sale.id)?.edition ?? null, records, conditionOf);
    const seenItems = new Set<string>();
    const checked: CheckedSale[] = items.map(sale => {
        const condition = conditionOf(sale);
        const base = { ...sale, counted: false, note: null, weight: 0, condition, conditionFrom: stated.get(sale.id) ? "title" as const : condition && condition !== "unknown" ? "read" as const : null };
        const call = printings.get(sale.id);
        if (call && !call.ok) return { ...base, reason: call.reason, ...(call.mismatch && { mismatch: call.mismatch }), graph: false };
        const problem = problems.get(sale.id);
        if (problem) return { ...base, ...problem, graph: false };
        if (mixed && records.get(sale.id)?.shows !== "this card") return { ...base, reason: "unclear-printing" as const, mismatch: "reprint-unconfirmed" as const, graph: false };
        // None of the reprints was named 1st Edition: there was no such reprint.
        if (reprinted && !records.get(sale.id)?.shows && !/\b(?:1st|first)[ -]+ed(?:ition|\.)?\b/i.test(sale.title)) return { ...base, reason: "unclear-printing" as const, mismatch: "reprint-unconfirmed" as const, graph: false };
        const key = sale.itemId ?? `id:${sale.id}`;
        if (seenItems.has(key)) return { ...base, reason: "duplicate" as const, graph: false };
        seenItems.add(key);
        return { ...base, reason: null, counted: true, graph: true, ...(call?.ok && call.from === "default" && { editionAssumed: true }) };
    });
    return checked;
}

/** Whether a title names this card's number: "138/128", "#138" or "138" as a word (leading zeros ignored). */
export function namesNumber(title: string, number: string): boolean {
    const fractions = title.match(/\b[a-z]*\d+[a-z]*\s*\/\s*[a-z]*\d+[a-z]*\b/ig) ?? [];
    if (fractions.some(fraction => compareCardNumbers(fraction, number) === true)) return true;
    const own = number.split("/")[0]!.replace(/^0+(?=\d)/, "");
    if (!/\d/.test(own)) return false;
    return title.split(/[^a-z0-9]+/i).some(word => word.replace(/^0+(?=\d)/, "").toLowerCase() === own.toLowerCase());
}
