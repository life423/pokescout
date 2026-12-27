import { sellerCeiling, sellerConditionClass } from "../../shared/condition-wording.ts";
import { conditionOrder } from "../../shared/deals.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { CONDITION_CODES, type ConditionCode } from "../../shared/photo-grade.ts";
import { CONDITION_STEP, MODERN_STEP } from "../../shared/pokescout-price.ts";
import { sellerDisclosesCardCrease } from "../ebay/card-damage.ts";
import type { ListingDetails } from "../ebay/listings.ts";
import { betterShares, copyChances } from "./copy-chances.ts";
import { chances, limited, limitOf, type Kind } from "./likely-worth.ts";
import { writtenOn } from "./listing-condition.ts";

// The order of the final picks: what a copy is likely worth, less what its buyer stands to lose, for each dollar it costs.
//   expected value = each condition's chance times what the card sells for in it
//   downside       = each condition's chance times how far the full cost is above that price
//   score          = 100 x (expected value - caution x downside) / full cost

/** How much heavier a dollar of likely loss counts than a dollar of likely gain. */
export const CAUTION = 1;
/** Dollars this printing sells for in each condition. */
export type ConditionPrices = Record<ConditionCode, number>;
export interface Scored { score: number; value: number; downside: number }
export interface Offer { details: Pick<ListingDetails, "id" | "title" | "cardCondition" | "conditionNotes">; review: Pick<ListingReview, "conditionAssessment" | "photoAssessment" | "refreshedTerms" | "strongGrade" | "cautiousGrade"> }

const WORST_FIRST: Kind[] = ["damaged", "heavily-played", "moderately-played", "lightly-played", "near-mint"], BEST_FIRST = WORST_FIRST.toReversed();
/** What the photos earned, before the seller's word lowered it. */
const seen = ({ review }: Offer) => (review.photoAssessment ?? review.conditionAssessment)!;
export const costOf = ({ review }: Offer) => review.refreshedTerms!.total!;

/** The most a copy can be: the lowest of what the listing allows, its seller's own word, a crease or dent the seller names, and
 * writing on the card. Good words set no limit below near mint, so praise never raises a copy. */
export function mostItCanBe(offer: Offer): Kind | null {
    const { title, cardCondition, conditionNotes } = offer.details;
    const limits = [limitOf(offer.review), sellerCeiling(title, cardCondition),
        sellerDisclosesCardCrease([title, ...conditionNotes]) ? "heavily-played" : null, seen(offer).findings.some(writtenOn) ? "damaged" : null];
    return WORST_FIRST.find(kind => limits.includes(kind)) ?? null;
}

/** The lowest photo grade of a card that is worn but not damaged. */
const WORN_GRADE = 3;
/** A copy worth having in some condition. A damaged one is shown only below every sound one, however little it costs. */
export function sound(offer: Offer): boolean {
    const shown = offer.review.conditionAssessment!, { grade, findings } = seen(offer);
    return shown.condition !== "damaged" && mostItCanBe(offer) !== "damaged" && (grade ?? 0) >= WORN_GRADE && !findings.some(finding => finding.severity === "major");
}

/** A price for every condition, from the ones there are: a missing one follows from the nearest known one, by how far apart those two
 * usually sell. A more worn copy is never priced above a cleaner one. Null without any price. */
export function fillPrices(known: Partial<Record<ConditionCode, number>>, modern: boolean): ConditionPrices | null {
    const usual = modern ? MODERN_STEP : CONDITION_STEP, has = CONDITION_CODES.filter(code => (known[code] ?? 0) > 0);
    if (!has.length) return null;
    const place = (code: ConditionCode) => CONDITION_CODES.indexOf(code);
    let most = Infinity;
    return Object.fromEntries(CONDITION_CODES.map(code => {
        const near = has.reduce((best, other) => Math.abs(place(other) - place(code)) < Math.abs(place(best) - place(code)) ? other : best);
        most = Math.min(most, known[near]! * usual[code] / usual[near]);
        return [code, most];
    })) as ConditionPrices;
}

/** What the photos leave possible, before any word of the seller's. `sure` is how sure the measurements are that each condition is likelier
 * than the next worse one, 0 to 1, or null where that was never measured. Whatever judges the photos only has to fill this in. */
export interface Judged { chances: number[]; sure: number[] | null }
/** The first check's grade says less, and a cautious one stands for photos nobody could read, so those only count by themselves: marks
 * nobody wrote down are no sign of a clean card. */
function judged({ review }: Offer, { grade, ...photos } = seen({ review } as Offer)): Judged {
    return grade && review.strongGrade && !review.cautiousGrade ? { chances: copyChances({ ...photos, grade }), sure: betterShares({ ...photos, grade }) }
        : { chances: chances(grade ?? 1, null), sure: null };
}

/** The measurements call it one way in fewer than 19 of 20 refits. */
const SURE = 0.95;
/** On the line between two conditions, the one the seller chose in eBay's condition box decides (Andrew, December 26, 2026). A copy is on
 * the line when its two likeliest conditions are neighbors and what we measured can't say which is likelier. */
export function settled({ chances: each, sure }: Judged, box: string | null | undefined): number[] {
    const [first, second] = each.map((_, index) => index).sort((a, b) => each[b]! - each[a]!) as [number, number];
    const better = Math.min(first, second), worse = Math.max(first, second), share = sure?.[better];
    if (share === undefined || worse - better !== 1 || share > SURE || share < 1 - SURE) return [...each];
    const word = sellerConditionClass(box), chosen = word === "mint" ? 0 : BEST_FIRST.indexOf(word as Kind);
    if (chosen !== better && chosen !== worse) return [...each];
    return each.map((chance, index) => index === chosen ? each[better]! + each[worse]! : index === better || index === worse ? 0 : chance);
}
/** Its seller calls it lightly played, which is the most it counts as, but its photos are surely more likely near mint. */
const lookBetter = (offer: Offer) => mostItCanBe(offer) === "lightly-played" && (judged(offer).sure?.[0] ?? 0) > SURE;

/** The score of one copy. Its photos leave more than one condition possible, up to the most it can be. */
export function scoreCopy(offer: Offer, prices: ConditionPrices, caution = CAUTION, limit = mostItCanBe(offer)): Scored {
    const chance = limited(settled(judged(offer), offer.details.cardCondition), limit), cost = costOf(offer);
    let value = 0, downside = 0;
    CONDITION_CODES.forEach((code, index) => {
        value += chance[index]! * prices[code];
        downside += chance[index]! * Math.max(0, cost - prices[code]);
    });
    return { score: 100 * (value - caution * downside) / cost, value, downside };
}

/** Best buy first. Equal scores go to the lower downside, then the lower cost, then the item number, so the same facts always give
 * the same order. When any copy's printing has no price, only the usual shares compare them all: those still order the copies by value
 * for the money, but say nothing about a loss. */
export function finalOrder<Row extends Offer>(rows: readonly Row[], pricesOf: (row: Row) => ConditionPrices | null, modern: boolean): (Scored & { row: Row })[] {
    const shares = modern ? MODERN_STEP : CONDITION_STEP, prices = rows.map(pricesOf), priced = prices.every(price => price !== null);
    const caution = priced ? CAUTION : 0, scaleOf = (index: number) => priced ? prices[index]! : shares;
    const order = rows.map((row, index) => ({ row, scale: scaleOf(index), sound: sound(row), ...scoreCopy(row, scaleOf(index), caution) }))
        .sort((a, b) => Number(b.sound) - Number(a.sound) || b.score - a.score || a.downside - b.downside || costOf(a.row) - costOf(b.row) ||
            (a.row.details.id < b.row.details.id ? -1 : a.row.details.id > b.row.details.id ? 1 : 0));
    // A copy that looks better than its seller's "lightly played" passes the lightly played ones right ahead of it when it is the better
    // buy by its photos alone. It never passes any other copy that way: its worth stays that of a lightly played one.
    const byPhotos = ({ row, scale }: typeof order[number]) => scoreCopy(row, scale, caution, null).score;
    for (let from = 1; from < order.length; from++) {
        const copy = order[from]!;
        if (!copy.sound || !lookBetter(copy.row)) continue;
        let to = from;
        while (to > 0 && mostItCanBe(order[to - 1]!.row) === "lightly-played" && !lookBetter(order[to - 1]!.row) && byPhotos(copy) > byPhotos(order[to - 1]!)) to--;
        order.splice(to, 0, ...order.splice(from, 1));
    }
    return order.map(({ row, score, value, downside }) => ({ row, score, value, downside }));
}

/** The copies to show, in their order: the best ones, with room kept for the best clean copy and for the best worn one that costs
 * less than every clean one. Both are good ways to buy a card. Shining Gyarados 65/64, December 26: a near mint copy and a worn one
 * at half its price were both worth showing. */
export function shownOf<Row extends Offer>(order: readonly Row[], places: number): Row[] {
    const good = order.filter(sound), clean = (row: Row) => conditionOrder[row.review.conditionAssessment!.condition!] >= conditionOrder["lightly-played"];
    const least = Math.min(...good.filter(clean).map(costOf));
    const kept = new Set([order[0], good.find(clean), good.find(row => !clean(row) && costOf(row) < least)].filter(row => row !== undefined).slice(0, places));
    for (const row of order) if (kept.size < places) kept.add(row);
    return order.filter(row => kept.has(row));
}
