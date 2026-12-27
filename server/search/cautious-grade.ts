import type { ConditionAssessment, ListingReview } from "../../shared/listing-review.ts";
import { type CONDITION_LABELS, observedCrease, unresolvedPhotoFold, wearHidden } from "./listing-condition.ts";

// A right card is never dropped because its photos can't be graded. When the stronger AI refuses them, or a holder hides the
// corners and edges, the copy counts as the best condition its photos can prove, so it competes only at a worn copy's price.

/** Played: nothing better can be proven without a clear look at the corners and edges. */
const PROVABLE = 4, ONE_SIDE = 3, CREASED = 2;
/** For each first grade, 1 to 10, one that at least four in five strong grades reached, in 1,905 copies graded both ways since December 22. */
const REACHED = [1, 1, 2, 3, 4, 4, 6, 6, 8, 8];

/** The stronger AI turned the photos down for showing something other than one card, so there is nothing to settle. */
export const showsNoSingleCard = (problems: readonly string[] = []) => problems.some(problem => problem === "not-a-card" || problem === "multiple-cards");

/** The lowest reading of what was seen: `first` is the full check's assessment, `strong` the stronger AI's when it gave one.
 * Only what was seen counts: a copy whose corners and edges the first check saw keeps what that check usually turns out to be worth. */
export function cautiousAssessment(first: ConditionAssessment, strong?: ConditionAssessment | null, problems: readonly string[] = []): ConditionAssessment {
    const seen = strong ? [first, strong] : [first];
    const visible = first.grade !== null ? REACHED[Math.max(1, Math.round(first.grade)) - 1]! : first.findings.some(item => item.severity === "major") ? PROVABLE - 1 : PROVABLE;
    const saw = (side: "front" | "back") => seen.some(item => item.coverage[side]) || first.findings.some(item => item.area === side && item.photoIndices.length > 0);
    const bothSides = saw("front") && saw("back");
    // The best grades need corners and edges that both checks could see, in photos the stronger AI didn't call cut off or behind plastic.
    const cornersSeen = first.grade !== null && !problems.some(problem => problem === "cropped" || problem === "in-thick-holder") &&
        seen.every(item => !wearHidden(item) && (["corners", "edges"] as const).every(area => item.findings.some(finding => finding.area === area)));
    const most = cornersSeen ? 10 : PROVABLE;
    // A check that saw both sides and their wear, and still gave no grade, was held up by a line that may be a crease.
    const creased = seen.some(item => item.findings.some(observedCrease) || unresolvedPhotoFold(item)) ||
        !strong && first.grade === null && bothSides && first.findings.length > 0 && !wearHidden(first);
    const grade = Math.max(1, Math.min(most, visible, strong?.grade ?? most, bothSides ? most : ONE_SIDE, creased ? CREASED : most));
    const condition: typeof CONDITION_LABELS[number] = grade >= 7 ? "near-mint" : grade >= 6 ? "lightly-played" : grade >= 4 ? "moderately-played" : grade === 3 ? "heavily-played" : "damaged";
    return { ...first, condition, grade, cgcGrade: grade, coverage: { ...first.coverage, front: saw("front"), back: saw("back") },
        summary: `Counted as ${condition.replace("-", " ")}, the best condition its photos prove.` };
}

/** The full check could not see this copy's corners and edges, so a high grade from the same photos proves nothing. */
export const hiddenInHolder = (review: Pick<ListingReview, "gradeOpen" | "conditionAssessment">) => Boolean(review.gradeOpen && review.conditionAssessment && wearHidden(review.conditionAssessment));
