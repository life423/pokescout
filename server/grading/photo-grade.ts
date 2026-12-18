import { DUAL_GRADE_CONDITION_INSTRUCTIONS, DUAL_GRADE_CONDITION_SCHEMA, validateConditionAssessment, validDualGradeConditionShape } from "../search/listing-condition.ts";
import { gradeStore as defaultGradeStore, sha256, type GradeReceipt, type GradeRequest, type GradeStore } from "../ai/grade-store.ts";
import { runUserPhotoGrade, TEXT_MODEL } from "../ai/text.ts";
import { PHOTO_PROBLEMS, areaNotes, conditionCode, type PhotoGradeResult, type PhotoProblem } from "../../shared/photo-grade.ts";

// The in-person grader. A user photographs their own card and the same condition
// rubric that grades eBay listings grades it, in one call that first checks
// whether the photos are good enough. Grades go into the shared grade store keyed
// by the photo bytes, so the same photos are never paid for twice.

export const PHOTO_GRADE_SCHEMA_NAME = "user_photo_grade_v1";
const MAX_PHOTO_BYTES = 4 * 1024 * 1024;

export const PHOTO_GRADE_SCHEMA = {
    type: "object", additionalProperties: false, required: ["photoCheck", "card", "conditionAssessment"],
    properties: {
        photoCheck: { type: "object", additionalProperties: false, required: ["usable", "problems", "retakeSide", "advice"], properties: {
            usable: { type: "boolean" },
            problems: { type: "array", items: { type: "string", enum: [...PHOTO_PROBLEMS] } },
            retakeSide: { type: ["string", "null"], enum: ["front", "back", null] },
            advice: { type: "string" },
        } },
        card: { type: "object", additionalProperties: false, required: ["name", "number", "set"], properties: {
            name: { type: ["string", "null"] }, number: { type: ["string", "null"] }, set: { type: ["string", "null"] },
        } },
        conditionAssessment: DUAL_GRADE_CONDITION_SCHEMA,
    },
};

export const PHOTO_GRADE_INSTRUCTIONS = `The owner of a trading card photographed it with a phone to learn its likely grade. Photo 1 is the front. Photo 2, when supplied, is the back. Work in three steps.

1. Photo check. Set photoCheck.usable to false only when the photos cannot support an assessment: the card is badly blurred; glare washes out a large part of the front; the photo is too dark; the card fills less than about a third of the frame; corners are cut off; the card is shot at a steep angle; it is not a trading card; more than one card is shown; a thick holder hides the corners and edges; or photo 1 shows the back. List every problem that applies, set retakeSide to the photo to take again, and write advice: one short, friendly sentence telling the owner exactly how to retake it, for example "Tilt the card away from the lamp so the glare slides off the artwork." Small glare spots, a slightly imperfect angle or a sleeve that still let you judge the card are not problems: set usable to true, return no problems, null retakeSide and empty advice, and let them lower confidence instead. A missing back photo is never a problem.

2. Card. Read the card's printed name, collector number (as printed, such as 4/102) and set if they are legible; otherwise null. Never guess.

3. Condition. Assess the photographed copy with the rubric below. When photoCheck.usable is false, still return conditionAssessment, with null condition, null grades, low confidence and a summary naming what the photos hide.

Rubric:
${DUAL_GRADE_CONDITION_INSTRUCTIONS}`;

export class PhotoGradeInputError extends Error {}

/** Checks the uploaded photos: one or two inline JPEG, PNG or WebP data URLs of bounded size. */
export function parsePhotos(input: unknown): string[] {
    const value = input as { front?: unknown; back?: unknown } | null;
    if (!value || typeof value !== "object") throw new PhotoGradeInputError("Add a photo of the front of the card.");
    const photos = [value.front, ...(value.back === undefined || value.back === null ? [] : [value.back])];
    for (const [index, photo] of photos.entries()) {
        const match = typeof photo === "string" && /^data:image\/(jpeg|png|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(photo);
        if (!match || match[2].length % 4 !== 0) throw new PhotoGradeInputError(`The ${index ? "back" : "front"} photo could not be read. Take it again.`);
        if (Buffer.byteLength(match[2], "base64") > MAX_PHOTO_BYTES) throw new PhotoGradeInputError(`The ${index ? "back" : "front"} photo is too large. Take it again.`);
    }
    return photos as string[];
}

const photoBytes = (image: string) => Buffer.from(image.slice(image.indexOf(",") + 1), "base64");

export function photoGradeRequest(images: string[], prompt: string, model = TEXT_MODEL): GradeRequest {
    const photoHashes = images.map(image => sha256(photoBytes(image)));
    return {
        listingId: `photo|${sha256(photoHashes.join(":"))}`,
        stage: { analysisStage: "condition", analysisMode: "in-person", schemaName: PHOTO_GRADE_SCHEMA_NAME },
        model, instructionsHash: sha256(PHOTO_GRADE_INSTRUCTIONS), schemaHash: sha256(JSON.stringify(PHOTO_GRADE_SCHEMA)),
        textHash: sha256(prompt), photoHashes,
    };
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const shortText = (value: unknown, max: number) => typeof value === "string" && value.length <= max && !/[\u0000-\u001f]/.test(value);

/** Whether a provider answer has the photo grade's shape. A malformed answer is never shown. */
export function validPhotoGradeOutput(output: unknown, photoCount: number): boolean {
    if (!record(output) || !record(output.photoCheck) || !record(output.card)) return false;
    const check = output.photoCheck, card = output.card;
    if (typeof check.usable !== "boolean" || !Array.isArray(check.problems) || check.problems.length > PHOTO_PROBLEMS.length ||
        check.problems.some(problem => !PHOTO_PROBLEMS.includes(problem as PhotoProblem)) ||
        !(check.retakeSide === null || check.retakeSide === "front" || check.retakeSide === "back" && photoCount === 2) || !shortText(check.advice, 300)) return false;
    if (["name", "number", "set"].some(key => card[key] !== null && !shortText(card[key], 120))) return false;
    return validDualGradeConditionShape(output.conditionAssessment, photoCount);
}

/** The result shown to the user, from a validated answer. */
export function photoGradeResult(id: string, output: unknown, photoCount: number): Omit<PhotoGradeResult, "reused" | "savedForTraining" | "costUsd" | "allowance"> {
    const empty = { id, card: null, condition: null, psa: null, cgc: null, confidence: "low" as const, areas: [] };
    if (!validPhotoGradeOutput(output, photoCount))
        return { ...empty, status: "ungradable", retake: null, summary: "The grader's answer could not be read. Try the photo again." };
    const value = output as { photoCheck: { usable: boolean; problems: PhotoProblem[]; retakeSide: "front" | "back" | null; advice: string };
        card: { name: string | null; number: string | null; set: string | null }; conditionAssessment: unknown };
    const card = value.card.name || value.card.number || value.card.set ? value.card : null;
    const advice = value.photoCheck.advice.trim() || "Fill the frame with the card, lay it flat, and keep bright light off its surface.";
    if (!value.photoCheck.usable)
        return { ...empty, card, status: "retake", retake: { problems: [...new Set(value.photoCheck.problems)], advice, side: value.photoCheck.retakeSide ?? "front" },
            summary: (value.conditionAssessment as { summary?: string }).summary ?? advice };
    const assessment = validateConditionAssessment(value.conditionAssessment, photoCount);
    const graded = assessment.condition !== null && typeof assessment.grade === "number";
    return {
        id, status: graded ? "graded" : "ungradable",
        retake: graded ? null : { problems: [...new Set(value.photoCheck.problems)], side: "front",
            advice: value.photoCheck.advice.trim() || "Move closer so the card fills the frame, hold steady, and keep the corners and edges sharp and out of any holder." },
        card, condition: conditionCode(assessment.condition), psa: assessment.grade, cgc: assessment.cgcGrade ?? null,
        confidence: assessment.confidence, summary: assessment.summary,
        // With only a front photo, "the back was not supplied" is not a note worth showing.
        areas: areaNotes(assessment.findings.filter(item => photoCount > 1 || !(item.area === "back" && item.severity === "unassessable"))),
    };
}

export interface GradeRun { output: unknown; reused: boolean; receipt: GradeReceipt | null }
/** Grade these photos once: the grade store answers repeats of the same photos for free. */
export function createPhotoGrader({ run = runUserPhotoGrade, store = defaultGradeStore }: { run?: typeof runUserPhotoGrade; store?: GradeStore } = {}) {
    return async function gradePhotos(images: string[], signal?: AbortSignal): Promise<GradeRun> {
        const prompt = JSON.stringify({ task: "in-person-grade", photos: images.length === 2 ? ["front", "back"] : ["front"] });
        const request = photoGradeRequest(images, prompt);
        const fresh = process.env.POKESCOUT_AI_FRESH === "1";
        const stored = fresh ? null : await store.find(request);
        if (stored && validPhotoGradeOutput(stored.output, images.length)) return { output: stored.output, reused: true, receipt: null };
        let receipt: GradeReceipt | null = null;
        const output = await run({ prompt, instructions: PHOTO_GRADE_INSTRUCTIONS, schema: PHOTO_GRADE_SCHEMA, schemaName: PHOTO_GRADE_SCHEMA_NAME, images },
            signal, settled => { receipt = settled; });
        if (validPhotoGradeOutput(output, images.length)) await store.save(request, output, { receipt });
        return { output, reused: false, receipt };
    };
}
