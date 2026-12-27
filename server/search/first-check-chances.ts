import { copyChances } from "./copy-chances.ts";
import type { Kind } from "./likely-worth.ts";

// What a copy could turn out to be before the strong grader has read it: after the first check named a condition, or before any check.

type Condition = Kind | "mint";
type Wear = "none-visible" | "trace" | "minor" | "moderate";
const KINDS: Kind[] = ["near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"];
const reading = (condition: Condition, wear: Wear) => copyChances({ condition, findings: (["back", "edges", "corners"] as const).map(area => ({ area, severity: wear, detail: "", photoIndices: [1] })) });

/** How the strong grade usually reads a copy in each condition: this much wear on the back, edges and corners. */
const USUAL_WEAR: Record<"older" | "modern", Record<Kind, Wear>> = {
    older: { "near-mint": "minor", "lightly-played": "minor", "moderately-played": "moderate", "heavily-played": "moderate", damaged: "moderate" },
    modern: { "near-mint": "trace", "lightly-played": "minor", "moderately-played": "moderate", "heavily-played": "moderate", damaged: "moderate" } };
/** What a copy really is once the strong grade calls it this. */
export const usualReading = (condition: Kind, modern: boolean) => reading(condition, USUAL_WEAR[modern ? "modern" : "older"][condition]);
/** The most the photos could ever show. */
export const CLEANEST = reading("mint", "none-visible");

/** What the strong grade made of each condition the first check named, in 1,892 copies that got both: how many turned out near mint or better,
 * lightly, moderately and heavily played, and damaged. No older copy was called mint, so that row holds the modern ones. */
const AFTER_FIRST: Record<"older" | "modern", Record<Condition, number[]>> = {
    older: { mint: [24, 2, 0, 0, 0], "near-mint": [23, 7, 9, 0, 0], "lightly-played": [159, 85, 185, 21, 4], "moderately-played": [61, 59, 675, 97, 42], "heavily-played": [1, 1, 71, 28, 39], damaged: [0, 1, 6, 8, 84] },
    modern: { mint: [24, 2, 0, 0, 0], "near-mint": [66, 2, 0, 0, 0], "lightly-played": [97, 13, 3, 3, 0], "moderately-played": [8, 0, 2, 1, 0], "heavily-played": [3, 0, 0, 1, 0], damaged: [1, 0, 0, 0, 0] } };
/** Few modern copies looked worn, so each of their rows also counts as ten older copies. */
const BORROWED = 10;
/** What the first check called 3,787 confirmed copies. A copy it hasn't seen is expected to be like them, whatever its title says. */
const FIRST_LOOKS: Record<"older" | "modern", Record<Condition, number>> = {
    older: { mint: 2, "near-mint": 76, "lightly-played": 895, "moderately-played": 1670, "heavily-played": 425, damaged: 263 },
    modern: { mint: 56, "near-mint": 143, "lightly-played": 219, "moderately-played": 30, "heavily-played": 4, damaged: 4 } };
const sharesOf = (counts: readonly number[]) => { const all = counts.reduce((sum, count) => sum + count, 0); return counts.map(count => count / all); };
/** The chance that the strong grade names each condition, after the first check named this one or before any check. */
export const CHANCES = Object.fromEntries((["older", "modern"] as const).map(age => {
    const after = Object.fromEntries(Object.entries(AFTER_FIRST[age]).map(([first, counts]) => {
        const older = sharesOf(AFTER_FIRST.older[first as Condition]);
        return [first, sharesOf(age === "modern" ? counts.map((count, index) => count + BORROWED * older[index]!) : counts)];
    })) as Record<Condition, number[]>;
    const looks = Object.entries(FIRST_LOOKS[age]) as [Condition, number][];
    return [age, { ...after, unseen: sharesOf(KINDS.map((_, index) => looks.reduce((sum, [first, count]) => sum + count * after[first][index]!, 0))) }];
})) as Record<"older" | "modern", Record<Condition | "unseen", number[]>>;

/** The chance that a copy really is in each condition, best first, when only the first check has named one, or nobody could (`unseen`). */
export const chancesBeforeGrade = (first: Condition | "unseen", modern: boolean): number[] => CHANCES[modern ? "modern" : "older"][first]
    .reduce((sum, chance, index) => usualReading(KINDS[index]!, modern).map((share, place) => sum[place]! + chance * share), KINDS.map(() => 0));
