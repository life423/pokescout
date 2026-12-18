import { compareCardNumbers } from "../../shared/card-number.ts";
import type { CardPrinting, CheckedSale, DropReason, SoldSale, ValueTarget } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";

// The checks that decide which eBay sales may price a card. Pure code rules: no fetching, no AI.
// PKMNPrices matches each sale to a card and drops unpriced Best Offers, but it doesn't remove lots,
// proxies, autographs, sealed packs or foreign copies, so those rules live here.
//  1. Wrong card or grade: another printing, grade, lot, language, proxy. These never plot.
//  2. A price we can't trust: no confirmed sale type, the same item twice, non-US sellers when US sales suffice.
//  3. Probably never paid: relisted for much less soon after, an unconfirmed spike, a runaway auction.
// Statistical outliers and the window are decided where the value is computed (estimate.ts).

const DAY = 86_400_000;
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

export const RELIST_DAYS = 21;
export const RELIST_DROP = 0.7;
export const RELIST_MIN_WORDS = 7;
export const SPIKE_RATIO = 1.3;
export const SPIKE_LOOKBACK_DAYS = 60;
export const RUNAWAY_AUCTION_RATIO = 1.5;
export const RUNAWAY_PEER_DAYS = 30;
export const US_SALES_ENOUGH = 5;
export const TYPED_SALES_ENOUGH = 5;

// A grader's name with a grade: "ACE SPEC" and "TAG TEAM" cards are not slabs.
const GRADERS = /\b(?:psa|cgc|bgs|beckett|sgc|ace|tag|ags|gma|mnt|hga|pca)\s*(?:gem\s*mint\s*|mint\s*|nm[\s-]?mt\s*|grade[d]?\s*)?\d{1,2}(?:\.5)?\b/i;
const LOT = /\b(?:lot|bundle|playset|binder|set of|\d+\s?x|x\s?\d+|\d+\s?cards)\b/i;
const ALTERED = /\b(?:proxy|replica|custom|fan[\s-]?art|orica|fake|altered|signed|auto(?:graph(?:ed)?)?|sketch|remarque|reprint|metal|gold[\s-]?(?:plated|foil card)|jumbo|oversized?)\b/i;
// A graded or sealed pack, box or wrapper that names the card on its art, not the card itself.
const SEALED = /\b(?:booster|blister|long|foil|sealed|art)\s+pack\b|\bpack\s+(?:art|sealed)\b|\b(?:booster|display)\s+box\b|\bwrappers?\b|\bpsa\s+pack\b/i;
const SPECIAL = /\b(?:error|misprint|miscut|mis[\s-]?cut|black dot|4th print|fourth print|1999[\s-]2000|uk print|stamped|stamp|prerelease|pre[\s-]release|staff|test print|no symbol|crystal)\b/i;
const LANGUAGE = /\b(?:japanese|japan|jpn|jp|korean|kor|chinese|german|deutsch|french|fran[cç]ais|italian|italiano|spanish|espa[nñ]ol|portuguese|thai|indonesian)\b/i;

function titleEdition(title: string): "first-edition" | "shadowless" | "unlimited" | null {
    if (/\b(?:1st|first)[\s-]*ed(?:ition|\.)?\b/i.test(title)) return "first-edition";
    if (/\bshadowless\b/i.test(title)) return "shadowless";
    if (/\bunlimited\b/i.test(title)) return "unlimited";
    return null;
}

/** The condition a raw sale's title states, when it states one plainly. */
export function statedCondition(title: string): ConditionCode | null {
    const t = title.replace(/[_/|]/g, " ");
    const found = new Set<ConditionCode>();
    if (/\b(?:dmg|damaged|creased?|crease[sd]?|water damage|torn|bent)\b/i.test(t)) found.add("DMG");
    if (/\b(?:hp|heavily[\s-]played|heavy play|poor)\b/i.test(t) && !/\b\d{2,3}\s?hp\b/i.test(t)) found.add("HP");
    if (/\b(?:mp|moderately[\s-]played|moderate play)\b/i.test(t)) found.add("MP");
    if (/\b(?:lp|lightly[\s-]played|light play|excellent)\b/i.test(t)) found.add("LP");
    if (/\b(?:nm|near[\s-]?mint|mint)\b/i.test(t) && !/\bnm[\s-]?mt\b/i.test(t)) found.add("NM");
    // "LP/NM" and similar hedges count as the lower condition.
    for (const condition of ["DMG", "HP", "MP", "LP", "NM"] as ConditionCode[]) if (found.has(condition)) return condition;
    return null;
}

function nameWords(printing: CardPrinting) { return `${printing.name} ${printing.set}`.toLowerCase(); }

/** Filter 1, the card itself: null when the sale is this printing at this grade. */
export function identityProblem(sale: SoldSale, printing: CardPrinting, target: ValueTarget): DropReason | null {
    if (sale.variant.trim().toLowerCase() !== printing.variant.trim().toLowerCase()) return "wrong-card";
    if (sale.currency !== "USD") return "not-usd";
    const title = sale.title, own = nameWords(printing);
    const numbers = title.match(/\b[a-z]*\d+[a-z]*\s*\/\s*[a-z]*\d+[a-z]*\b/ig) ?? [];
    if (numbers.some(number => compareCardNumbers(number, printing.number) === false)) return "wrong-card";
    // "Shared" comps belong to more than one catalog card (reprints listed twice). Keep one only
    // when its title names this card's number; the other title rules still apply.
    // PKMNPrices leaves its Shadowless Unlimited sales unattributed; one counts when its title says Shadowless.
    const edition = titleEdition(title);
    if (sale.attribution !== "exact" && !(sale.attribution === "shared" && namesNumber(title, printing.number)) &&
        !(sale.attribution === "unknown" && printing.edition === "shadowless" && edition === "shadowless")) return "wrong-card";
    if (edition && edition !== (printing.edition ?? "unlimited") && !(printing.edition === "shadowless" && edition === "unlimited")) return "wrong-card";
    if (printing.finish !== "reverse-holo" && /\breverse\b/i.test(title)) return "wrong-card";
    if (LANGUAGE.test(title)) return "other-language";
    if (LOT.test(title)) return "lot";
    if (ALTERED.test(title)) return "altered";
    if (SEALED.test(title)) return "lot";
    const special = title.match(SPECIAL)?.[0];
    if (special && !own.includes(special.toLowerCase())) return "special-printing";
    if (target.kind === "raw") {
        if (sale.grader || sale.grade) return "other-grade";
        if ((GRADERS.test(title) || /\b(?:graded|slab(?:bed)?|gem mint 10)\b/i.test(title)) && !/\bungraded\b/i.test(title)) return "graded-as-raw";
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
const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** Filters 1 to 3. Sales come back newest first. */
export function checkSales(input: readonly SoldSale[], printing: CardPrinting, target: ValueTarget): CheckedSale[] {
    const items = [...input].sort((a, b) => b.soldOn.localeCompare(a.soldOn) || b.id - a.id);
    const seenItems = new Set<string>();
    const checked: CheckedSale[] = items.map(sale => {
        const base = { ...sale, counted: false, note: null, weight: 0, statedCondition: target.kind === "raw" ? statedCondition(sale.title) : null };
        const problem = identityProblem(sale, printing, target);
        if (problem) return { ...base, reason: problem, graph: false };
        const key = sale.itemId ?? `id:${sale.id}`;
        if (seenItems.has(key)) return { ...base, reason: "duplicate" as const, graph: false };
        seenItems.add(key);
        return { ...base, reason: null, counted: true, graph: true };
    });
    const live = () => checked.filter(sale => sale.counted);
    const drop = (sale: CheckedSale, reason: DropReason, note: string | null = null) => { sale.counted = false; sale.reason = reason; sale.note = note; };

    // A sale with no sale type may show a Best Offer's asking price, not what was paid. Leave those out
    // when enough typed sales remain; a thin card (a PSA 10 Base Set Blastoise) keeps them.
    if (live().filter(sale => sale.saleType).length >= TYPED_SALES_ENOUGH)
        for (const sale of live()) if (!sale.saleType) drop(sale, "no-sale-type");

    // US sellers alone when there are enough of them: overseas prices carry other shipping and fees.
    if (live().filter(sale => sale.sellerCountry === "US").length >= US_SALES_ENOUGH)
        for (const sale of live()) if (sale.sellerCountry !== "US") drop(sale, "foreign-seller");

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

    // Raw cards compare like with like: a Near Mint copy above played ones is no spike.
    // Raw sales with no stated condition mix every condition, so neither check can judge them.
    const peers = (sale: CheckedSale) => target.kind === "raw" && !sale.statedCondition ? []
        : live().filter(other => other !== sale && (target.kind === "graded" || other.statedCondition === sale.statedCondition));

    // A jump above every recent sale counts only once a later sale comes in near it. Drops count right away.
    for (const sale of live()) {
        const prior = peers(sale).filter(other => other.soldOn < sale.soldOn && daysBetween(other.soldOn, sale.soldOn) <= SPIKE_LOOKBACK_DAYS);
        if (prior.length < 2 || !prior.every(other => sale.price > other.price * SPIKE_RATIO)) continue;
        const confirmed = peers(sale).some(other => other.soldOn >= sale.soldOn && Math.abs(other.price - sale.price) <= sale.price * 0.25);
        if (!confirmed) drop(sale, "unconfirmed-spike");
    }

    // An auction far above what Buy It Now and accepted offers sold for in the same weeks. Only nearby
    // sales compare: a card whose price tripled since summer is not a runaway auction.
    for (const sale of live()) {
        if (sale.saleType !== "auction") continue;
        const fixed = peers(sale).filter(other => other.saleType !== "auction" && Math.abs(daysBetween(other.soldOn, sale.soldOn)) <= RUNAWAY_PEER_DAYS).map(other => other.price);
        if (fixed.length >= 3 && sale.price > median(fixed) * RUNAWAY_AUCTION_RATIO) drop(sale, "runaway-auction");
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
