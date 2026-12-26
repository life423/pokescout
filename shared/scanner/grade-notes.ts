// The owner's notes on a grade: what they see in hand that the photos may miss, or a question.
// The client collects them (MAX_NOTES_LENGTH, in the capture bundle); the grader weighs them and
// returns one plain answer per note, shown under "Your notes, answered".

import { PHOTO_GRADES_SHOWN } from "../photo-grades.ts";

export { MAX_NOTES_LENGTH } from "./capture-bundle.ts";

/** Quick-add chips under the notes box. Tapping one adds its text as a new line; tapping it again takes it out. */
export const NOTE_CHIPS = [
    { label: "More wear than it shows", text: "There's more wear in person than the photos show." },
    { label: "Possible crease or dent", text: "I think there may be a crease or dent." },
    { label: "Damage or dirt?", text: "Is the mark I photographed damage or dirt?" },
    { label: "Is it worth grading?", text: PHOTO_GRADES_SHOWN ? "Is this card worth sending to PSA or CGC?" : "Is this card worth having graded?" },
] as const;

/** Adds a chip's text to the notes on its own line, unless it is already there. */
export function addNoteLine(notes: string, line: string, max = 500): string {
    if (notes.includes(line)) return notes;
    const next = notes.trim() ? `${notes.replace(/\s+$/, "")}\n${line}` : line;
    return next.slice(0, max);
}

/** A chip works like a switch: its text goes in on its own line, or comes out with everything else left as it was. */
export function toggleNoteLine(notes: string, line: string, max = 500): string {
    if (!notes.includes(line)) return addNoteLine(notes, line, max);
    const lines = notes.split("\n"), at = lines.findIndex(entry => entry.trim() === line);
    return at < 0 ? notes.replace(line, "").trim() : lines.filter((_, index) => index !== at).join("\n");
}

export interface NoteAnswer {
    /** concern: something the owner says the photos miss; question: something they asked. */
    kind: "concern" | "question";
    /** The owner's words, quoted back (the grader may shorten them). */
    said: string;
    /** One plain, definite sentence or two. */
    answer: string;
    /** True when this note moved the grade, so the result can say so. */
    changedGrade: boolean;
}

/** Keeps only well-formed answers from the grader, at most one per note and five in all. */
export function cleanNoteAnswers(value: unknown): NoteAnswer[] {
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is NoteAnswer => typeof item === "object" && item !== null
        && (item.kind === "concern" || item.kind === "question")
        && typeof item.said === "string" && item.said.trim() !== "" && item.said.length <= 500
        && typeof item.answer === "string" && item.answer.trim() !== "" && item.answer.length <= 600
        && typeof item.changedGrade === "boolean").slice(0, 5)
        .map(item => ({ kind: item.kind, said: item.said.trim(), answer: item.answer.trim(), changedGrade: item.changedGrade }));
}
