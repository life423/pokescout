import { conditionOrder, type PickWording } from "../../shared/deals.ts";
import type { ConditionAssessment } from "../../shared/listing-review.ts";
import { observedCrease } from "./listing-condition.ts";

const conditions = { mint: "Mint", "near-mint": "Near mint", "lightly-played": "Lightly played",
    "moderately-played": "Moderately played", "heavily-played": "Heavily played", damaged: "Damaged" };
const areas = {
    edges: ["edge wear", "worn edges"], corners: ["corner wear", "worn corners"],
    front: ["wear on the front", "wear on the front"], back: ["wear on the back", "wear on the back"],
    surface: ["surface wear", "surface wear"], centering: ["uneven borders", "uneven borders"],
} as const;
type Area = keyof typeof areas;
const levels = { "none-visible": 0, trace: 0, minor: 1, moderate: 2, major: 3 };
const capitalize = (text: string) => text[0]!.toUpperCase() + text.slice(1);

// Keep only the strongest cited finding per area. Missing coverage isn't evidence of a clean area.
function wear(assessment: ConditionAssessment) {
    const scores = new Map<Area, number>();
    for (const f of assessment.findings) {
        if (!f.photoIndices.length || f.severity === "unassessable" || observedCrease(f)) continue;
        if (f.area === "surface" && !assessment.coverage.surface) continue;
        if (/\b(?:glare|reflection\w*|may|might|could|possible|possibly|uncertain|unclear|sleeve|holder)\b/i.test(f.detail)) continue;
        scores.set(f.area, Math.max(scores.get(f.area) ?? 0, levels[f.severity]));
    }
    return scores;
}

function compare(copy: ConditionAssessment, winner: ConditionAssessment, scores: Map<Area, number>): string {
    if (copy.condition === "damaged" && winner.condition !== "damaged") return "More damage";
    if (copy.condition !== "damaged" && winner.condition === "damaged") return "Better overall condition";
    const other = wear(winner);
    for (const area of ["corners", "edges", "surface", "back", "front"] as const) {
        const a = scores.get(area), b = other.get(area);
        if (a !== undefined && b !== undefined && a !== b) return (a > b ? "More " : "Less ") + areas[area][0];
    }
    const gap = conditionOrder[copy.condition!] - conditionOrder[winner.condition!];
    return gap > 0 ? "Better overall condition" : gap < 0 ? "More wear overall" : "Same condition rating";
}

/** Compose only from validated fields. Never repeat the model summary or a seller's prose. */
export function pickWording(copy: ConditionAssessment, delivered: string, winner?: ConditionAssessment): PickWording {
    const scores = wear(copy);
    const issues = [...scores].filter(([, severity]) => severity > 0)
        .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
        .map(([area, severity]) => area === "centering" ? "uneven borders" :
            severity === 2 ? areas[area][1] : (severity === 1 ? "light " : "heavy ") + areas[area][0]);
    const damage = copy.findings.find(observedCrease);
    if (damage) {
        const crease = /\bcreas(?:e[ds]?|ing)\b/i.test(damage.detail) && !/\b(?:dent|bend|fold|wrinkl|indent|bent|pressure)/i.test(damage.detail);
        if (crease) issues.unshift("a visible crease");
    }
    const condition = conditions[copy.condition!];
    const main = issues.shift();
    const label = damage ? "Damaged" : condition;
    const full = label + (main ? " with " + main : "") + " for " + delivered + " delivered.";
    const headline = full.length <= 70 ? full : label + (main ? " with " + main : "") + ".";
    const points = issues.map(capitalize);
    if (copy.coverage.front && copy.coverage.back) points.push("Front and back both shown");
    return { headline, points: points.slice(0, 3), ...(winner && { difference: compare(copy, winner, scores) }) };
}
