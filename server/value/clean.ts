import { compareCardNumbers } from "../../shared/card-number.ts";
import type { CardPrinting, CheckedSale, DropReason, SoldSale, ValueTarget } from "../../shared/market-value.ts";
import { titleCondition, type TitleRead } from "./condition.ts";
import { decidePrintings } from "./printing.ts";

// The checks that decide which eBay sales may price a card. Each sale is judged once, with one reason.
// PKMNPrices matches each sale to a card and drops unpriced Best Offers, but it doesn't remove lots,
// proxies, autographs, sealed packs or foreign copies, so those rules live here.
//  1. Not this card: another number, language, lot, proxy, slab (rules here and the title read), or
//     another printing (printing.ts). These never plot.
//  2. A price we can't trust: the same item twice, an unpaid auction relisted for less, sellers abroad
//     when US sales are plenty. Sales of unknown sale type stay, at half weight (estimate.ts).
// Each raw sale also gets its condition: the title's own words, else the title read, else unknown.
// Outliers and the window are decided where the value is computed (estimate.ts).

const DAY = 86_400_000;
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

export const RELIST_DAYS = 21;
export const RELIST_DROP = 0.7;
export const RELIST_MIN_WORDS = 7;
/** Sellers abroad are left out only when US sellers alone give this many sales. */
export const US_SALES_ENOUGH = 20;

// A grader's name with a grade, words between allowed ("PSA EX 5", "BGS Gem Mint 9.5"): "ACE SPEC" and "TAG TEAM" cards are not slabs.
const GRADERS = /\b(?:psa|cgc|bgs|beckett|sgc|ace|tag|ags|gma|mnt|hga|pca)\s*(?:(?:gem\s*mint|mint|nm[\s-]?mt|ex[\s-]?mt|vg[\s-]?ex|ex|vg|good|fair|poor|authentic|grade[d]?)\s*)?\d{1,2}(?:\.5)?\b/i;
const LOT = /\b(?:lot|bundle|playset|binder|set of|\d+\s?x|x\s?\d+|\d+\s?cards)\b/i;
const ALTERED = /\b(?:proxy|replica|custom|fan[\s-]?art|orica|fake|altered|trimmed|signed|auto(?:graph(?:ed)?)?|sketch|remarque|reprint|metal|gold[\s-]?(?:plated|foil card)|jumbo|oversized?)\b/i;
// A graded or sealed pack, box or wrapper that names the card on its art, not the card itself.
const SEALED = /\b(?:booster|blister|long|foil|sealed|art)\s+pack\b|\bpack\s+(?:art|sealed)\b|\b(?:booster|display)\s+box\b|\bwrappers?\b|\bpsa\s+pack\b/i;
const SPECIAL = /\b(?:error|misprint|miscut|mis[\s-]?cut|black dot|4th print|fourth print|1999[\s-]2000|uk print|stamped|stamp|prerelease|pre[\s-]release|staff|test print|no symbol|crystal)\b/i;
const LANGUAGE = /\b(?:japanese|japan|jpn|jp|korean|kor|chinese|german|deutsch|french|fran[cç]ais|italian|italiano|spanish|espa[nñ]ol|portuguese|thai|indonesian)\b/i;

function nameWords(printing: CardPrinting) { return `${printing.name} ${printing.set}`.toLowerCase(); }

/** Filter 1, the card itself (its printing aside, which printing.ts decides): null when the sale is this card at this grade. */
export function identityProblem(sale: SoldSale, printing: CardPrinting, target: ValueTarget, read?: TitleRead): DropReason | null {
    if (sale.currency !== "USD") return "not-usd";
    const title = sale.title, own = nameWords(printing);
    const numbers = title.match(/\b[a-z]*\d+[a-z]*\s*\/\s*[a-z]*\d+[a-z]*\b/ig) ?? [];
    if (numbers.some(number => compareCardNumbers(number, printing.number) === false)) return "wrong-card";
    if (printing.finish !== "reverse-holo" && /\breverse\b/i.test(title)) return "wrong-card";
    if (LANGUAGE.test(title)) return "other-language";
    if (LOT.test(title) || read?.lot) return "lot";
    if (ALTERED.test(title) || read?.altered) return "altered";
    if (SEALED.test(title)) return "lot";
    const special = title.match(SPECIAL)?.[0];
    if (special && !own.includes(special.toLowerCase())) return "special-printing";
    if (target.kind === "raw") {
        if (sale.grader || sale.grade) return "other-grade";
        if ((GRADERS.test(title) || /\b(?:graded|slab(?:bed)?|gem mint 10)\b/i.test(title)) && !/\bungraded\b/i.test(title)) return "graded-as-raw";
        if (read?.graded) return "graded-as-raw";
        return null;
    }
    if (sale.grader !== target.grader || sale.grade === null || Number(sale.grade) !== Number(target.grade)) return "other-grade";
    if ((sale.qualifier ?? null)?.toLowerCase() !== (target.qualifier ?? null)?.toLowerCase()) return "other-grade";
    const named = [...title.matchAll(/\b(PSA|CGC|BGS|SGC|TAG|ACE)\s*(?:gem\s*mint\s*|mint\s*|nm[\s-]?mt\s*|grade\s*)?(\d{1,2}(?:\.5)?)\b/ig)];
    if (named.some(match => match[1]!.toUpperCase() !== target.grader || Number(match[2]) !== Number(target.grade))) return "other-grade";
    if (target.grade === "10" && !target.qualifier && /\b(?:pristine|black label)\b/i.test(title)) return "other-grade";
    return null;
}

function titleKey(title: string) {
    return new Set(title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(word => word.length > 1));
}
function sameTitle(a: string, b: string) {
    const left = titleKey(a), right = titleKey(b);
    return left.size === right.size && [...left].every(word => right.has(word));
}

/** The raw sales whose condition the title rules can't settle, and that may still be this card: the ones worth a title read. */
export function needsRead(sales: readonly SoldSale[], printing: CardPrinting, target: ValueTarget): SoldSale[] {
    if (target.kind !== "raw") return [];
    return sales.filter(sale => !titleCondition(sale.title) && identityProblem(sale, printing, target) === null);
}

/** Filters 1 and 2, the printing call and each raw sale's condition. Sales come back newest first. */
export function checkSales(input: readonly SoldSale[], printing: CardPrinting, target: ValueTarget, reads: ReadonlyMap<number, TitleRead> = new Map()): CheckedSale[] {
    const items = [...input].sort((a, b) => b.soldOn.localeCompare(a.soldOn) || b.id - a.id);
    const printings = decidePrintings(items, printing, sale => reads.get(sale.id)?.edition ?? null);
    const seenItems = new Set<string>();
    const checked: CheckedSale[] = items.map(sale => {
        const read = reads.get(sale.id), stated = target.kind === "raw" ? titleCondition(sale.title) : null;
        const condition = target.kind !== "raw" ? null : stated ?? read?.condition ?? "unknown";
        const base = { ...sale, counted: false, note: null, weight: 0, condition, conditionFrom: stated ? "title" as const : read && read.condition !== "unknown" ? "read" as const : null };
        const call = printings.get(sale.id);
        if (call && !call.ok) return { ...base, reason: call.reason, graph: false };
        const problem = identityProblem(sale, printing, target, read);
        if (problem) return { ...base, reason: problem, graph: false };
        const key = sale.itemId ?? `id:${sale.id}`;
        if (seenItems.has(key)) return { ...base, reason: "duplicate" as const, graph: false };
        seenItems.add(key);
        return { ...base, reason: null, counted: true, graph: true };
    });
    const live = () => checked.filter(sale => sale.counted);
    const drop = (sale: CheckedSale, reason: DropReason, note: string | null = null) => { sale.counted = false; sale.reason = reason; sale.note = note; };

    // US sellers alone when there are plenty of them: overseas prices carry other shipping and fees. A blank country is unknown, not abroad.
    if (live().filter(sale => sale.sellerCountry === "US").length >= US_SALES_ENOUGH)
        for (const sale of live()) if (sale.sellerCountry && sale.sellerCountry !== "US") drop(sale, "foreign-seller");

    // Relist: the same auction title sells again soon after for much less, so the winning bidder likely never paid.
    // Short titles are shared by many sellers (eBay's catalog title), so only a distinctive title can be a relist.
    for (const sale of live()) {
        if (sale.saleType !== "auction" || titleKey(sale.title).size < RELIST_MIN_WORDS) continue;
        const later = checked.find(other => other !== sale && other.graph && other.soldOn >= sale.soldOn &&
            daysBetween(sale.soldOn, other.soldOn) <= RELIST_DAYS && other.price <= sale.price * RELIST_DROP && sameTitle(sale.title, other.title) &&
            !(other.soldOn === sale.soldOn && other.id < sale.id));
        if (!later) continue;
        const gap = daysBetween(sale.soldOn, later.soldOn);
        drop(sale, "unpaid-relist", `Sold again ${gap === 0 ? "the same day" : `${gap} day${gap === 1 ? "" : "s"} later`} for $${later.price.toFixed(2)}`);
    }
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
