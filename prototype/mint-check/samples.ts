// Sample cards for the prototype. The grades, questions and findings are written by hand: no AI is called.
import { backCorners, mintTop, type MintLook, type MintProgress } from "../../shared/mint-check.ts";
import type { GradeArea, PhotoGradeResult } from "../../shared/photo-grade.ts";
import type { CardSide } from "../../client/src/components/grade/mint/CardFace.tsx";
import type { MintFinding } from "../../client/src/components/grade/mint/MintFindings.tsx";

const files = import.meta.glob<string>("./photos/*.jpg", { eager: true, query: "?inline", import: "default" });
export const photo = (name: string) => files[`./photos/${name}.jpg`] ?? "";

type Areas = PhotoGradeResult["areas"];
export interface Grade { psa: number; cgc: number; condition: string; conditionName: string; summary: string; areas: Areas }
export interface Sample {
    id: string; label: string; name: string; card: string; front: string; back: string; first: Grade; cards: Record<"front" | "back", CardSide>; looks: MintLook[];
    /** The close-up each look gives here, and one that comes out blurry the first time. */
    shots: Record<string, string>; blurryFirst?: { look: string; photo: string };
    finish: (progress: MintProgress) => { grade: Grade; title: string; summary: string; findings: MintFinding[] };
}
/** The back corners, then what this card needs. */
export const allLooks = (sample: Pick<Sample, "cards" | "looks">) => [...backCorners(sample.cards.back.box), ...sample.looks];
const CORNERS = ["top-left", "top-right", "bottom-right", "bottom-left"] as const;
const cornerShots = (id: string) => Object.fromEntries(CORNERS.map(corner => {
    const shot = photo(`${id}-${corner}`);
    if (!shot) throw new Error(`No sample photo of ${id}'s ${corner} corner.`);
    return [`back-${corner}`, shot];
}));
/** Several back corners that look the same, as one finding with a mark on each. */
function corners(sample: Pick<Sample, "cards">, progress: MintProgress, which: readonly typeof CORNERS[number][], place: string, found: string, wear: boolean): MintFinding[] {
    const shown = backCorners(sample.cards.back.box).filter(look => which.some(corner => look.corner === corner) && progress.photos[look.id]);
    return shown.length ? [{ photo: progress.photos[shown[0]!.id]!, place, found, wear, focus: shown[0]!.corner!.startsWith("top") ? "50% 22%" : "50% 78%", side: "back", at: shown[0]!.at, more: shown.slice(1).map(look => look.at) }] : [];
}
/**
 * Stands in for the AI reading a note. The app would write each request for that card and that note; this picks from
 * a few written ones, so any other wording gets the nearest. A note no photo could settle gets none.
 */
export function readSampleNote(sample: Sample, text: string, about: MintLook | null): MintLook[] {
    const says = (...words: string[]) => words.some(word => text.toLowerCase().includes(word)), id = (kind: string) => `${about?.id ?? "note"}-${kind}`;
    const holo = sample.looks.find(look => look.id === "holo") ?? { id: "holo", side: "front", at: { x: .5, y: .4 }, zoom: 2, place: "Holo", how: "", take: "", frame: "spot" } satisfies MintLook, here = about ?? holo;
    const ask = (kind: string, look: Partial<MintLook>): MintLook => ({ ...here, question: undefined, id: id(kind), frame: "spot", ...look });
    if (says("scratch", "line", "holo", "scuff", "hairline", "shine", "tilt", "light")) return [
        ask("sun", { ...holo, id: id("sun"), question: undefined, place: "From your note", ask: "Take one in bright sun", how: "Direct sun shows fine lines that indoor light hides.", take: "Tilt the card until the light runs across the holo. A few seconds in the sun is enough." }),
        ...says("scratch", "deep", "feel") ? [ask("zoom", { ...holo, id: id("zoom"), question: undefined, place: "From your note", ask: "Now one zoomed in", how: "Zooming in keeps your phone's shadow off the card.", take: "Hold the phone a little back, zoom in 2x or 3x, and fill the frame with the line." })] : []];
    if (says("dent", "bend", "crease", "bump", "ding", "press", "warp")) return [ask("side", { place: "From your note", ask: "Take one from the side", how: "A dent throws a shadow when the light comes from low down.", take: "Lay the card flat by a window and take the photo from a low angle." })];
    if (says("white", "corner", "edge", "chip", "nick", "dot", "speck", "spot", "mark", "stain", "rough", "print")) return [ask("zoom", { place: "From your note", ask: "Take one zoomed in", how: "Zooming in keeps your phone's shadow off the card.", take: "Hold the phone a little back, zoom in 2x or 3x, and fill the frame with that spot." })];
    return [];
}
/** The photo each request gets here. */
export function sampleShot(sample: Sample, look: MintLook) {
    if (sample.shots[look.id]) return sample.shots[look.id]!;
    const [from = "", kind] = look.id.split("-");
    return kind === "zoom" && from !== "holo" && sample.shots[from] || photo(`${sample.id}-${kind}`) || sample.front;
}
const NOTED: Record<string, [string, string]> = { sun: ["In bright sun", "No lines in the holo"], zoom: ["Zoomed in", "Print dots, not a scratch"], side: ["From the side", "Flat, no dent"] };
/** What the photos asked for after a note showed. */
const noted = (progress: MintProgress, shown = (_: MintLook) => true): MintFinding[] => Object.values(progress.followUps).flat().filter(shown).flatMap(look => progress.photos[look.id]
    ? [{ photo: progress.photos[look.id]!, place: NOTED[look.id.split("-").at(-1)!]![0], found: NOTED[look.id.split("-").at(-1)!]![1], wear: false }] : []);
const area = (name: GradeArea, severity: Areas[number]["severity"], note: string): Areas[number] => ({ area: name, severity, notes: [note] });

const raichuFirst: Grade = { psa: 8, cgc: 8.5, condition: "NM", conditionName: "Near Mint", summary: "The front is clean. The back looks a little light around the rim.", areas: [
    area("corners", "trace", "The back corners look a little light."), area("edges", "trace", "A thin light line around the back."),
    area("surface", "none-visible", "No marks on the holo."), area("centering", "trace", "Slightly wider on the right.")] };
/** What the AI saw. The page shows it as an 8, because a 9 has to be earned. */
const blastoiseFirst: Grade = { psa: 9, cgc: 9.5, condition: "NM", conditionName: "Near Mint", summary: "Clean corners, edges and holo in both photos.", areas: [
    area("corners", "none-visible", "All four look sharp."), area("edges", "none-visible", "No white along the borders."),
    area("surface", "none-visible", "No marks on the holo."), area("centering", "none-visible", "Even on all sides.")] };

const wartortleFirst: Grade = { ...blastoiseFirst, summary: "Clean front and back in both photos." };

const WHOLE = { x: 0, y: 0, width: 1, height: 1 };

export const SAMPLES: Sample[] = [{
    id: "raichu", label: "Raichu", name: "Raichu · 14/62 · Fossil", card: photo("raichu-card"), front: photo("raichu-front"), back: photo("raichu-back"),
    cards: { front: { src: photo("raichu-card"), box: { x: .193, y: .2, width: .657, height: .685 } }, back: { src: photo("raichu-back-card"), box: { x: .174, y: .126, width: .692, height: .728 } } }, first: raichuFirst,
    looks: [
        { id: "holo", side: "front", at: { x: .7, y: .45 }, zoom: 2.7, place: "Holo, by Raichu's tail", question: "Is there a scratch by the tail?", example: "A faint line that stays put when I tilt it", how: "Tilt the card slowly. A reflection slides along, a scratch stays put.",
            take: "Get close to the tail, and tilt the card until the glare moves off it.", frame: "spot" },
    ],
    shots: { ...cornerShots("raichu"), holo: photo("raichu-holo") }, blurryFirst: { look: "holo", photo: photo("raichu-holo-blurry") },
    finish(progress) {
        const { photos } = progress, white = corners(this, progress, ["top-right"], "Back, top right corner", "White around the corner and rim", true)
            .concat(corners(this, progress, ["bottom-right", "top-left"], "Two more back corners", "White on the tips", true));
        const findings: MintFinding[] = [...white, ...corners(this, progress, ["bottom-left"], "Back, bottom left corner", "Clean", false),
            ...photos.holo ? [{ photo: photos.holo, place: "Holo, by Raichu's tail", found: "Clean, no scratch", wear: false }] : [], ...noted(progress, look => look.side === "front")];
        return white.length ? { title: "Not mint", summary: "Up close, the back has more white than the first photos showed. Better to know before you pay to have it graded.", findings,
            grade: { ...raichuFirst, psa: 6, cgc: 6.5, condition: "LP", conditionName: "Lightly Played", summary: "White around the back holds it at a 6.", areas: [area("corners", "minor", "White on three back corners."), area("edges", "minor", "Thin white along the back edges."), ...raichuFirst.areas.slice(2)] } }
            : { title: "Your grade stays the same", summary: "What you added looks clean. The light rim on the back still holds it at an 8.", findings, grade: raichuFirst };
    },
}, {
    id: "blastoise", label: "Blastoise", name: "Blastoise · 2/102 · Base Set", card: photo("blastoise-card"), front: photo("blastoise-front"), back: photo("blastoise-back"),
    cards: { front: { src: photo("blastoise-card"), box: { x: .14, y: .129, width: .72, height: .742 } }, back: { src: photo("blastoise-back-card"), box: { x: .143, y: .111, width: .714, height: .776 } } }, first: blastoiseFirst,
    looks: [
        { id: "holo", side: "front", at: { x: .3, y: .33 }, zoom: 2.7, place: "Holo, left of Blastoise", question: "Do you see a thin line in the holo?", example: "A hairline that only shows in the light", how: "Tilt the card slowly. A reflection slides along, a line stays put.",
            take: "Get close to the left side of the holo, and tilt until the glare moves off it.", frame: "spot" },
        { id: "left", side: "front", at: { x: .5, y: .5 }, zoom: 1, place: "Lamp on the left", how: "Low light shows hairlines that flat light hides.", take: "Put one lamp low on the left and turn off the others.", frame: "card", lamp: true },
        { id: "right", side: "front", at: { x: .5, y: .5 }, zoom: 1, place: "Lamp on the right", how: "The same photo with the light from the other side.", take: "Leave the card where it is and move the lamp to the right.", frame: "card", lamp: true },
    ],
    shots: { ...cornerShots("blastoise"), holo: photo("blastoise-holo"), left: photo("blastoise-lamp-left"), right: photo("blastoise-lamp-right") },
    finish(progress) {
        const { photos } = progress;
        const top = mintTop(allLooks(this), progress), clean: Grade = { ...blastoiseFirst, condition: "M", conditionName: "Mint" };
        const findings = corners(this, progress, CORNERS, "Back corners", "Sharp, no white", false)
            .concat(([["holo", "Holo, left of Blastoise", "Clean, no line"], ["left", "Lamp on the left", "No hairlines"], ["right", "Lamp on the right", "No hairlines or dents"]] as const)
                .flatMap(([id, place, found]) => photos[id] ? [{ photo: photos[id], place, found, wear: false }] : []), noted(progress));
        return top === 10 ? { title: "It's mint", summary: "Every spot we checked is clean, under the lamp too.", findings, grade: { ...clean, psa: 10, cgc: 10, summary: "Clean corners, edges, holo and centering." } }
            : top === 9 ? { title: "It earned a 9", summary: "Every spot we checked is clean up close.", findings, grade: clean }
            : { title: "Your grade stays the same", summary: "What you added looks clean.", findings, grade: blastoiseFirst };
    },
}, {
    id: "wartortle", label: "Wartortle", name: "Wartortle · 171/165 · 151", card: photo("wartortle-card"), front: photo("wartortle-front"), back: photo("wartortle-back"), first: wartortleFirst,
    cards: { front: { src: photo("wartortle-card"), box: { x: .097, y: .066, width: .829, height: .868 } }, back: { src: photo("wartortle-back-card"), box: { x: .138, y: .061, width: .849, height: .879 } } },
    looks: [], shots: cornerShots("wartortle"),
    finish(progress) {
        const nick = corners(this, progress, ["bottom-left"], "Back, bottom left corner", "A small white nick", true);
        const findings = nick.concat(corners(this, progress, ["top-left", "top-right", "bottom-right"], nick.length ? "The other back corners" : "Back corners", "Sharp, no white", false), noted(progress));
        return nick.length ? { title: "It stays at 8", summary: "One small white nick on a back corner keeps it from a 9.", findings,
            grade: { ...wartortleFirst, psa: 8, cgc: 8.5, areas: [area("corners", "trace", "A small nick on the back, bottom left."), ...wartortleFirst.areas.slice(1)] } }
            : { title: "Your grade stays the same", summary: "What you added looks clean.", findings, grade: wartortleFirst };
    },
}, {
    id: "ninetales", label: "Ninetales", name: "Ninetales · 12/102 · Base Set", card: photo("ninetales-card"), front: photo("ninetales-card"), back: photo("ninetales-card"),
    cards: { front: { src: photo("ninetales-card"), box: WHOLE }, back: { src: photo("ninetales-back-card"), box: WHOLE } }, looks: [], shots: {},
    first: { psa: 6, cgc: 6.5, condition: "LP", conditionName: "Lightly Played", summary: "Wear along the back edges holds it at a 6.", areas: [
        area("edges", "minor", "White along the right edge of the back."), area("corners", "minor", "Two back corners are lightly worn."),
        area("surface", "trace", "A faint mark in the holo."), area("centering", "none-visible", "Even on all sides.")] },
    finish: () => { throw new Error("Ninetales has no closer look."); },
}];
