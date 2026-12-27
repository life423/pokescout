import type { ConditionAssessment } from "../../shared/listing-review.ts";

/** The highest PSA and CGC numbers a copy in each condition can carry into the comparison, then the usual ones: the middle of 2,697 strong
 * grades from December. The condition is decided first, by the photos and the seller's word, and its number never says more than it does. */
const NUMBERS = { mint: [10, 10, 9, 9.5], "near-mint": [8, 8.5, 8, 8.5], "lightly-played": [6, 6.5, 6, 6.5], "moderately-played": [5, 5.5, 4, 4.5],
    "heavily-played": [4, 4.5, 4, 4.5], damaged: [3, 3, 2, 2.5] } as const;
/** An assessment's numbers, held to its condition. One without a number compares as most copies in its condition do.
 * Near mint is the top group for a buyer, so there a higher number stands unless the seller's word `lowered` the copy to it. */
export function numbersOf({ condition, grade, cgcGrade }: ConditionAssessment, lowered = false): { grade: number; cgcGrade: number | null } {
    const [, , usual, cgcUsual] = NUMBERS[condition!], [most, cgcMost] = NUMBERS[condition === "near-mint" && !lowered ? "mint" : condition!];
    if (typeof grade !== "number") return { grade: usual, cgcGrade: cgcUsual };
    const cgc = typeof cgcGrade === "number" && cgcGrade >= 1 && cgcGrade <= 10 && Number.isInteger(cgcGrade * 2) ? cgcGrade : null;
    return { grade: Math.min(grade, most), cgcGrade: cgc === null ? null : Math.min(cgc, cgcMost) };
}
