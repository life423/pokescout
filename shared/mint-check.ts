// "This card could be mint": which grades get the closer look, and what one closer look asks.
// The AI writes the looks for one card from its photos, as many as that card needs. The person can also
// say what they see in their own words, and the AI answers that with the photos that would show it. Nothing
// said changes a grade by itself: one final look at every photo, answer and note decides.

import type { PhotoGradeResult } from "./photo-grade.ts";

/** Of 204 cards with a known grade, all 74 mint ones we graded came out at 8 or better, and none of our 7s was mint. */
export const COULD_BE_MINT_FROM = 8;
export const couldBeMint = (result: Pick<PhotoGradeResult, "status" | "psa">) => result.status === "graded" && (result.psa ?? 0) >= COULD_BE_MINT_FROM;

export const LOOK_ANSWERS = ["yes", "no", "not-sure"] as const;
export type LookAnswer = typeof LOOK_ANSWERS[number];

export interface MintLook {
    id: string;
    side: "front" | "back";
    /** Where to look: the spot's centre in that side's photo, from 0 to 1, and how far to zoom in on it. */
    at: { x: number; y: number }; zoom: number;
    /** Short name of the spot, e.g. "Back, bottom right corner". */
    place: string;
    /** A yes or no question about a possible flaw. Without one, the photo is asked for straight away. */
    question?: string;
    /** How to look: under the question, or as the reason for a photo that comes without one. */
    how: string;
    /** One line on taking the photo. */
    take: string;
    /** The AI's own words for the photo it wants, when a plain close-up won't show it, e.g. "Take one in bright sun". There is no fixed list. */
    ask?: string;
    /** What someone might type about this spot, shown faintly in the empty box. */
    example?: string;
    /** What the camera outlines. */
    frame: "corner" | "spot" | "card";
    corner?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
}

/** Where a note belongs when it isn't about one look: the open question after the last one. */
export const ANYTHING_ELSE = "anything-else";

export interface MintProgress {
    at: number;
    /** What the person has said and added, by look. Notes are kept as they are typed, so stopping loses nothing. */
    answers: Record<string, LookAnswer>; notes: Record<string, string>; photos: Record<string, string>; skipped: string[];
    /** The looks the AI asked for after reading a note. An empty list means it was read and needs no photo. */
    followUps: Record<string, MintLook[]>;
    /** The open question at the end was answered or passed. */
    closed: boolean;
}
export const startMintCheck = (): MintProgress => ({ at: 0, answers: {}, notes: {}, photos: {}, skipped: [], followUps: {}, closed: false });

/** Every look in order: each one's follow-ups come right after it, those from the open question come last. */
export function mintSteps(looks: readonly MintLook[], progress: MintProgress) {
    const before = looks.flatMap(look => [look, ...progress.followUps[look.id] ?? []]);
    return { steps: [...before, ...progress.followUps[ANYTHING_ELSE] ?? []], openAt: before.length };
}

export const writeNote = (progress: MintProgress, about: string, text: string): MintProgress => ({ ...progress, notes: { ...progress.notes, [about]: text } });
/** Forgets the follow-ups of a note that was replaced, with their photos. */
function withoutFollowUps(progress: MintProgress, about: string): MintProgress {
    const gone = new Set((progress.followUps[about] ?? []).map(look => look.id)), followUps = { ...progress.followUps };
    delete followUps[about];
    return { ...progress, followUps, photos: Object.fromEntries(Object.entries(progress.photos).filter(([id]) => !gone.has(id))), skipped: progress.skipped.filter(id => !gone.has(id)) };
}
/** The AI has read a note about a look, or about the whole card, and asked for these photos. */
export function noteRead(progress: MintProgress, about: MintLook | null, followUps: MintLook[]): MintProgress {
    const key = about?.id ?? ANYTHING_ELSE, next = withoutFollowUps(progress, key);
    next.followUps[key] = followUps;
    if (!about) return { ...next, closed: true };
    const { [about.id]: _answer, ...answers } = next.answers, { [about.id]: _photo, ...photos } = next.photos;
    return { ...next, answers, photos, at: next.at + 1 };
}
/** Nothing to add after the last look. */
export function closeOpenQuestion(progress: MintProgress): MintProgress {
    return { ...writeNote(withoutFollowUps(progress, ANYTHING_ELSE), ANYTHING_ELSE, ""), closed: true };
}

/** Only a spot that may have a flaw needs a close-up. */
export const needsPhoto = (look: MintLook, answer: LookAnswer | undefined) => !look.question || answer === "yes" || answer === "not-sure";

export function answerLook(before: MintProgress, look: MintLook, answer: LookAnswer): MintProgress {
    const progress = writeNote(withoutFollowUps(before, look.id), look.id, ""), photos = { ...progress.photos };
    if (answer === "no") delete photos[look.id];
    return { ...progress, answers: { ...progress.answers, [look.id]: answer }, photos, skipped: progress.skipped.filter(id => id !== look.id), at: needsPhoto(look, answer) ? progress.at : progress.at + 1 };
}
export const addLookPhoto = (progress: MintProgress, look: MintLook, photo: string): MintProgress =>
    ({ ...progress, photos: { ...progress.photos, [look.id]: photo }, skipped: progress.skipped.filter(id => id !== look.id), at: progress.at + 1 });
export function skipLook(progress: MintProgress, look: MintLook): MintProgress {
    const photos = { ...progress.photos };
    delete photos[look.id];
    return { ...progress, photos, skipped: [...new Set([...progress.skipped, look.id])], at: progress.at + 1 };
}
/** The final look costs money, so it only runs when there is a new photo to look at. */
export const hasNewPhotos = (progress: MintProgress) => Object.keys(progress.photos).length > 0;
