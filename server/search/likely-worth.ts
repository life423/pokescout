import type { ListingReview } from "../../shared/listing-review.ts";
import { CONDITION_CODES } from "../../shared/photo-grade.ts";
import { CONDITION_STEP, MODERN_STEP } from "../../shared/pokescout-price.ts";

// What a copy is likely worth beside a near mint one. The photos leave more than one condition possible, so each of the five
// gets a chance, and the copy is worth the average of what they sell for. The seller's own word is the most it can be.

export type Kind = "near-mint" | "lightly-played" | "moderately-played" | "heavily-played" | "damaged";
const KINDS: Kind[] = ["near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"];
/** Where each condition but the last ends: half a grade below its lowest PSA grade, because PSA gives whole grades. That expects 74 near
 * mint readings of the 155 below, and there were 74. Ending at the grade itself expected 62. */
const LOWEST = [6.5, 5.5, 3.5, 2.5];
/** How PSA graded 101 slabs our strong grade had read, 155 readings: on average this line, and this far off it. */
const REAL = { start: -0.4903, perGrade: 0.9128, off: 1.6578 };

/** The share of the normal curve below z (Abramowitz and Stegun 26.2.17). */
function below(z: number): number {
    const t = 1 / (1 + 0.2316419 * Math.abs(z)), tail = Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI) *
        t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return z > 0 ? 1 - tail : tail;
}
/** The same chances for a copy that can be no better than `limit`: the ones above it move down to it. */
export function limited(each: readonly number[], limit: Kind | null): number[] {
    const cap = limit ? KINDS.indexOf(limit) : 0;
    return each.map((chance, index) => index < cap ? 0 : index === cap ? each.slice(0, cap + 1).reduce((sum, value) => sum + value, 0) : chance);
}
/** The chance that a copy our photos grade `grade` is really in each condition, best first. */
export function chances(grade: number, limit: Kind | null): number[] {
    const middle = REAL.start + REAL.perGrade * grade, under = LOWEST.map(lowest => below((lowest - middle) / REAL.off));
    return limited(KINDS.map((_, index) => (index ? under[index - 1]! : 1) - (under[index] ?? 0)), limit);
}
/** What the copy is worth on average, as a share of a near mint one. */
export const likelyWorth = (grade: number, limit: Kind | null, modern: boolean) =>
    chances(grade, limit).reduce((sum, chance, index) => sum + chance * (modern ? MODERN_STEP : CONDITION_STEP)[CONDITION_CODES[index]!], 0);

/** The seller's word where it holds the copy below what its photos earned. */
export function limitOf({ conditionAssessment: held, photoAssessment: photos }: Pick<ListingReview, "conditionAssessment" | "photoAssessment">): Kind | null {
    return !held || !photos || held.condition === photos.condition && held.grade === photos.grade || !KINDS.includes(held.condition as Kind) ? null : held.condition as Kind;
}
