import type { ShotKind } from "../../shared/scanner/capture-plan.ts";
import type { ConditionCode, PhotoRole } from "../../shared/photo-grade.ts";
import type { ConditionAssessment } from "../../shared/listing-review.ts";

export interface Case { id: string; set?: string; split?: string; psa?: number; min?: number; max?: number; photos: { file: string; role: PhotoRole;
    /** The view the Grade page asked for, such as "back-corner-top-left". Give it for every close-up or for none. */
    kind?: ShotKind }[] }
export interface Outcome {
    id: string; status: string;
    /** The AI's own grade, before our limits, then the grade shown. */
    raw: number | null; psa: number | null; cgc: number | null; condition: ConditionCode | null;
    findings: ConditionAssessment["findings"]; summary: string; output: unknown; costUsd: number; ms: number;
}

/** Worn cards kept only to see whether a change starts grading them higher have no known grade, so they never count as right. */
const isKnown = (item: Case) => item.psa !== undefined || item.min !== undefined || item.max !== undefined;
/** How far a grade is from the known one: 0 inside a range, signed so above zero means too generous. */
export function miss(item: Case, grade: number): number {
    const low = item.psa ?? item.min ?? 1, high = item.psa ?? item.max ?? 10;
    return grade < low ? grade - low : grade > high ? grade - high : 0;
}
const mean = (values: number[]) => values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 100) / 100 : null;
function score(misses: number[]) {
    return { graded: misses.length, averageMiss: mean(misses.map(Math.abs)), lean: mean(misses),
        exact: misses.filter(value => value === 0).length, withinOne: misses.filter(value => Math.abs(value) <= 1).length,
        tooHighBy2: misses.filter(value => value >= 2).length, tooLowBy2: misses.filter(value => value <= -2).length };
}

export function summarize(cases: Case[], outcomes: Outcome[]) {
    const byId = new Map(cases.map(item => [item.id, item]));
    const rows = outcomes.flatMap(row => byId.has(row.id) ? [{ row, item: byId.get(row.id)! }] : []);
    const misses = (key: "raw" | "psa", list = rows) => list.flatMap(({ row, item }) => isKnown(item) && row.status === "graded" && row[key] !== null ? [miss(item, row[key]!)] : []);
    const bands = [...new Set(cases.filter(isKnown).map(item => item.psa ?? item.min ?? 0))].sort((a, b) => a - b);
    return { cards: rows.length, notGraded: rows.filter(({ row }) => row.status !== "graded").length,
        ai: score(misses("raw")), shown: score(misses("psa")),
        byGrade: Object.fromEntries(bands.map(band => [band, score(misses("psa", rows.filter(({ item }) => isKnown(item) && (item.psa ?? item.min ?? 0) === band)))])),
        averageWithoutKnownGrade: mean(rows.flatMap(({ row, item }) => !isKnown(item) && row.psa !== null ? [row.psa] : [])),
        costUsd: Math.round(rows.reduce((sum, { row }) => sum + row.costUsd, 0) * 10000) / 10000,
        medianSeconds: rows.length ? Math.round(rows.map(({ row }) => row.ms).sort((a, b) => a - b)[Math.floor(rows.length / 2)]! / 100) / 10 : null };
}
