/** How a copy's price compares with what it is likely worth. The photos leave more than one condition possible, so each of the five
 * gets a chance, and the copy is worth the average of what they sell for. The seller's own word is the most it can be. */

/** What each condition sells for beside near mint, from past sales: older cards, then modern ones. */
const SHARE = { older: [1, 0.68, 0.52, 0.38, 0.29], modern: [1, 0.82, 0.66, 0.6, 0.58] };
export type Kind = "near-mint" | "lightly-played" | "moderately-played" | "heavily-played" | "damaged";
const KINDS: Kind[] = ["near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"];
/** The lowest PSA grade of each condition. */
const LOWEST = [7, 6, 4, 3];
/** How PSA graded 101 slabs our strong grade had read, 155 readings: on average this line, and this far off it. */
const REAL = { start: -0.4903, perGrade: 0.9128, off: 1.6578 };
/** What a cleaner copy is worth to buyers beyond what sales show, learned from 26 pairs that judges chose between blind. */
const PREFERENCE = Number(process.env.LW ?? 1);
/** The share of the normal curve below z (Abramowitz and Stegun 26.2.17). */
function below(z: number): number {
    const t = 1 / (1 + 0.2316419 * Math.abs(z)), tail = Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI) *
        t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return z > 0 ? 1 - tail : tail;
}
/** The chance that a copy our photos grade `grade` is really in each condition, best first. */
export function chances(grade: number, most: Kind | null): number[] {
    const middle = REAL.start + REAL.perGrade * grade, under = LOWEST.map(lowest => below((lowest - middle) / REAL.off));
    const each = KINDS.map((_, index) => (index ? under[index - 1]! : 1) - (under[index] ?? 0));
    const cap = most ? KINDS.indexOf(most) : 0;
    return each.map((chance, index) => index < cap ? 0 : index === cap ? each.slice(0, cap + 1).reduce((sum, value) => sum + value, 0) : chance);
}
/** The delivered price for one near mint copy's worth. The lowest is the best deal. */
export const priceForWorth = (cents: number, grade: number, most: Kind | null, modern = false) =>
    cents / chances(grade, most).reduce((sum, chance, index) => sum + chance * SHARE[modern ? "modern" : "older"][index]!, 0) ** PREFERENCE;

/** What the buyer stands to lose on average: how far the price is above what each condition sells for, by its chance. */
export const downside = (cents: number, nearMint: number, grade: number, most: Kind | null, modern = false) =>
    chances(grade, most).reduce((sum, chance, index) => sum + chance * Math.max(0, cents - nearMint * SHARE[modern ? "modern" : "older"][index]!), 0);
