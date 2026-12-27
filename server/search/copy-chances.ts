import type { ConditionAssessment } from "../../shared/listing-review.ts";

// The chances that one loose copy is really near mint, lightly, moderately or heavily played, or damaged, from everything the strong
// grader wrote down: its grade, how its CGC number leans, and the wear on the back and on the front's edges and corners. Learned from
// 422 slabs with a known grade (1,079 readings) and 98 loose copies. On 62 fresh pairs of loose copies with equal grades, judged
// blind, it agreed on 29 of the 44 that leaned one way. Only for the strong grader: the first check's grades were never measured.

type Findings = ConditionAssessment["findings"];

/** Where each condition but the last ends, best first. */
const ENDS = [-4.1076, -3.26, -1.3353, 0.2646];
const COUNTS = { upTo4: 0.8469, from4To7: 0.1316, from7To9: 0.9975, cgcAbovePsa: 0.2992, backWear: 0.3052, frontWear: 0.1559, loose: 1.2195 };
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
const within = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high) - low;

/** Best condition first. The seller's word isn't counted yet. */
export function copyChances({ grade, cgcGrade, findings }: Pick<ConditionAssessment, "cgcGrade" | "findings"> & { grade: number }): number[] {
    const back = worst(findings, "edges", "back") + worst(findings, "corners", "back") + worst(findings, "back");
    const front = worst(findings, "edges", "front") + worst(findings, "corners", "front");
    const lean = COUNTS.upTo4 * Math.min(grade, 4) + COUNTS.from4To7 * within(grade, 4, 7) + COUNTS.from7To9 * within(grade, 7, 9) + COUNTS.cgcAbovePsa * ((cgcGrade ?? grade) - grade)
        - COUNTS.backWear * (grade <= LOW_GRADE ? Math.max(back, LEAST_BACK_WEAR) : back) - COUNTS.frontWear * front + COUNTS.loose;
    const orBetter = [...ENDS.map(end => 1 / (1 + Math.exp(-(end + lean)))), 1];
    return orBetter.map((share, index) => share - (orBetter[index - 1] ?? 0));
}
