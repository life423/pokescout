import type { ConditionAssessment } from "../../shared/listing-review.ts";

export const CONDITION_LABELS = ["mint", "near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"] as const;
const AREAS = ["front", "back", "corners", "edges", "surface", "centering"] as const;
const SEVERITIES = ["none-visible", "minor", "moderate", "major", "unassessable"] as const;
export const CONDITION_SCHEMA = {
    type: "object", additionalProperties: false, required: ["condition", "grade", "summary", "confidence", "coverage", "findings"],
    properties: {
        condition: { type: ["string", "null"], enum: [...CONDITION_LABELS, null] }, grade: { type: ["integer", "null"], minimum: 1, maximum: 10 },
        summary: { type: "string" }, confidence: { type: "string", enum: ["high", "medium", "low"] },
        coverage: { type: "object", additionalProperties: false, required: ["front", "back", "surface"],
            properties: { front: { type: "boolean" }, back: { type: "boolean" }, surface: { type: "boolean" } } },
        findings: { type: "array", items: { type: "object", additionalProperties: false, required: ["area", "detail", "photoIndices", "severity"],
            properties: { area: { type: "string", enum: AREAS }, detail: { type: "string" }, photoIndices: { type: "array", items: { type: "integer" } },
                severity: { type: "string", enum: SEVERITIES } } } },
    },
};

export const unknownCondition = (summary = "Not enough photo detail to estimate condition and grade."): ConditionAssessment => ({
    condition: null, grade: null, summary, confidence: "low", coverage: { front: false, back: false, surface: false }, findings: [],
});
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max: number) => typeof value === "string" && Boolean(value.trim()) && value.length <= max && !/[\u0000-\u001f]/.test(value);

/** Preserve observed defects, but never turn missing views or seller adjectives into a numerical grade. */
export function validConditionShape(input: unknown, photoCount: number): input is ConditionAssessment {
    if (!record(input) || Object.keys(input).length !== 6 || Object.keys(input).some(key => !["condition", "grade", "summary", "confidence", "coverage", "findings"].includes(key)) ||
        input.condition !== null && !CONDITION_LABELS.includes(input.condition as any) || input.grade !== null && (!Number.isInteger(input.grade) || Number(input.grade) < 1 || Number(input.grade) > 10) ||
        !text(input.summary, 320) || !["high", "medium", "low"].includes(input.confidence as string) || !record(input.coverage) ||
        Object.keys(input.coverage).length !== 3 || !["front", "back", "surface"].every(key => typeof (input.coverage as Record<string, unknown>)[key] === "boolean") ||
        !Array.isArray(input.findings) || input.findings.length > 18) return false;
    for (const item of input.findings) {
        if (!record(item) || Object.keys(item).length !== 4 || !AREAS.includes(item.area as any) || !SEVERITIES.includes(item.severity as any) ||
            !text(item.detail, 220) || !Array.isArray(item.photoIndices) || item.photoIndices.length < 1 || item.photoIndices.length > photoCount ||
            new Set(item.photoIndices).size !== item.photoIndices.length || item.photoIndices.some(index => !Number.isInteger(index) || index < 1 || index > photoCount)) return false;
    }
    return true;
}

export function validateConditionAssessment(input: unknown, photoCount: number, issues: readonly string[] = []): ConditionAssessment {
    if (!validConditionShape(input, photoCount)) return unknownCondition();
    const findings = input.findings;
    const requested = input.coverage;
    const coverage = { front: false, back: false, surface: false };
    for (const area of ["front", "back", "surface"] as const)
        coverage[area] = requested[area] && findings.some(item => item.area === area && item.severity !== "unassessable");
    const reading = { condition: input.condition, grade: input.grade, summary: input.summary, confidence: input.confidence, coverage, findings } as ConditionAssessment;
    if (issues.includes("stock-photo") || issues.includes("multiple-cards")) return { ...reading, condition: null, grade: null, confidence: "low",
        summary: issues.includes("stock-photo") ? "The photos do not establish the condition of the actual copy." : "The photos do not establish one consistent copy." };
    if (!coverage.front || !coverage.back || input.condition === null) return { ...reading, condition: coverage.front ? reading.condition : null, grade: null, confidence: "low",
        summary: "Not enough photo detail: a useful front and back view are needed for a grade estimate." };
    if (!coverage.surface || reading.condition === "mint" && findings.some(item => ["moderate", "major"].includes(item.severity)))
        return { ...reading, condition: reading.condition === "mint" ? null : reading.condition, grade: null, confidence: "low",
            summary: "The visible surface evidence does not support this condition and grade assessment." };
    if (Number(reading.grade) >= 7 && findings.some(item => item.severity === "major") ||
        Number(reading.grade) >= 9 && findings.some(item => item.severity === "moderate") ||
        reading.grade === 10 && findings.some(item => item.severity === "minor"))
        return { ...reading, grade: null, confidence: "low", summary: "The grade estimate disagrees with the visible defects, so it is not shown." };
    if (Number(reading.grade) >= 9 && ["corners", "edges", "centering"].some(area =>
        !findings.some(item => item.area === area && item.severity !== "unassessable")))
        return { ...reading, grade: null, confidence: "low", summary: "A mint-range estimate needs clear corners, edges and centering evidence." };
    const gradeRanges = { mint: [9, 10], "near-mint": [7, 9], "lightly-played": [5, 8], "moderately-played": [3, 6], "heavily-played": [1, 4], damaged: [1, 3] };
    const range = reading.condition && gradeRanges[reading.condition];
    if (reading.grade !== null && range && (reading.grade < range[0]! || reading.grade > range[1]!))
        return { ...reading, grade: null, confidence: "low", summary: "The numerical estimate and visible condition disagree, so the grade needs another review." };
    return reading;
}
