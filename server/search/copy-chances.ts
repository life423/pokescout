import type { ConditionAssessment } from "../../shared/listing-review.ts";

// The chances that one loose copy is really near mint, lightly, moderately or heavily played, or damaged, from everything the strong
// grader wrote down: its grade, how its CGC number leans, and the wear on the back and on the front's edges and corners. Learned from
// 422 slabs with a known grade (1,079 readings) and 98 loose copies. On 62 fresh pairs of loose copies with equal grades, judged
// blind, it agreed on 29 of the 44 that leaned one way. How likely each condition is at each grade was then measured on those 124
// copies too, read by two blind readers. Only for the strong grader: the first check's grades were never measured.

type Findings = ConditionAssessment["findings"];

/** How likely a copy is to be in a condition or a better one, at the grades it was learned at: near mint, then down to heavily played.
 * A grade between two of them lies on the straight line between them. */
const GRADES = [2, 4, 5, 6, 7, 8, 9];
const OR_BETTER = [
    [-0.8759, -0.8759, -0.3544, 0.6947, 1.3574, 2.2283, 2.8457],
    [0.865, 1.712, 1.7504, 2.2743, 2.2743, 2.5534, 3.2221],
    [2.3597, 3.432, 3.5329, 3.5329, 3.5329, 3.862, 4.533],
    [3.9606, 4.7201, 4.7201, 4.7201, 4.7201, 4.7647, 5.1218],
];
const COUNTS = { cgcAbovePsa: 0.2992, backWear: 0.3052, frontWear: 0.1559 };
/** No loose copy we learned from had a grade this low and less wear on its back, so less is never taken as seen. */
const LOW_GRADE = 4, LEAST_BACK_WEAR = 3;
const WEAR: Record<Findings[number]["severity"], number> = { unassessable: 0, "none-visible": 0, trace: 1, minor: 2, moderate: 3, major: 4 };

/** A mark that names neither side, or both, counts on both. */
function onSide(detail: string, side: "front" | "back"): boolean {
    const back = /back/i.test(detail), front = /\bfront\b|holo|artwork|\bart\b/i.test(detail);
    return back === front || (side === "back" ? back : front);
}
const worst = (findings: Findings, area: Findings[number]["area"], side?: "front" | "back") =>
    findings.reduce((most, finding) => finding.area === area && (!side || onSide(finding.detail, side)) ? Math.max(most, WEAR[finding.severity]) : most, 0);
function atGrade(line: number[], grade: number): number {
    const next = GRADES.findIndex(known => known >= grade);
    if (next < 1) return line.at(next)!;
    const share = (grade - GRADES[next - 1]!) / (GRADES[next]! - GRADES[next - 1]!);
    return line[next - 1]! * (1 - share) + line[next]! * share;
}

/** Best condition first. The seller's word isn't counted yet. */
export function copyChances({ grade, cgcGrade, findings }: Pick<ConditionAssessment, "cgcGrade" | "findings"> & { grade: number }): number[] {
    const back = worst(findings, "edges", "back") + worst(findings, "corners", "back") + worst(findings, "back");
    const front = worst(findings, "edges", "front") + worst(findings, "corners", "front");
    const marks = COUNTS.cgcAbovePsa * ((cgcGrade ?? grade) - grade) - COUNTS.backWear * (grade <= LOW_GRADE ? Math.max(back, LEAST_BACK_WEAR) : back) - COUNTS.frontWear * front;
    const orBetter = [...OR_BETTER.map(line => 1 / (1 + Math.exp(-(atGrade(line, grade) + marks)))), 1];
    return orBetter.map((share, index) => share - (orBetter[index - 1] ?? 0));
}
