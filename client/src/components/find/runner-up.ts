// How another copy compares with the best pick, in words for someone who has never seen this page.
import { conditionAreas, type AreaNote } from "../../../../shared/copy-evidence.ts";
import type { ConditionAssessment } from "../../../../shared/listing-review.ts";

const ORDER = ["mint", "near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"];
const WEAR = ["none-visible", "trace", "minor", "moderate", "major"];
const AREA_WORDS: Record<AreaNote["area"], [less: string, more: string]> = {
    corners: ["Less corner wear", "More corner wear"], edges: ["Less edge wear", "More edge wear"],
    surface: ["Fewer surface marks", "More surface marks"], centering: ["Better centered", "Less centered"],
};
const dollars = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);

/** Below zero when `a` is shown in the better condition, above when `b` is. Zero when both cards carry the same words. */
export const conditionGap = (a: string | null | undefined, b: string | null | undefined) => a && b ? ORDER.indexOf(a) - ORDER.indexOf(b) : 0;

/** Better or worse is only said when the two conditions on screen say so. Two copies under the same words name what sets them apart. */
function wearDifference(copy: ConditionAssessment, best: ConditionAssessment): string {
    const gap = conditionGap(copy.condition, best.condition);
    if (gap) return gap < 0 ? "Better condition than the best pick" : "More wear than the best pick";
    const others = conditionAreas(best), apart = conditionAreas(copy).flatMap(({ area, severity }) => {
        const other = others.find(note => note.area === area), here = WEAR.indexOf(severity), there = other ? WEAR.indexOf(other.severity) : -1;
        return here >= 0 && there >= 0 && here !== there ? { area, more: here > there } : [];
    });
    // Less wear in one place and more in another is no difference worth naming.
    return apart.length && apart.every(({ more }) => more === apart[0]!.more) ? `${AREA_WORDS[apart[0]!.area][Number(apart[0]!.more)]} than the best pick` : "Same condition as the best pick";
}

/** One sentence: what is different about this copy, and what that costs or saves. */
export function besideBestPick(copy: { total: number | null; assessment?: ConditionAssessment }, best: { total: number | null; assessment?: ConditionAssessment }): string | null {
    const wear = copy.assessment?.condition && best.assessment?.condition ? wearDifference(copy.assessment, best.assessment) : null;
    const gap = copy.total === null || best.total === null ? null : Math.round((copy.total - best.total) * 100) / 100;
    if (gap === null) return wear;
    const amount = `${dollars(Math.abs(gap))} ${gap > 0 ? "more" : "less"}`;
    if (!wear) return gap ? `${amount} than the best pick` : "Same price as the best pick";
    return `${wear}, ${gap ? wear.startsWith("More") && gap > 0 ? `and ${amount}` : `for ${amount}` : "for the same price"}`;
}
