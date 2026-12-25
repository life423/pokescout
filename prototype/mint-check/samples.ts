// Sample cards for the prototype. The grades, questions and findings are written by hand: no AI is called.
import type { MintLook, MintProgress } from "../../shared/mint-check.ts";
import type { GradeArea, PhotoGradeResult } from "../../shared/photo-grade.ts";
import type { MintFinding } from "../../client/src/components/grade/mint/MintFindings.tsx";

const files = import.meta.glob<string>("./photos/*.jpg", { eager: true, query: "?inline", import: "default" });
export const photo = (name: string) => files[`./photos/${name}.jpg`] ?? "";

type Areas = PhotoGradeResult["areas"];
export interface Grade { psa: number; cgc: number; condition: string; conditionName: string; summary: string; areas: Areas }
export interface Sample {
    id: string; label: string; name: string; card: string; front: string; back: string; first: Grade; looks: MintLook[];
    /** The close-up each look gives here, and one that comes out blurry the first time. */
    shots: Record<string, string>; blurryFirst?: { look: string; photo: string };
    finish: (progress: MintProgress) => { grade: Grade; title: string; summary: string; findings: MintFinding[] };
}
const area = (name: GradeArea, severity: Areas[number]["severity"], note: string): Areas[number] => ({ area: name, severity, notes: [note] });

const raichuFirst: Grade = { psa: 8, cgc: 8.5, condition: "NM", conditionName: "Near Mint", summary: "Sharp for its age, with a tiny flaw at one corner.", areas: [
    area("corners", "trace", "One back corner looks a little light in the photo."), area("edges", "none-visible", "Clean on both sides."),
    area("surface", "none-visible", "No marks on the holo."), area("centering", "trace", "Slightly wider on the right.")] };
const blastoiseFirst: Grade = { psa: 9, cgc: 9.5, condition: "NM", conditionName: "Near Mint", summary: "Clean corners, edges and holo. A 10 needs the two lamp photos.", areas: [
    area("corners", "none-visible", "All four look sharp."), area("edges", "none-visible", "No white along the borders."),
    area("surface", "none-visible", "No marks on the holo."), area("centering", "none-visible", "Even on all sides.")] };

export const SAMPLES: Sample[] = [{
    id: "raichu", label: "Raichu", name: "Raichu · 14/62 · Fossil", card: photo("raichu-card"), front: photo("raichu-front"), back: photo("raichu-back"), first: raichuFirst,
    looks: [
        { id: "low", side: "back", at: { x: .855, y: .83 }, zoom: 3.4, place: "Back, bottom right corner", question: "Do you see white on this corner?", how: "Hold the back under a bright light and follow the blue border around the corner.",
            take: "Turn the card over and get close, until the corner fills the frame.", frame: "corner", corner: "bottom-right" },
        { id: "high", side: "back", at: { x: .84, y: .15 }, zoom: 3.4, place: "Back, top right corner", question: "Any white along this edge?", how: "Even a thin line counts.",
            take: "Same distance as the last one, with the top right corner in the frame.", frame: "corner", corner: "top-right" },
        { id: "holo", side: "front", at: { x: .7, y: .45 }, zoom: 2.7, place: "Holo, by Raichu's tail", question: "Is there a scratch by the tail?", how: "Tilt the card slowly. A reflection slides along, a scratch stays put.",
            take: "Get close to the tail, and tilt the card until the glare moves off it.", frame: "spot" },
    ],
    shots: { low: photo("raichu-corner-low"), high: photo("raichu-corner-high"), holo: photo("raichu-holo") }, blurryFirst: { look: "holo", photo: photo("raichu-holo-blurry") },
    finish: ({ photos }) => {
        const worn = !!(photos.low || photos.high);
        const findings: MintFinding[] = [
            ...photos.low ? [{ photo: photos.low, place: "Back, bottom right corner", found: "White around the corner", wear: true, focus: "50% 78%" }] : [],
            ...photos.high ? [{ photo: photos.high, place: "Back, top right corner", found: "Light wear on the rim", wear: !photos.low, focus: "50% 12%" }] : [],
            ...photos.holo ? [{ photo: photos.holo, place: "Holo, by Raichu's tail", found: "Clean, no scratch", wear: false }] : []];
        return worn ? { title: "Near mint, not mint", summary: "The close-ups show wear the first photos hid. Better to know before you pay to have it graded.", findings,
            grade: { ...raichuFirst, psa: 7, cgc: 7.5, summary: "Light wear on the back corners holds it at a 7.", areas: [area("corners", "minor", "White on two back corners."), ...raichuFirst.areas.slice(1)] } }
            : { title: "Your grade stays the same", summary: "The close-up looks clean. The light corner on the back still holds it at an 8.", findings, grade: raichuFirst };
    },
}, {
    id: "blastoise", label: "Blastoise", name: "Blastoise · 2/102 · Base Set", card: photo("blastoise-card"), front: photo("blastoise-front"), back: photo("blastoise-front"), first: blastoiseFirst,
    looks: [
        { id: "corner", side: "front", at: { x: .845, y: .145 }, zoom: 3.2, place: "Front, top right corner", question: "Does this corner look soft or white?", how: "Compare it with the other three. They should all look the same.",
            take: "Get close, until the corner fills the frame.", frame: "corner", corner: "top-right" },
        { id: "holo", side: "front", at: { x: .3, y: .33 }, zoom: 2.7, place: "Holo, left of Blastoise", question: "Do you see a thin line in the holo?", how: "Tilt the card slowly. A reflection slides along, a line stays put.",
            take: "Get close to the left side of the holo, and tilt until the glare moves off it.", frame: "spot" },
        { id: "left", side: "front", at: { x: .5, y: .5 }, zoom: 1, place: "Lamp on the left", how: "Low light shows hairlines that flat light hides.", take: "Put one lamp low on the left and turn off the others.", frame: "card" },
        { id: "right", side: "front", at: { x: .5, y: .5 }, zoom: 1, place: "Lamp on the right", how: "The same photo with the light from the other side.", take: "Leave the card where it is and move the lamp to the right.", frame: "card" },
    ],
    shots: { corner: photo("blastoise-corner"), holo: photo("blastoise-holo"), left: photo("blastoise-lamp-left"), right: photo("blastoise-lamp-right") },
    finish: ({ photos }) => {
        const mint = !!(photos.left && photos.right);
        const findings = ([["corner", "Front, top right corner", "Sharp, no white"], ["holo", "Holo, left of Blastoise", "Clean, no line"], ["left", "Lamp on the left", "No hairlines"], ["right", "Lamp on the right", "No hairlines or dents"]] as const)
            .flatMap(([id, place, found]) => photos[id] ? [{ photo: photos[id], place, found, wear: false }] : []);
        return mint ? { title: "It's mint", summary: "Every spot we checked is clean, under the lamp too.", findings, grade: { ...blastoiseFirst, psa: 10, cgc: 10, condition: "M", conditionName: "Mint", summary: "Clean corners, edges, holo and centering." } }
            : { title: "Your grade stays the same", summary: "What you added looks clean. A 10 also needs both lamp photos.", findings, grade: blastoiseFirst };
    },
}, {
    id: "ninetales", label: "Ninetales", name: "Ninetales · 12/102 · Base Set", card: photo("ninetales-card"), front: photo("ninetales-card"), back: photo("ninetales-card"), looks: [], shots: {},
    first: { psa: 6, cgc: 6.5, condition: "LP", conditionName: "Lightly Played", summary: "Wear along the back edges holds it at a 6.", areas: [
        area("edges", "minor", "White along the right edge of the back."), area("corners", "minor", "Two back corners are lightly worn."),
        area("surface", "trace", "A faint mark in the holo."), area("centering", "none-visible", "Even on all sides.")] },
    finish: () => { throw new Error("Ninetales has no closer look."); },
}];
