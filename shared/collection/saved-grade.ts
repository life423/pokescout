// My grades: every finished photo grade is saved for its owner. This is the shape the client
// lists, and the pure search, sort and rename rules the server and client share. Storage and the
// API behind it are Codex's (server/db); see docs/claude/my-grades.md.

import { CONDITION_NAMES, type ConditionCode } from "../photo-grade.ts";
import { PHOTO_GRADES_SHOWN } from "../photo-grades.ts";
import { fitsSaved, readSaved, stateName, type SavedCard } from "../saved-words.ts";
import type { NoteAnswer } from "../scanner/grade-notes.ts";

export interface SavedGrade {
    id: string;
    gradedAt: string;
    /** The owner's own name for it, from Rename. Null shows the card's name. */
    title: string | null;
    card: { name: string | null; number: string | null; set: string | null } | null;
    psa: number | null;
    cgc: number | null;
    condition: ConditionCode | null;
    /** As shown, e.g. "Near Mint", or "Mint" once a closer look earned it. */
    conditionName?: string | null;
    /** A small front photo, served by the app (never a data URL in the list). */
    thumbnailUrl: string | null;
    notes: string | null;
    answers: NoteAnswer[];
    /** Set on one its owner archived. */
    archived?: true;
}

export const GRADE_SORTS = ["newest", "highest", "name"] as const;
export type GradeSort = typeof GRADE_SORTS[number];
export const SORT_LABELS: Record<GradeSort, string> = { newest: "Newest first", highest: PHOTO_GRADES_SHOWN ? "Highest grade" : "Best condition", name: "Card name" };
export const MAX_TITLE_LENGTH = 80;

export function displayName(grade: SavedGrade): string {
    return grade.title ?? grade.card?.name ?? "Unknown card";
}
export function cardLine(grade: SavedGrade): string {
    return [grade.card?.set, grade.card?.number].filter(Boolean).join(" · ");
}

/** A grade's condition as the page names it. */
export const gradeCondition = ({ condition, conditionName }: Pick<SavedGrade, "condition" | "conditionName">) => conditionName ?? (condition ? CONDITION_NAMES[condition] : null);
/** A grade as its search box knows it. */
export const savedGrade = ({ title, card, psa, cgc, condition, conditionName, thumbnailUrl }: SavedGrade): SavedCard => ({ name: card?.name ?? "", ...(title && { title }), set: card?.set ?? "", more: card?.number ?? "", image: thumbnailUrl,
    states: [PHOTO_GRADES_SHOWN && psa !== null && `PSA ${psa}`, PHOTO_GRADES_SHOWN && cgc !== null && `CGC ${cgc}`, stateName(gradeCondition({ condition, conditionName }) ?? "")].filter(state => typeof state === "string") });

/** Search by name, title, set, number, grade or condition, then sort. Ties keep the newest first. */
export function filterGrades(grades: readonly SavedGrade[], query: string, sort: GradeSort): SavedGrade[] {
    const cards = grades.map(savedGrade), reading = readSaved(query, cards);
    const found = grades.filter((_, index) => fitsSaved(cards[index]!, reading));
    const newest = (a: SavedGrade, b: SavedGrade) => Date.parse(b.gradedAt) - Date.parse(a.gradedAt);
    const score = (grade: SavedGrade) => grade.psa ?? (grade.cgc !== null ? grade.cgc : -1);
    return found.sort((a, b) => sort === "highest" ? score(b) - score(a) || newest(a, b)
        : sort === "name" ? displayName(a).localeCompare(displayName(b), undefined, { sensitivity: "base" }) || newest(a, b)
        : newest(a, b));
}

/** A rename: trimmed, 1–80 characters. An empty name (or the card's own name) goes back to the card's name. */
export function renameTitle(grade: SavedGrade, input: string): { ok: true; title: string | null } | { ok: false; error: string } {
    const title = input.trim().replace(/\s+/g, " ");
    if (title.length > MAX_TITLE_LENGTH) return { ok: false, error: `Keep it to ${MAX_TITLE_LENGTH} characters.` };
    return { ok: true, title: title === "" || title === grade.card?.name ? null : title };
}
