import type { ConditionAssessment, ListingReview } from "../../shared/listing-review.ts";
import { worseThan } from "../../shared/condition-decision.ts";
import { observedCrease, unresolvedPhotoFold, wearHidden } from "./listing-condition.ts";

// A right card is never dropped because its photos can't be graded, and never called more worn than what was seen. When the stronger
// AI refuses the photos, or a holder hides the corners and edges, the copy keeps the condition its photos show. How little of it was
// seen counts in the order instead: the number kept beside it says what copies shown this way usually turn out to be.

/** The order's number when the corners and edges, or one whole side, weren't seen, and for a crease. It never decides the condition. */
const UNSEEN = 4, ONE_SIDE = 3, CREASED = 2;
/** The condition of a copy no check could name, from the worst wear one saw. */
const WORN = { major: "heavily-played", moderate: "moderately-played", minor: "lightly-played", trace: "near-mint", "none-visible": "near-mint" } as const;
/** What most copies turn out to be. It stands only when no check saw any part of the card. */
const USUAL = "moderately-played";
/** For each first grade, 1 to 10, one that at least four in five strong grades reached, in 1,905 copies graded both ways since December 22. */
const REACHED = [1, 1, 2, 3, 4, 4, 6, 6, 8, 8];

/** The stronger AI turned the photos down for showing something other than one card, so there is nothing to settle. */
export const showsNoSingleCard = (problems: readonly string[] = []) => problems.some(problem => problem === "not-a-card" || problem === "multiple-cards");

/** The lower reading of what was seen: `first` is the full check's assessment, `strong` the stronger AI's when it gave one.
 * Only wear somebody saw lowers the condition. A side, corner or edge nobody saw leaves it as it is. */
export function cautiousAssessment(first: ConditionAssessment, strong?: ConditionAssessment | null, problems: readonly string[] = []): ConditionAssessment {
    const seen = strong ? [first, strong] : [first];
    const visible = first.grade !== null ? REACHED[Math.max(1, Math.round(first.grade)) - 1]! : first.findings.some(item => item.severity === "major") ? UNSEEN - 1 : UNSEEN;
    const saw = (side: "front" | "back") => seen.some(item => item.coverage[side]) || first.findings.some(item => item.area === side && item.photoIndices.length > 0);
    const bothSides = saw("front") && saw("back");
    // The best grades need corners and edges that both checks could see, in photos the stronger AI didn't call cut off or behind plastic.
    const cornersSeen = first.condition !== null && !problems.some(problem => problem === "cropped" || problem === "in-thick-holder") &&
        seen.every(item => !wearHidden(item) && (["corners", "edges"] as const).every(area => item.findings.some(finding => finding.area === area)));
    const most = cornersSeen ? 10 : UNSEEN;
    // A check that saw both sides and their wear, and still gave no grade, was held up by a line that may be a crease.
    const creased = seen.some(item => item.findings.some(observedCrease) || unresolvedPhotoFold(item)) ||
        !strong && first.condition === null && bothSides && first.findings.length > 0 && !wearHidden(first);
    const grade = Math.max(1, Math.min(most, visible, strong?.grade ?? most, bothSides ? most : ONE_SIDE, creased ? CREASED : most));
    const named = seen.flatMap(item => item.condition ?? []), marks = seen.flatMap(item => item.findings).filter(item => item.photoIndices.length > 0);
    const worst = (["major", "moderate", "minor", "trace", "none-visible"] as const).find(severity => marks.some(item => item.severity === severity));
    const condition = creased ? "damaged" : named.length ? named.reduce((low, item) => worseThan(item, low) ? item : low) : worst ? WORN[worst] : USUAL;
    return { ...first, condition, grade, cgcGrade: grade, coverage: { ...first.coverage, front: saw("front"), back: saw("back") },
        summary: `Counted as ${condition.replace("-", " ")}, from what its photos show.` };
}

/** The full check could not see this copy's corners and edges, so a high grade from the same photos says little about them. */
export const hiddenInHolder = (review: Pick<ListingReview, "gradeOpen" | "conditionAssessment">) => Boolean(review.gradeOpen && review.conditionAssessment && wearHidden(review.conditionAssessment));
