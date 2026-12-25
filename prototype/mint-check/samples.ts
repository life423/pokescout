// Sample cards for the prototype. The grades, questions and findings are written by hand: no AI is called.
import type { MintLook, MintProgress } from "../../shared/mint-check.ts";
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
/**
 * Stands in for the AI reading a note. The app would write each request for that card and that note; this picks from
 * a few written ones, so any other wording gets the nearest. A note no photo could settle gets none.
 */
export function readSampleNote(sample: Sample, text: string, about: MintLook | null): MintLook[] {
    const says = (...words: string[]) => words.some(word => text.toLowerCase().includes(word)), id = (kind: string) => `${about?.id ?? "note"}-${kind}`;
    const holo = sample.looks.find(look => look.id === "holo")!, here = about ?? holo;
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
    const [from = "", kind] = look.id.split("-");
    if (!kind) return sample.shots[look.id]!;
    return kind === "zoom" && from !== "holo" && sample.shots[from] || photo(`${sample.id}-${kind}`);
}
const NOTED: Record<string, [string, string]> = { sun: ["In bright sun", "No lines in the holo"], zoom: ["Zoomed in", "Print dots, not a scratch"], side: ["From the side", "Flat, no dent"] };
/** What the photos asked for after a note showed. */
const noted = (progress: MintProgress, shown = (_: MintLook) => true): MintFinding[] => Object.values(progress.followUps).flat().filter(shown).flatMap(look => progress.photos[look.id]
    ? [{ photo: progress.photos[look.id]!, place: NOTED[look.id.split("-").at(-1)!]![0], found: NOTED[look.id.split("-").at(-1)!]![1], wear: false }] : []);
const area = (name: GradeArea, severity: Areas[number]["severity"], note: string): Areas[number] => ({ area: name, severity, notes: [note] });

const raichuFirst: Grade = { psa: 8, cgc: 8.5, condition: "NM", conditionName: "Near Mint", summary: "The front is clean. The back looks a little light around the rim.", areas: [
    area("corners", "trace", "The back corners look a little light."), area("edges", "trace", "A thin light line around the back."),
    area("surface", "none-visible", "No marks on the holo."), area("centering", "trace", "Slightly wider on the right.")] };
const blastoiseFirst: Grade = { psa: 9, cgc: 9.5, condition: "NM", conditionName: "Near Mint", summary: "Clean corners, edges and holo. A 10 needs the two lamp photos.", areas: [
    area("corners", "none-visible", "All four look sharp."), area("edges", "none-visible", "No white along the borders."),
    area("surface", "none-visible", "No marks on the holo."), area("centering", "none-visible", "Even on all sides.")] };

const WHOLE = { x: 0, y: 0, width: 1, height: 1 };

export const SAMPLES: Sample[] = [{
    id: "raichu", label: "Raichu", name: "Raichu · 14/62 · Fossil", card: photo("raichu-card"), front: photo("raichu-front"), back: photo("raichu-back"),
    cards: { front: { src: photo("raichu-card"), box: { x: .193, y: .2, width: .657, height: .685 } }, back: { src: photo("raichu-back-card"), box: { x: .174, y: .126, width: .692, height: .728 } } }, first: raichuFirst,
    looks: [
        { id: "low", side: "back", at: { x: .855, y: .83 }, zoom: 3.4, place: "Back, bottom right corner", question: "Do you see white on this corner?", example: "A small white dot, right on the corner", how: "Hold the back under a bright light and follow the blue border around the corner.",
            take: "Turn the card over and get close, until the corner fills the frame.", frame: "corner", corner: "bottom-right" },
        { id: "high", side: "back", at: { x: .84, y: .15 }, zoom: 3.4, place: "Back, top right corner", question: "Any white along this edge?", example: "A thin white line near the top", how: "Even a thin line counts.",
            take: "Same distance as the last one, with the top right corner in the frame.", frame: "corner", corner: "top-right" },
        { id: "holo", side: "front", at: { x: .7, y: .45 }, zoom: 2.7, place: "Holo, by Raichu's tail", question: "Is there a scratch by the tail?", example: "A faint line that stays put when I tilt it", how: "Tilt the card slowly. A reflection slides along, a scratch stays put.",
            take: "Get close to the tail, and tilt the card until the glare moves off it.", frame: "spot" },
    ],
    shots: { low: photo("raichu-corner-low"), high: photo("raichu-corner-high"), holo: photo("raichu-holo") }, blurryFirst: { look: "holo", photo: photo("raichu-holo-blurry") },
    finish: progress => {
        const { photos } = progress, low = photos.low ?? photos["low-zoom"], high = photos.high ?? photos["high-zoom"];
        const worn = !!(low || high);
        const findings: MintFinding[] = [
            ...low ? [{ photo: low, place: "Back, bottom right corner", found: "White around the corner", wear: true, focus: "50% 78%" }] : [],
            ...high ? [{ photo: high, place: "Back, top right corner", found: "White around the corner and rim", wear: true, focus: "50% 12%" }] : [],
            ...photos.holo ? [{ photo: photos.holo, place: "Holo, by Raichu's tail", found: "Clean, no scratch", wear: false }] : [], ...noted(progress, look => look.side === "front")];
        return worn ? { title: "Not mint", summary: "Up close, the back has more white than the first photos showed. Better to know before you pay to have it graded.", findings,
            grade: { ...raichuFirst, psa: 6, cgc: 6.5, condition: "LP", conditionName: "Lightly Played", summary: "White around the back holds it at a 6.", areas: [area("corners", "minor", "White on the back corners."), area("edges", "minor", "Thin white along the back edges."), ...raichuFirst.areas.slice(2)] } }
            : { title: "Your grade stays the same", summary: "The close-up looks clean. The light rim on the back still holds it at an 8.", findings, grade: raichuFirst };
    },
}, {
    id: "blastoise", label: "Blastoise", name: "Blastoise · 2/102 · Base Set", card: photo("blastoise-card"), front: photo("blastoise-front"), back: photo("blastoise-front"),
    cards: { front: { src: photo("blastoise-card"), box: { x: .14, y: .129, width: .72, height: .742 } }, back: { src: photo("blastoise-back-card"), box: WHOLE } }, first: blastoiseFirst,
    looks: [
        { id: "corner", side: "front", at: { x: .845, y: .145 }, zoom: 3.2, place: "Front, top right corner", question: "Does this corner look soft or white?", example: "A little rounder than the others", how: "Compare it with the other three. They should all look the same.",
            take: "Get close, until the corner fills the frame.", frame: "corner", corner: "top-right" },
        { id: "holo", side: "front", at: { x: .3, y: .33 }, zoom: 2.7, place: "Holo, left of Blastoise", question: "Do you see a thin line in the holo?", example: "A hairline that only shows in the light", how: "Tilt the card slowly. A reflection slides along, a line stays put.",
            take: "Get close to the left side of the holo, and tilt until the glare moves off it.", frame: "spot" },
        { id: "left", side: "front", at: { x: .5, y: .5 }, zoom: 1, place: "Lamp on the left", how: "Low light shows hairlines that flat light hides.", take: "Put one lamp low on the left and turn off the others.", frame: "card" },
        { id: "right", side: "front", at: { x: .5, y: .5 }, zoom: 1, place: "Lamp on the right", how: "The same photo with the light from the other side.", take: "Leave the card where it is and move the lamp to the right.", frame: "card" },
    ],
    shots: { corner: photo("blastoise-corner"), holo: photo("blastoise-holo"), left: photo("blastoise-lamp-left"), right: photo("blastoise-lamp-right") },
    finish: progress => {
        const { photos } = progress;
        const mint = !!(photos.left && photos.right);
        const findings = ([["corner", "Front, top right corner", "Sharp, no white"], ["holo", "Holo, left of Blastoise", "Clean, no line"], ["left", "Lamp on the left", "No hairlines"], ["right", "Lamp on the right", "No hairlines or dents"]] as const)
            .flatMap(([id, place, found]) => photos[id] ? [{ photo: photos[id], place, found, wear: false }] : []).concat(noted(progress));
        return mint ? { title: "It's mint", summary: "Every spot we checked is clean, under the lamp too.", findings, grade: { ...blastoiseFirst, psa: 10, cgc: 10, condition: "M", conditionName: "Mint", summary: "Clean corners, edges, holo and centering." } }
            : { title: "Your grade stays the same", summary: "What you added looks clean. A 10 also needs both lamp photos.", findings, grade: blastoiseFirst };
    },
}, {
    id: "ninetales", label: "Ninetales", name: "Ninetales · 12/102 · Base Set", card: photo("ninetales-card"), front: photo("ninetales-card"), back: photo("ninetales-card"),
    cards: { front: { src: photo("ninetales-card"), box: WHOLE }, back: { src: photo("ninetales-back-card"), box: WHOLE } }, looks: [], shots: {},
    first: { psa: 6, cgc: 6.5, condition: "LP", conditionName: "Lightly Played", summary: "Wear along the back edges holds it at a 6.", areas: [
        area("edges", "minor", "White along the right edge of the back."), area("corners", "minor", "Two back corners are lightly worn."),
        area("surface", "trace", "A faint mark in the holo."), area("centering", "none-visible", "Even on all sides.")] },
    finish: () => { throw new Error("Ninetales has no closer look."); },
}];
