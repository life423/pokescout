import { randomUUID } from "node:crypto";
import { aiSpending } from "../ai/spending.ts";
import { runTrainingPhoto, TEXT_MODEL, type TrainingStep } from "../ai/text.ts";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { CARD_READING_RULES, CARD_SCAN_SCHEMA, parseCardScan } from "../value/scan.ts";
import { CONDITION_CODES, type ConditionCode } from "../../shared/photo-grade.ts";
import { SLAB_GRADERS, validGrade, type AutoLabel, type SlabGrader } from "../../shared/training.ts";
import { classify, orderQuad, quadAspect, type Detection, type Point, type RgbImage } from "./detect.ts";
import { photoDataUrl } from "./images.ts";

// The two cheap-model calls of the training intake, both on the owner's own photos:
// - the corner finder, asked only when local image code finds no card in a photo (or fewer than the photo holds);
// - the labeler, which reads each straightened crop the way Check value's scan reads a card.
// Each call has its own spending record, so its exact cost is reported and capped.

export interface Spent<T> { value: T; costUsd: number }
type Run = (request: Parameters<typeof runTrainingPhoto>[0], step: TrainingStep) => Promise<unknown>;

async function paid<T>(step: TrainingStep, request: Parameters<typeof runTrainingPhoto>[0], read: (output: unknown) => T, run: Run): Promise<Spent<T>> {
    const id = randomUUID();
    const output = await withAiUsageContext({ searchId: id }, () => run(request, step));
    const { committedUsd } = await aiSpending.summary(id);
    return { value: read(output), costUsd: committedUsd };
}
const defaultRun: Run = (request, step) => runTrainingPhoto(request, step);

// The finder answers in a 0-1000 grid over the photo: models place points on a fixed grid more reliably than in pixels.
const GRID = 1000;
const FINDER_SIZE = 1600;
export const FINDER_SCHEMA_NAME = "training_card_finder_v1";
const coordinate = { type: "integer", minimum: 0, maximum: GRID };
const corner = { type: "object", additionalProperties: false, required: ["x", "y"], properties: { x: coordinate, y: coordinate } };
export const FINDER_SCHEMA = {
    type: "object", additionalProperties: false, required: ["items"],
    properties: { items: { type: "array", maxItems: 40, items: { type: "object", additionalProperties: false, required: ["kind", "corners"], properties: {
        kind: { type: "string", enum: ["card", "slab"] },
        corners: { type: "array", minItems: 4, maxItems: 4, items: corner },
    } } } },
};
export const FINDER_INSTRUCTIONS = `A collector photographed some of his own trading cards, raw, in toploaders or sleeves, or in graded slabs, to make training data. Find every card or slab that is wholly inside the photo.
- For each one give its four corners on a grid where (0,0) is the photo's top-left corner and (${GRID},${GRID}) its bottom-right, measured as a share of the width (x) and height (y). Follow the outer edge of the card itself; for a card in a toploader or sleeve, the card's edge, not the holder's. For a graded slab, the outer edge of the whole case, label included, and kind "slab".
- Leave out any card that is cut off by the photo's edge or mostly hidden, and leave out sealed products, binders and price tags.
- Return an empty list when there is no whole card.`;

/** Card and slab outlines the model sees, in the photo's own pixels. */
export async function findCards(image: RgbImage, run: Run = defaultRun): Promise<Spent<Detection[]>> {
    const photo = await photoDataUrl(image, FINDER_SIZE);
    return paid("Find cards in photo", { instructions: FINDER_INSTRUCTIONS, schema: FINDER_SCHEMA, schemaName: FINDER_SCHEMA_NAME,
        prompt: JSON.stringify({ task: "find-cards", width: image.width, height: image.height }), images: [photo] }, output => readFinder(output, image), run);
}
export function readFinder(output: unknown, image: { width: number; height: number }): Detection[] {
    const items = (output as { items?: unknown } | null)?.items;
    if (!Array.isArray(items)) return [];
    const found: Detection[] = [];
    for (const item of items as { kind?: unknown; corners?: unknown }[]) {
        if (!Array.isArray(item?.corners) || item.corners.length !== 4) continue;
        const points: Point[] = (item.corners as { x?: unknown; y?: unknown }[]).map(point => ({
            x: Math.min(GRID, Math.max(0, Number(point?.x))) / GRID * (image.width - 1),
            y: Math.min(GRID, Math.max(0, Number(point?.y))) / GRID * (image.height - 1) }));
        if (points.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))) continue;
        const quad = orderQuad(points), aspect = quadAspect(quad);
        const area = Math.abs((quad[1].x - quad[0].x) * (quad[3].y - quad[0].y)) || 1;
        // The model's word for what it is wins; its outline only has to be roughly card- or slab-shaped.
        const kind = item.kind === "slab" || item.kind === "card" ? item.kind : classify(aspect);
        if (kind && aspect > 0.45 && aspect < 0.9) found.push({ quad, kind, aspect, coverage: area / (image.width * image.height) });
    }
    return found;
}

// The labeler: the value scan's schema and reading rules, plus what a training set needs to know about each crop.
const LABEL_SIZE = 1400;
export const LABEL_SCHEMA_NAME = "training_card_label_v1";
const scan = CARD_SCAN_SCHEMA as { required: string[]; properties: Record<string, unknown> };
export const LABEL_SCHEMA = {
    type: "object", additionalProperties: false,
    required: [...scan.required.filter(key => key !== "slab"), "side", "wholeItem", "upsideDown", "slab"],
    properties: {
        ...scan.properties,
        side: { type: "string", enum: ["front", "back"] },
        wholeItem: { type: "boolean" },
        upsideDown: { type: "boolean" },
        slab: { type: ["object", "null"], additionalProperties: false, required: ["grader", "grade"], properties: {
            grader: { type: "string", enum: [...SLAB_GRADERS, "other"] }, grade: { type: ["string", "null"], maxLength: 8 } } },
    },
};
export const LABEL_INSTRUCTIONS = `This is one card cut out of a collector's photo of his own trading cards, straightened, to label a training set. Read only what the photo shows; never guess.
- side: "back" when it shows the card's back (the Poke Ball design), otherwise "front". For a back, isCard is true, every reading field is null and condition still applies.
- wholeItem: true when the photo shows exactly one whole card or one whole graded slab; false when the card is cut off, when it is only part of a card (such as its artwork box), or when it shows more than one card.
- upsideDown: true when the card's printing (or a slab's label) reads upside down in this photo.
- isCard: false when there is no trading card at all; then say what it is in "problem".
${CARD_READING_RULES}
- slab: include TAG when the label says TAG. The grade exactly as printed, such as "9" or "9.5".
- problem: null when the card was read cleanly.`;

/** The model's label for one crop. */
export type CropReading = Omit<AutoLabel, "costUsd"> & { upsideDown: boolean };
export async function labelCrop(image: RgbImage, run: Run = defaultRun): Promise<Spent<CropReading>> {
    const photo = await photoDataUrl(image, LABEL_SIZE);
    return paid("Label training card", { instructions: LABEL_INSTRUCTIONS, schema: LABEL_SCHEMA, schemaName: LABEL_SCHEMA_NAME,
        prompt: JSON.stringify({ task: "label-training-card" }), images: [photo] }, readLabel, run);
}
export function readLabel(output: unknown): CropReading {
    const value = (output ?? {}) as Record<string, any>;
    const side = value.side === "back" ? "back" : "front";
    let card: AutoLabel["card"] = { name: null, number: null, set: null, finish: null, firstEdition: null };
    let condition: ConditionCode | null = CONDITION_CODES.includes(value.condition) ? value.condition : null;
    let grader: SlabGrader | null = null, grade: string | null = null;
    if (value.slab && SLAB_GRADERS.includes(value.slab.grader)) {
        grader = value.slab.grader;
        grade = typeof value.slab.grade === "string" && validGrade(value.slab.grade.trim()) ? value.slab.grade.trim() : null;
    }
    if (side === "front") {
        try {
            const reading = parseCardScan(value);
            card = { name: reading.name, number: reading.number, set: reading.set, finish: reading.finish, firstEdition: reading.firstEdition };
        } catch { /* unreadable front: an unknown card, still a crop to review */ }
    }
    const slab = !!value.slab;
    if (slab) condition = null;
    return { side, holder: value.isCard === false ? null : slab ? "slab" : "raw", card, grader, grade, condition,
        wholeItem: value.isCard !== false && value.wholeItem === true, source: "ai", model: TEXT_MODEL, upsideDown: value.upsideDown === true };
}
