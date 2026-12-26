import type { RawConditionFilter } from "./card-search.ts";
import type { ConditionAssessment } from "./listing-review.ts";

// The in-person grader needs a front and a back. Additional views are optional.
// A result includes estimated PSA and CGC grades, condition and per-area notes.
// The server owns every rule here; the client only shows what it returns.

export const PHOTO_PROBLEMS = ["blurry", "glare", "too-dark", "too-far", "cropped", "angled", "not-a-card", "multiple-cards", "in-thick-holder", "wrong-side"] as const;
export type PhotoProblem = typeof PHOTO_PROBLEMS[number];

/** What each photo shows: the front (always first), an optional back, then close-ups of corners, edges or the surface. */
export type PhotoRole = "front" | "back" | "close-up";
export const MAX_CLOSE_UPS = 10;

/** What the card was photographed in. A slab, or a hard holder, hides the corners and edges a 9 depends on. */
export const HOLDER_KINDS = ["none", "sleeve", "hard", "slab"] as const;
export type HolderKind = typeof HOLDER_KINDS[number];
/** Where the card sits in its photo, from 0 to 1. */
export interface CardBox { x: number; y: number; width: number; height: number }
export const WHOLE_PHOTO: CardBox = { x: 0, y: 0, width: 1, height: 1 };

export const CONDITION_CODES = ["NM", "LP", "MP", "HP", "DMG"] as const;
export type ConditionCode = typeof CONDITION_CODES[number];
export const CONDITION_NAMES: Record<ConditionCode, string> = { NM: "Near Mint", LP: "Lightly Played", MP: "Moderately Played", HP: "Heavily Played", DMG: "Damaged" };
/** "Mint" is only said of a card that earned a 9 or 10 in the closer look. */
export const conditionName = (result: Pick<PhotoGradeResult, "condition" | "psa" | "mint">) => result.mint && (result.psa ?? 0) >= 9 ? "Mint" : result.condition && CONDITION_NAMES[result.condition];

export const GRADE_AREAS = ["corners", "edges", "surface", "centering"] as const;
export type GradeArea = typeof GRADE_AREAS[number];
export type AreaSeverity = ConditionAssessment["findings"][number]["severity"];

export interface AreaNote { area: GradeArea; severity: AreaSeverity | null; notes: string[] }
export interface PhotoGradeAllowance { unlimited: boolean; gradesLeft: number; gradesPerSearch: number; canOpenPack: boolean; nextFreeAt: string | null }

export interface PhotoGradeResult {
    noteAnswers?: import("./scanner/grade-notes.ts").NoteAnswer[];
    savedToGrades?: boolean;
    /** What each kept photo shows, in order. Only on a grade opened from My grades. */
    photos?: PhotoRole[];
    holder?: HolderKind;
    boxes?: Record<"front" | "back", CardBox>;
    /** What the closer look found, once it has finished. */
    mint?: import("./mint-check.ts").MintOutcome;
    id: string;
    status: "graded" | "retake" | "ungradable";
    /** Present when the photos cannot be graded: what was wrong, and which photo (numbered from 1 in the order sent) to retake. */
    retake: { problems: PhotoProblem[]; advice: string; photo: number; role: PhotoRole } | null;
    card: { name: string | null; number: string | null; set: string | null } | null;
    condition: ConditionCode | null;
    psa: number | null;
    cgc: number | null;
    confidence: "high" | "medium" | "low";
    summary: string;
    areas: AreaNote[];
    /** True when these exact photos were graded before, so nothing was charged. */
    reused: boolean;
    /** The photos and result were saved as training data for Pokescout's own grader. */
    savedForTraining: boolean;
    /** AI cost of this grade in USD, shown to administrators only. */
    costUsd: number | null;
    allowance: PhotoGradeAllowance | null;
}

export interface PhotoGradeCorrection { psa: number | null; cgc: number | null; condition: ConditionCode | null; note: string }

/** The product's five condition classes from the grader's six labels (mint counts as Near Mint). */
export function conditionCode(condition: ConditionAssessment["condition"]): ConditionCode | null {
    switch (condition) {
        case "mint": case "near-mint": return "NM";
        case "lightly-played": return "LP";
        case "moderately-played": return "MP";
        case "heavily-played": return "HP";
        case "damaged": return "DMG";
        default: return null;
    }
}

/** The lowest PSA number called near mint, in Find and on the Grade page alike. */
export const NEAR_MINT_FROM = 7;
/** Find's rule on the Grade page: a 7 or higher is near mint, and anything lower is lightly played at best.
 * The number was checked against graded slabs, so where the two disagree the word follows it. */
export function conditionForGrade(condition: ConditionCode | null, psa: number | null): ConditionCode | null {
    if (psa === null) return condition;
    if (psa >= NEAR_MINT_FROM) return condition === "LP" || condition === "MP" ? "NM" : condition;
    return condition === "NM" ? "LP" : condition;
}

/** Sold data groups raw Mint and Near Mint together. Broader filters have no single price band. */
export function valueConditionForFilter(filter?: RawConditionFilter): ConditionCode | null {
    if (!filter || filter === "any" || filter === "exclude-damaged") return null;
    return filter === "mint-or-near-mint" ? "NM" : conditionCode(filter.replace(/-or-better$/, "") as ConditionAssessment["condition"]);
}

const SEVERITY_ORDER: AreaSeverity[] = ["unassessable", "none-visible", "trace", "minor", "moderate", "major"];
/** The one area with the worst wear. Null when that wear is only a tiny flaw, or two areas share it, so no single area holds the grade back. */
export function limitingArea(areas: readonly AreaNote[]): GradeArea | null {
    const rank = (area: AreaNote) => area.severity ? SEVERITY_ORDER.indexOf(area.severity) : -1;
    const worst = Math.max(...areas.map(rank)), lowest = areas.filter(area => rank(area) === worst);
    return worst >= SEVERITY_ORDER.indexOf("minor") && lowest.length === 1 ? lowest[0]!.area : null;
}
/** Findings grouped into the four areas people check. Front and back findings describe the surface of that side. */
export function areaNotes(findings: ConditionAssessment["findings"]): AreaNote[] {
    return GRADE_AREAS.map(area => {
        const items = findings.filter(item => (item.area === "front" || item.area === "back" ? "surface" : item.area) === area);
        const assessed = items.filter(item => item.severity !== "unassessable");
        const severity = items.length === 0 ? null : (assessed.length ? assessed : items)
            .map(item => item.severity).reduce((worst, next) => SEVERITY_ORDER.indexOf(next) > SEVERITY_ORDER.indexOf(worst) ? next : worst);
        const notes = items.map(item => (item.area === "front" || item.area === "back") && !/^(front|back)\b/i.test(item.detail)
            ? `${item.area === "front" ? "Front" : "Back"}: ${item.detail}` : item.detail);
        const partlyHidden = severity === "none-visible" && assessed.length !== items.length;
        return { area, severity: partlyHidden ? "unassessable" as const : severity, notes: [...new Set(notes)] };
    });
}

const WEAR_WORDS = { major: "Heavy wear", moderate: "Moderate wear", minor: "Minor wear", trace: "Only tiny flaws", "none-visible": "No wear seen", unassessable: "Part of the view is hidden" } as const;
/** One line about a graded card, built from the same area ratings shown under it. The grader's own summary is written
 * before the grade limits apply, so it could call a card lightly played beside a lower grade. */
export function wearSummary(areas: AreaNote[], creased: boolean): string {
    const list = (names: string[]) => names.length < 2 ? names.join() : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
    const wear = areas.filter(item => item.area !== "centering"), centering = areas.find(item => item.area === "centering")?.severity;
    const lines = (Object.keys(WEAR_WORDS) as AreaSeverity[]).flatMap(severity => {
        const names = wear.filter(item => item.severity === severity).map(item => item.area);
        return names.length ? [`${WEAR_WORDS[severity]} on the ${list(names)}.`] : [];
    });
    if (centering === "minor" || centering === "moderate" || centering === "major") lines.push(`The borders are ${centering === "minor" ? "slightly" : centering === "moderate" ? "clearly" : "very"} uneven.`);
    return [...(creased ? ["The card has a crease."] : []), ...lines].join(" ");
}

/** A user's own correction, checked: PSA whole grades, CGC half steps, a short note. */
export function parseCorrection(input: unknown): PhotoGradeCorrection | null {
    if (!input || typeof input !== "object" || Array.isArray(input)) return null;
    const value = input as Record<string, unknown>;
    const psa = value.psa ?? null, cgc = value.cgc ?? null, condition = value.condition ?? null, note = value.note ?? "";
    if (psa !== null && (!Number.isInteger(psa) || (psa as number) < 1 || (psa as number) > 10)) return null;
    if (cgc !== null && (typeof cgc !== "number" || !Number.isInteger(cgc * 2) || cgc < 1 || cgc > 10)) return null;
    if (condition !== null && !CONDITION_CODES.includes(condition as ConditionCode)) return null;
    if (typeof note !== "string" || note.length > 500) return null;
    if (psa === null && cgc === null && condition === null && !note.trim()) return null;
    return { psa: psa as number | null, cgc: cgc as number | null, condition: condition as ConditionCode | null, note: note.trim() };
}
