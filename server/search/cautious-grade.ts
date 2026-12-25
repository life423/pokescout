import type { ConditionAssessment, ListingReview } from "../../shared/listing-review.ts";
import { type CONDITION_LABELS, observedCrease, unresolvedPhotoFold, wearHidden } from "./listing-condition.ts";

// A right card is never dropped because its photos can't be graded. When the stronger AI refuses them, or a holder hides the
// corners and edges, the copy counts as the best condition its photos can prove, so it competes only at a worn copy's price.

/** Played: nothing better can be proven without a clear look at the corners and edges. */
const PROVABLE = 4, ONE_SIDE = 3, CREASED = 2;

/** The stronger AI turned the photos down for showing something other than one card, so there is nothing to settle. */
export const showsNoSingleCard = (problems: readonly string[] = []) => problems.some(problem => problem === "not-a-card" || problem === "multiple-cards");

/** The lowest reading of what was seen: `first` is the full check's assessment, `strong` the stronger AI's when it gave one.
 * The full check runs about a grade high. In 910 copies graded both ways, one less, and never above 4, was too high for 13%. */
export function cautiousAssessment(first: ConditionAssessment, strong?: ConditionAssessment | null): ConditionAssessment {
    const seen = strong ? [first, strong] : [first];
    const visible = first.grade !== null ? first.grade - 1 : first.findings.some(item => item.severity === "major") ? PROVABLE - 1 : PROVABLE;
    const bothSides = (["front", "back"] as const).every(side => seen.some(item => item.coverage[side]) || first.findings.some(item => item.area === side && item.photoIndices.length > 0));
    // A check that saw both sides and their wear, and still gave no grade, was held up by a line that may be a crease.
    const creased = seen.some(item => item.findings.some(observedCrease) || unresolvedPhotoFold(item)) ||
        !strong && first.grade === null && bothSides && first.findings.length > 0 && !wearHidden(first);
    const grade = Math.max(1, Math.min(PROVABLE, visible, strong?.grade ?? PROVABLE, bothSides ? PROVABLE : ONE_SIDE, creased ? CREASED : PROVABLE));
    const condition: typeof CONDITION_LABELS[number] = grade >= 4 ? "moderately-played" : grade === 3 ? "heavily-played" : "damaged";
    return { ...first, condition, grade, cgcGrade: grade, confidence: "medium", coverage: { ...first.coverage, front: true, back: true },
        summary: `Counted as ${condition.replace("-", " ")}, the best condition its photos prove.` };
}

/** The full check could not see this copy's corners and edges, so a high grade from the same photos proves nothing. */
export const hiddenInHolder = (review: Pick<ListingReview, "gradeOpen" | "conditionAssessment">) => Boolean(review.gradeOpen && review.conditionAssessment && wearHidden(review.conditionAssessment));
