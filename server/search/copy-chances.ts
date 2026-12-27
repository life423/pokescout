import type { ConditionAssessment } from "../../shared/listing-review.ts";

// The chances that one loose copy is really near mint, lightly, moderately or heavily played, or damaged, from the condition the strong
// grader named itself, before any rule of ours, and the wear it saw on the back and on the front's edges and corners. No PSA or CGC number
// has a part in it. Learned from 422 slabs with a known grade and 220 loose copies, 122 of them read by two blind readers. Tested on the
// half it hadn't learned from: right on 29 of 43 blind pairs, and closer to the readers than the version that used the grades.
// Only for the strong grader: the first check's own words are in first-check-chances.ts.

type Findings = ConditionAssessment["findings"];
type Word = NonNullable<ConditionAssessment["condition"]>;

/** How likely a copy the grader calls this is to be in a condition or a better one: near mint, then down to heavily played. */
const OR_BETTER: Record<Word, readonly number[]> = {
    damaged: [-1.9552, -0.9857, 1.9582, 3.7361],
    "heavily-played": [-1.566, 0.2456, 2.5346, 4.329],
    "moderately-played": [-0.7551, 1.9382, 3.7228, 4.9113],
    "lightly-played": [1.7135, 3.052, 3.8778, 4.9113],
    "near-mint": [2.1884, 3.1946, 4.0957, 4.9864],
    mint: [2.8789, 3.3528, 4.647, 5.2927],
};
const COUNTS = { backWear: 0.2911, frontWear: 0.1463 };
const WEAR: Record<Findings[number]["severity"], number> = { unassessable: 0, "none-visible": 0, trace: 1, minor: 2, moderate: 3, major: 4 };

/** A mark that names neither side, or both, counts on both. */
function onSide(detail: string, side: "front" | "back"): boolean {
    const back = /back/i.test(detail), front = /\bfront\b|holo|artwork|\bart\b/i.test(detail);
    return back === front || (side === "back" ? back : front);
}
const worst = (findings: Findings, area: Findings[number]["area"], side?: "front" | "back") =>
    findings.reduce((most, finding) => finding.area === area && (!side || onSide(finding.detail, side)) ? Math.max(most, WEAR[finding.severity]) : most, 0);

/** Best condition first. The seller's word isn't counted yet. */
export function copyChances({ condition, findings }: { condition: Word; findings: Findings }): number[] {
    // Only four of the copies we learned from were called heavily played, too few to say what else one could be.
    if (condition === "heavily-played") return [0, 0, 0, 1, 0];
    const back = worst(findings, "edges", "back") + worst(findings, "corners", "back") + worst(findings, "back");
    const front = worst(findings, "edges", "front") + worst(findings, "corners", "front");
    const marks = COUNTS.backWear * back + COUNTS.frontWear * front;
    const orBetter = [...OR_BETTER[condition].map(line => 1 / (1 + Math.exp(marks - line))), 1];
    return orBetter.map((share, index) => share - (orBetter[index - 1] ?? 0));
}
