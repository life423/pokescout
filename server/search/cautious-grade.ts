import type { ConditionAssessment, ListingReview } from "../../shared/listing-review.ts";
import { type CONDITION_LABELS, observedCrease, unresolvedPhotoFold, wearHidden } from "./listing-condition.ts";

// A right card is never dropped because its photos can't be graded, and missing information alone never lowers its grade.
// The copy keeps the best grade its photos support. Only a side nobody saw, or a crease, still limits it.

/** What a copy counts as when neither check gave it a grade. */
const UNGRADED = 4;
const ONE_SIDE = 3, CREASED = 2;

/** The stronger AI turned the photos down for showing something other than one card, so there is nothing to settle. */
export const showsNoSingleCard = (problems: readonly string[] = []) => problems.some(problem => problem === "not-a-card" || problem === "multiple-cards");

const conditionFor = (grade: number): typeof CONDITION_LABELS[number] => grade >= 4 ? "moderately-played" : grade === 3 ? "heavily-played" : "damaged";

/** The grade both checks support: `first` is the full check's assessment, `strong` the stronger AI's when it gave one it wasn't
 * sure of. When only one of them gave a grade, that one stands. */
export function cautiousAssessment(first: ConditionAssessment, strong?: ConditionAssessment | null): ConditionAssessment {
    const seen = strong ? [first, strong] : [first];
    const supported = seen.filter(item => item.grade !== null && item.condition).sort((a, b) => a.grade! - b.grade!)[0];
    const bothSides = (["front", "back"] as const).every(side => seen.some(item => item.coverage[side]) || first.findings.some(item => item.area === side && item.photoIndices.length > 0));
    // A check that saw both sides and their wear, and still gave no grade, was held up by a line that may be a crease.
    const creased = seen.some(item => item.findings.some(observedCrease) || unresolvedPhotoFold(item)) ||
        !strong && first.grade === null && bothSides && first.findings.length > 0 && !wearHidden(first);
    const limit = creased ? CREASED : bothSides ? Infinity : ONE_SIDE;
    const grade = Math.min(limit, supported?.grade ?? (first.findings.some(item => item.severity === "major") ? UNGRADED - 1 : UNGRADED));
    const kept = supported?.grade === grade ? supported : null, condition = kept?.condition ?? conditionFor(grade);
    return { ...(kept ?? first), condition, grade, cgcGrade: kept?.cgcGrade ?? grade, confidence: "medium", coverage: { ...(kept ?? first).coverage, front: true, back: true },
        summary: kept ? `Graded as ${condition.replace("-", " ")} from what its photos show.` : `Counted as ${condition.replace("-", " ")}, the best condition its photos prove.` };
}

/** The full check could not see this copy's corners and edges, so a high grade from the same photos proves nothing. */
export const hiddenInHolder = (review: Pick<ListingReview, "gradeOpen" | "conditionAssessment">) => Boolean(review.gradeOpen && review.conditionAssessment && wearHidden(review.conditionAssessment));
