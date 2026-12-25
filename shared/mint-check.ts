// "This card could be mint": which grades get the closer look, and what one closer look asks.
// The AI writes the looks for one card from its photos, as many as that card needs. The person can also
// say what they see in their own words, and the AI answers that with the photos that would show it. Nothing
// said changes a grade by itself: one final look at every photo, answer and note decides.

import type { PhotoGradeResult } from "./photo-grade.ts";

/** Of 204 cards with a known grade, all 74 mint ones we graded came out at 8 or better, and none of our 7s was mint. */
export const COULD_BE_MINT_FROM = 8;
export const couldBeMint = (result: Pick<PhotoGradeResult, "status" | "psa">) => result.status === "graded" && (result.psa ?? 0) >= COULD_BE_MINT_FROM;

/** What a first look can show at most. A 9 or a 10 is only ever earned by finishing the closer look. */
export const FIRST_LOOK_TOP = 8;
const CGC_AT: Record<number, number> = { 8: 8.5, 9: 9.5 };
export const capGrade = <T extends { psa: number; cgc: number }>(grade: T, top: number): T => grade.psa > top ? { ...grade, psa: top, cgc: Math.min(grade.cgc, CGC_AT[top] ?? top) } : grade;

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
    /** One of the two lamp photos. Only a 10 needs them. */
    lamp?: boolean;
    /** What the camera outlines. */
    frame: "corner" | "spot" | "card";
    corner?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
}

/**
 * Every check starts with the four back corners, where white shows first. Letting the AI choose let a worn corner through
 * to a 9 in the December 25 test; asking for all four caught it. In order around the card. Box: where the card sits in the back photo, from 0 to 1.
 */
export function backCorners(box: { x: number; y: number; width: number; height: number }): MintLook[] {
    const at = (right: boolean, low: boolean) => ({ x: box.x + box.width * (right ? .98 : .02), y: box.y + box.height * (low ? .98 : .02) });
    return ([["top-left", false, false], ["top-right", true, false], ["bottom-right", true, true], ["bottom-left", false, true]] as const).map(([corner, right, low], index) => ({
        id: `back-${corner}`, side: "back", at: at(right, low), zoom: 2.35 / box.width, place: `Back, ${corner.replace("-", " ")} corner`, frame: "corner", corner,
        how: "White shows first on the back corners.", take: index ? "Same distance, with this corner in the frame." : "Turn the card over and get close, until this corner fills the frame." }));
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
    /** Opened again for what was skipped: how many photos the last final look had already seen. */
    seen?: number;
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
export const hasNewPhotos = (progress: MintProgress) => Object.keys(progress.photos).length > (progress.seen ?? 0);

/** Opened again after it ended: only what was skipped is asked for, one after the other. */
export const nextSkipped = (looks: readonly MintLook[], progress: MintProgress): MintProgress => {
    const { steps } = mintSteps(looks, progress), next = steps.findIndex((look, index) => index >= progress.at && progress.skipped.includes(look.id));
    return { ...progress, at: next < 0 ? steps.length : next };
};
export const reopen = (looks: readonly MintLook[], progress: MintProgress) => nextSkipped(looks, { ...progress, at: 0, seen: progress.seen ?? Object.keys(progress.photos).length });

/**
 * The highest grade the final look may give. A 9 takes the whole check: every question answered, every photo it asked
 * for added, at least one of them new. A 10 also takes both lamp photos. Anything less keeps the first look's 8.
 */
export function mintTop(looks: readonly MintLook[], progress: MintProgress) {
    const { steps } = mintSteps(looks, progress), given = (look: MintLook) => !!progress.photos[look.id] || progress.answers[look.id] === "no" || progress.followUps[look.id] !== undefined;
    if (!progress.closed || !Object.keys(progress.photos).length || !steps.filter(look => !look.lamp).every(given)) return FIRST_LOOK_TOP;
    return steps.filter(look => look.lamp && progress.photos[look.id]).length >= 2 ? 10 : 9;
}
