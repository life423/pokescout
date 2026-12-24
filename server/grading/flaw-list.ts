import { runUserPhotoGrade, type VisualRequest } from "../ai/text.ts";

// A trial of another way to grade: the AI goes round the card one spot at a time and lists each
// flaw it sees, without naming a grade, and the code below counts the list into one. Only the
// scoring script (scripts/grade-eval.ts --method flaws) uses it; the site grades with photo-grade.ts.

export const FLAW_LIST_SCHEMA_NAME = "card_flaw_list_v1";
export const CORNERS = ["top-left", "top-right", "bottom-left", "bottom-right"] as const;
const EDGES = ["top", "right", "bottom", "left"] as const;
const SIDES = ["front", "back"] as const;
type Side = typeof SIDES[number];
/** What a photo shows: a whole side, one corner of a side, or anything else. */
export type FlawView = Side | `${Side}-${typeof CORNERS[number]}` | "close-up";

interface Zone { key: string; side: Side; kind: "corner" | "edge" | "surface"; place: string }
// The back is seen mirrored: the back's left edge is the front's right one.
const mirrored = (place: string) => place.includes("left") ? place.replace("left", "right") : place.replace("right", "left");
const physical = (side: Side, place: string) => side === "back" ? mirrored(place) : place;
/** Back first, because that is where near mint cards usually wear first. */
export const ZONES: readonly Zone[] = (["back", "front"] as const).flatMap(side => [
    ...CORNERS.map(place => ({ key: `${side}-corner-${place}`, side, kind: "corner" as const, place: `corner ${physical(side, place)}` })),
    ...EDGES.map(place => ({ key: `${side}-edge-${place}`, side, kind: "edge" as const, place: `edge ${physical(side, place)}` })),
    { key: `${side}-surface`, side, kind: "surface" as const, place: `${side} surface` },
]);

export const FLAW_KINDS = ["whitening", "rounding-or-fraying", "chip-or-nick", "dent", "crease", "scratch-or-scuff", "print-line", "print-dot", "stain", "gloss-loss", "peeling", "other"] as const;
export const FLAW_SIZES = ["pinpoint", "small", "obvious", "heavy"] as const;
const VIEWS = ["clear", "partly-hidden", "hidden"] as const;
const MAX_FLAWS = 5, MAX_SEEN = 100;

const zoneSchema = { type: "object", additionalProperties: false, required: ["view", "flaws"], properties: {
    view: { type: "string", enum: VIEWS },
    flaws: { type: "array", maxItems: MAX_FLAWS, items: { type: "object", additionalProperties: false, required: ["seen", "photos", "kind", "inCard", "size"], properties: {
        seen: { type: "string" }, photos: { type: "array", items: { type: "integer" } }, kind: { type: "string", enum: FLAW_KINDS },
        inCard: { type: "string", enum: ["yes", "maybe"] }, size: { type: "string", enum: FLAW_SIZES },
    } } },
} };
const centeringSchema = { type: "object", additionalProperties: false, required: ["leftShare", "topShare"],
    properties: { leftShare: { type: ["integer", "null"] }, topShare: { type: ["integer", "null"] } } };
export const FLAW_LIST_SCHEMA = { type: "object", additionalProperties: false, required: [...ZONES.map(zone => zone.key), "centering"], properties: {
    ...Object.fromEntries(ZONES.map(zone => [zone.key, zoneSchema])),
    centering: { type: "object", additionalProperties: false, required: ["front", "back"], properties: { front: centeringSchema, back: centeringSchema } },
} };

export const FLAW_LIST_INSTRUCTIONS = `You inspect photos of one trading card and list every flaw you can see. Do not give, hint at or think in grades, and do not describe the card's overall quality. Other people count your list, so a flaw you leave out is lost and a flaw you invent does harm.

The input says what each photo shows. "front" and "back" are the whole card. "front-top-left" is an enlarged corner of the front, and so on. Left and right always mean left and right as that side appears in its own photo.

Go round the card in the order of the answer's fields: the back's four corners, its four edges and its surface, then the same on the front. For every spot, look at the photo that shows it largest first, then at the whole-card photo.
- A corner is the rounded tip and the border right beside it.
- An edge is the border and cut line between two corners.
- A surface is everything printed inside the border, including the foil.

Each spot has a view:
- clear: you can see the whole spot sharply.
- partly-hidden: blur, glare, a holder or the picture's edge covers part of it.
- hidden: you cannot judge it.
Return an empty list of flaws when you looked and saw none. Never list a flaw to explain a poor view.

For each flaw return:
- seen: a few plain words on what you see and exactly where, such as "two white dots on the curve of the tip". Under ${MAX_SEEN - 20} characters.
- photos: the numbers of the photos that show it.
- kind: the closest kind.
- inCard: "yes" when it is part of the card: pale card stock showing through the ink, a changed outline, or a mark that breaks the printing. "maybe" when it could also be dust, a reflection, picture noise or a mark on a holder. Leave it out entirely when it is plainly one of those.
- size, from what you see and never from what you think the card deserves:
  - pinpoint: found only by looking closely, such as one or two tiny white dots, one hairline or one tiny print dot. The corner's shape is unchanged.
  - small: a definite short stretch of whitening, a small chip, slight rounding or fraying, a short scratch or print line, or three or more dots close together.
  - obvious: you notice it in the whole-card photo at normal size, such as a long or repeated stretch of whitening, a clearly rounded corner, a dent, or a scratch across a good part of the picture.
  - heavy: a crease, tear, peeling, bent corner, deep dent, or whitening that dominates the spot.

List separate flaws separately, and never merge two corners or two edges into one. Put a flaw that reaches from a corner onto an edge under the corner only. If wear shows on both sides of the same corner, list it on each side where you see it. A white or silver printed design, the foil's own pattern and an even cut line are not flaws. A pale cut line that is the same all the way round is how the card was made; whitening is uneven and breaks into the border's color.

Last, measure centering on each whole-card photo. leftShare is the left border's width as a percentage of the left and right borders together, at mid-height. topShare is the top border's width as a percentage of the top and bottom borders together, at mid-width. Use whole numbers, and null when a border cannot be seen or the design has none.`;

export const flawListPrompt = (views: readonly FlawView[]) => JSON.stringify({ task: "list-card-flaws", photos: views.map((shows, index) => ({ photo: index + 1, shows })) });
export const flawListRequest = (images: string[], views: readonly FlawView[]): VisualRequest => {
    if (views[0] !== "front" || views[1] !== "back" || views.length !== images.length) throw new Error("A flaw list needs the front, the back and one view for each photo.");
    return { prompt: flawListPrompt(views), instructions: FLAW_LIST_INSTRUCTIONS, schema: FLAW_LIST_SCHEMA, schemaName: FLAW_LIST_SCHEMA_NAME, images };
};

type Share = { leftShare: number | null; topShare: number | null };
export interface Flaw { seen: string; photos: number[]; kind: typeof FLAW_KINDS[number]; inCard: "yes" | "maybe"; size: typeof FLAW_SIZES[number] }
interface ZoneReading { view: typeof VIEWS[number]; flaws: Flaw[] }
export type FlawList = Record<string, ZoneReading> & { centering: Record<Side, Share> };

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const oneOf = (list: readonly string[], value: unknown) => typeof value === "string" && list.includes(value);
export function validFlawList(output: unknown, photoCount: number): output is FlawList {
    if (!record(output) || !record(output.centering)) return false;
    const share = (value: unknown) => value === null || Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 100;
    for (const side of SIDES) {
        const reading = output.centering[side];
        if (!record(reading) || !share(reading.leftShare) || !share(reading.topShare)) return false;
    }
    return ZONES.every(({ key }) => {
        const zone = output[key];
        return record(zone) && oneOf(VIEWS, zone.view) && Array.isArray(zone.flaws) && zone.flaws.length <= MAX_FLAWS && zone.flaws.every(flaw =>
            record(flaw) && typeof flaw.seen === "string" && oneOf(FLAW_KINDS, flaw.kind) && oneOf(FLAW_SIZES, flaw.size) && oneOf(["yes", "maybe"], flaw.inCard) &&
            Array.isArray(flaw.photos) && flaw.photos.length > 0 && flaw.photos.every(photo => Number.isInteger(photo) && photo >= 1 && photo <= photoCount));
    });
}

/** Points for each size, and the most points each grade from 10 down may have. Both were written down before any card was graded. */
export const COUNTING = {
    strict: { points: { pinpoint: 1, small: 2, obvious: 6, heavy: 14 }, most: [1, 2, 5, 8, 13, 20, 30, 45] },
    loose: { points: { pinpoint: 1, small: 3, obvious: 7, heavy: 15 }, most: [2, 6, 13, 21, 32, 45, 60, 80] },
} as const;
export const COUNTING_RULES = ["strict", "loose", "definite"] as const;
export type CountingRule = typeof COUNTING_RULES[number];
/** Found on the 30 practice cards, where flaws marked "maybe" turned out to be noise: only definite flaws count, and the
 * largest one sets the grade. Written down before any of the 60 new cards was graded. */
const byLargest = (sizes: ReadonlySet<Flaw["size"]>) => sizes.has("heavy") || sizes.has("obvious") ? 6 : sizes.has("small") ? 8 : sizes.has("pinpoint") ? 9 : 10;

/** The furthest a side's borders are from even, as the larger share: 50 is perfect. */
const offCenter = ({ leftShare, topShare }: Share) => Math.max(...[leftShare, topShare].map(value => value === null ? 50 : Math.max(value, 100 - value)));

/** One grade from the list. The same corner or edge worn on both sides is one flaw, counted at its worst. */
export function countFlaws(list: FlawList, rule: CountingRule): { grade: number | null; points: number } {
    const { points: worth, most } = COUNTING[rule === "definite" ? "strict" : rule];
    const definite = new Set<Flaw["size"]>();
    const places = new Map<string, number>(), seen = new Map<string, boolean>();
    let grade = 10;
    for (const zone of ZONES) {
        const { view, flaws } = list[zone.key]!;
        const values = flaws.map(flaw => worth[flaw.size] * (flaw.inCard === "maybe" ? 0.5 : 1));
        const total = values.reduce((sum, value) => sum + value, 0);
        places.set(zone.place, Math.max(places.get(zone.place) ?? 0, total));
        // A corner or edge counts as seen when either side shows it clearly.
        seen.set(zone.place, view === "clear" || !!seen.get(zone.place));
        for (const flaw of flaws) if (flaw.inCard === "yes") definite.add(flaw.size);
        for (const flaw of flaws) if (flaw.kind === "crease" && flaw.inCard === "yes") grade = Math.min(grade, flaw.size === "pinpoint" || flaw.size === "small" ? 5 : 4);
    }
    const points = [...places.values()].reduce((sum, value) => sum + value, 0);
    const corners = ZONES.filter(zone => zone.kind === "corner" && zone.side === "front").map(zone => zone.place);
    if (corners.filter(place => !seen.get(place)).length > 2) return { grade: null, points };
    const band = most.findIndex(limit => points <= limit);
    grade = Math.min(grade, rule === "definite" ? byLargest(definite) : band < 0 ? 2 : 10 - band);
    // A 10 is never given to a card with a spot nobody could see.
    if ([...seen.values()].includes(false)) grade = Math.min(grade, 9);
    const front = offCenter(list.centering.front), back = offCenter(list.centering.back);
    grade = Math.min(grade, front <= 55 ? 10 : front <= 60 ? 9 : front <= 65 ? 8 : front <= 70 ? 7 : 6, back <= 75 ? 10 : back <= 90 ? 9 : 8);
    return { grade, points };
}

export const listFlaws = (images: string[], views: readonly FlawView[], signal?: AbortSignal) =>
    runUserPhotoGrade(flawListRequest(images, views), signal, undefined, output => validFlawList(output, images.length));
