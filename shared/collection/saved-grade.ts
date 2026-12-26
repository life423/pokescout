// My grades: every finished photo grade is saved for its owner. This is the shape the client
// lists, and the pure search, sort and rename rules the server and client share. Storage and the
// API behind it are Codex's (server/db); see docs/claude/my-grades.md.

import type { ConditionCode } from "../photo-grade.ts";
import type { Suggestion } from "../suggestions.ts";
import { plainText } from "../text.ts";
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
export const SORT_LABELS: Record<GradeSort, string> = { newest: "Newest first", highest: "Highest grade", name: "Card name" };
export const MAX_TITLE_LENGTH = 80;

export function displayName(grade: SavedGrade): string {
    return grade.title ?? grade.card?.name ?? "Unknown card";
}
export function cardLine(grade: SavedGrade): string {
    return [grade.card?.set, grade.card?.number].filter(Boolean).join(" · ");
}

/** Search by name, title, set or number (every word must match), then sort. Ties keep the newest first. */
export function filterGrades(grades: readonly SavedGrade[], query: string, sort: GradeSort): SavedGrade[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const haystack = (grade: SavedGrade) => [grade.title, grade.card?.name, grade.card?.set, grade.card?.number].filter(Boolean).join(" ").toLowerCase();
    const found = grades.filter(grade => { const text = haystack(grade); return words.every(word => text.includes(word)); });
    const newest = (a: SavedGrade, b: SavedGrade) => Date.parse(b.gradedAt) - Date.parse(a.gradedAt);
    const score = (grade: SavedGrade) => grade.psa ?? (grade.cgc !== null ? grade.cgc : -1);
    return found.sort((a, b) => sort === "highest" ? score(b) - score(a) || newest(a, b)
        : sort === "name" ? displayName(a).localeCompare(displayName(b), undefined, { sensitivity: "base" }) || newest(a, b)
        : newest(a, b));
}

/** Names and sets among the saved grades that finish what is typed, the ones with the most grades first. */
export function suggestGrades(grades: readonly SavedGrade[], query: string): Suggestion[] {
    const typed = plainText(query), found = new Map<string, Suggestion & { count: number; starts: boolean }>();
    if (!typed) return [];
    for (const grade of grades) for (const [kind, value] of [["card", grade.title], ["card", grade.card?.name], ["set", grade.card?.set]] as const) {
        const name = plainText(value ?? ""), at = ` ${name}`.indexOf(` ${typed}`);
        if (!value || at < 0 || name === typed) continue;
        const key = `${kind} ${name}`, item = found.get(key) ?? { kind, name: value, value, detail: "", images: [], count: 0, starts: at === 0 };
        item.count++;
        if (grade.thumbnailUrl && item.images.length < 3) item.images.push(grade.thumbnailUrl);
        found.set(key, item);
    }
    return [...found.values()].sort((a, b) => Number(b.starts) - Number(a.starts) || b.count - a.count).slice(0, 5)
        .map(({ count, starts, ...item }) => ({ ...item, detail: `${item.kind === "set" ? "Set · " : ""}${count} grade${count === 1 ? "" : "s"}` }));
}

/** A rename: trimmed, 1–80 characters. An empty name (or the card's own name) goes back to the card's name. */
export function renameTitle(grade: SavedGrade, input: string): { ok: true; title: string | null } | { ok: false; error: string } {
    const title = input.trim().replace(/\s+/g, " ");
    if (title.length > MAX_TITLE_LENGTH) return { ok: false, error: `Keep it to ${MAX_TITLE_LENGTH} characters.` };
    return { ok: true, title: title === "" || title === grade.card?.name ? null : title };
}
