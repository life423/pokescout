// "This card could be mint": which grades get the closer look, and what one closer look asks.
// The AI writes the looks for one card from its photos, as many as that card needs. An answer never
// changes a grade by itself: it says whether a spot needs a close-up, and one final look at every
// photo and answer decides.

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
    /** What the camera outlines. */
    frame: "corner" | "spot" | "card";
    corner?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
}

/** What the person has said and added, by look. */
export interface MintProgress { at: number; answers: Record<string, LookAnswer>; photos: Record<string, string>; skipped: string[] }
export const startMintCheck = (): MintProgress => ({ at: 0, answers: {}, photos: {}, skipped: [] });

/** Only a spot that may have a flaw needs a close-up. */
export const needsPhoto = (look: MintLook, answer: LookAnswer | undefined) => !look.question || answer === "yes" || answer === "not-sure";

export function answerLook(progress: MintProgress, look: MintLook, answer: LookAnswer): MintProgress {
    const photos = { ...progress.photos };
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
