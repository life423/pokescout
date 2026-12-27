import { sellerCeiling } from "../../shared/condition-wording.ts";
import { conditionOrder } from "../../shared/deals.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { CONDITION_CODES, type ConditionCode } from "../../shared/photo-grade.ts";
import { CONDITION_STEP, MODERN_STEP } from "../../shared/pokescout-price.ts";
import { sellerDisclosesCardCrease } from "../ebay/card-damage.ts";
import type { ListingDetails } from "../ebay/listings.ts";
import { copyChances } from "./copy-chances.ts";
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
/** The same, with only the conditions we have a price for. */
export type KnownPrices = Partial<ConditionPrices>;
export interface Scored { score: number; value: number; downside: number }
export interface Offer { details: Pick<ListingDetails, "id" | "title" | "cardCondition" | "conditionNotes">; review: Pick<ListingReview, "conditionAssessment" | "photoAssessment" | "refreshedTerms" | "strongGrade" | "cautiousGrade"> }

const WORST_FIRST: Kind[] = ["damaged", "heavily-played", "moderately-played", "lightly-played", "near-mint"];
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
export function fillPrices(known: KnownPrices, modern: boolean): ConditionPrices | null {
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

/** What the photos leave possible. The first check's grade says less, and a cautious one stands for photos nobody could read, so those
 * only count by themselves: marks nobody wrote down are no sign of a clean card. */
function chancesOf(offer: Offer): number[] {
    const photos = seen(offer), grade = photos.grade ?? 1;
    return limited(offer.review.strongGrade && !offer.review.cautiousGrade ? copyChances({ ...photos, grade }) : chances(grade, null), mostItCanBe(offer));
}

/** The score of one copy. Its photos leave more than one condition possible, up to the most it can be. */
export function scoreCopy(offer: Offer, prices: ConditionPrices, caution = CAUTION): Scored {
    const chance = chancesOf(offer), cost = costOf(offer);
    let value = 0, downside = 0;
    CONDITION_CODES.forEach((code, index) => {
        value += chance[index]! * prices[code];
        downside += chance[index]! * Math.max(0, cost - prices[code]);
    });
    return { score: 100 * (value - caution * downside) / cost, value, downside };
}

/** What a copy counts as worth when its own printing has no price: the least any priced printing of this card in the search sells for in
 * each condition, so not knowing never raises it. A condition one of them has no price for has none here either. */
function leastPrices(prices: readonly KnownPrices[]): KnownPrices {
    return Object.fromEntries(CONDITION_CODES.flatMap(code => prices.length && prices.every(price => price[code]) ? [[code, Math.min(...prices.map(price => price[code]!))]] : []));
}

/** Best buy first. Equal scores go to the lower downside, then the lower cost, then the item number, so the same facts always give
 * the same order. A copy with no price for the condition it most likely is in comes after every sound one that has one: nothing says it is
 * a good buy, and it never moves the others. Such copies are compared with each other by the usual shares, which order them by value for
 * the money but say nothing about a loss. */
export function finalOrder<Row extends Offer>(rows: readonly Row[], pricesOf: (row: Row) => KnownPrices | null, modern: boolean): (Scored & { row: Row })[] {
    const known = rows.map(pricesOf), least = leastPrices(known.filter(prices => prices !== null)), shares = modern ? MODERN_STEP : CONDITION_STEP;
    return rows.map((row, index) => {
        const own = known[index] ?? least, chance = chancesOf(row), priced = Boolean(own[CONDITION_CODES[chance.indexOf(Math.max(...chance))]!]);
        return { row, sound: sound(row), priced, ...scoreCopy(row, priced ? fillPrices(own, modern)! : shares, priced ? CAUTION : 0) };
    }).sort((a, b) => Number(b.sound) - Number(a.sound) || Number(b.priced) - Number(a.priced) || b.score - a.score || a.downside - b.downside || costOf(a.row) - costOf(b.row) ||
            (a.row.details.id < b.row.details.id ? -1 : a.row.details.id > b.row.details.id ? 1 : 0))
        .map(({ row, score, value, downside }) => ({ row, score, value, downside }));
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
