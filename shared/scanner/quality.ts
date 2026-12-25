// Free, instant photo checks that run on the phone before anything is sent: light,
// sharpness, glare and framing, plus the tilt photo's "did the shine move" check.
// They only catch photos that are clearly unusable or worth a retake; the server's
// grader makes every condition call. Pure math on a small grey frame, so the same code
// runs in the browser, in the Android WebView and in tests.

import { isBackCorner, isHardHolder, isLamp, type Holder, type ShotKind } from "./capture-plan.ts";

/** Bumped whenever a threshold or rule changes, so a bundle says which checks passed it. */
export const CHECK_VERSION = "scanner-quality-3";

/** The client draws each photo's guide area into a frame this long on its long side before checking it. */
export const ANALYSIS_LONG_SIDE = 192;

/** Grey levels (0–255), row by row. */
export interface LumaFrame { data: Float32Array; width: number; height: number }

export const SCAN_ISSUES = [
    "too-dark", "too-bright", "blurry", "glare", "glare-on-holder",
    "off-frame", "partly-off-frame", "corner-missing", "label-unreadable", "no-shine", "shine-unchanged",
] as const;
export type ScanIssue = typeof SCAN_ISSUES[number];
export type Verdict = "good" | "warn" | "retake";

export const SCAN_ISSUE_TEXT: Record<ScanIssue, string> = {
    "too-dark": "Too dark. Move to brighter, even light.",
    "too-bright": "Too bright. Move out of direct light.",
    blurry: "Blurry. Hold steady, or move back a little so it can focus.",
    glare: "Glare on the card. Tilt it away from the light.",
    "glare-on-holder": "Glare on the plastic. Tilt the phone a little so the light slides off.",
    "off-frame": "The card isn't in the guide. Fill the guide with the card.",
    "partly-off-frame": "Show all four corners against a plain, contrasting background.",
    "corner-missing": "Show both edges of the requested corner against a plain background.",
    "label-unreadable": "The label isn't sharp enough to read. Move closer and hold steady.",
    "no-shine": "No shine on the foil yet. Tilt the card toward a light.",
    "shine-unchanged": "This looks like the front photo. Tilt the card until the shine moves.",
};

/** What to do about an issue. A lamp photo is lit by one low lamp on purpose, so its light is fixed by moving the lamp. */
export const issueText = (kind: ShotKind, issue: ScanIssue) => isLamp(kind) && issue === "too-dark" ? "Too dark. Bring the lamp a little closer."
    : isLamp(kind) && issue === "too-bright" ? "Too bright. Move the lamp back a little." : SCAN_ISSUE_TEXT[issue];

export interface QualityMetrics {
    /** Mean grey level of the checked area. */
    brightness: number;
    /** Laplacian variance of the checked area: higher is sharper. */
    sharpness: number;
    /** Share of the area that is blown out (near white). */
    glareShare: number;
    /** The worst 1/16 tile's blown-out share: one bright reflection on a corner shows here before it moves the average. */
    glareHotspot: number;
    /** Guide edges with a sharp step in brightness on them (0–4), or null where framing isn't checked. */
    sidesFound: number | null;
    /** Tilt only: share of bright highlights, and how far the picture moved from the front photo. */
    shineShare: number | null;
    shineChange: number | null;
}

export interface QualityReport { verdict: Verdict; issues: ScanIssue[]; warnings: ScanIssue[]; metrics: QualityMetrics; checkVersion: string }

export interface ShotContext {
    kind: ShotKind;
    holder: Holder;
    /** Where the guide's edges sit in the frame, as a share of each side (the crop pads around the guide). */
    inset?: number;
    /** Tilt only: the front photo, drawn at the same size, to see that the light moved. */
    reference?: LumaFrame | null;
    /** False for a photo picked from the library, where nothing says where the guide was. Defaults to true. */
    checkFraming?: boolean;
}

/** The crop's padding around the guide, matching photo-capture's videoCrop (6% on each side). */
export const DEFAULT_INSET = 0.06 / 1.12;

const LIMITS = {
    // One lamp in a dark room lights a card less than daylight does.
    dark: 45, lampDark: 25, bright: 228,
    sharp: 40, labelSharp: 70, cornerSharp: 30,
    clip: 250, glareWarn: 0.015, glareRetake: 0.06, holderGlareRetake: 0.14, hotspotRetake: 0.5,
    shine: 235, shineMin: 0.004, shineMax: 0.4, shineMove: 6,
    edgeStep: 22, sideShare: 0.55,
} as const;

/** Grey levels from RGBA pixels (as getImageData gives them), Rec. 709 weights. */
export function toLuma(rgba: ArrayLike<number>, width: number, height: number): LumaFrame {
    const data = new Float32Array(width * height);
    for (let index = 0; index < data.length; index++) data[index] = 0.2126 * rgba[index * 4]! + 0.7152 * rgba[index * 4 + 1]! + 0.0722 * rgba[index * 4 + 2]!;
    return { data, width, height };
}

/** The analysis size for a photo of this shape: long side ANALYSIS_LONG_SIDE, short side in proportion. */
export function analysisSize(width: number, height: number): { width: number; height: number } {
    const scale = ANALYSIS_LONG_SIDE / Math.max(width, height, 1);
    return { width: Math.max(8, Math.round(width * scale)), height: Math.max(8, Math.round(height * scale)) };
}

interface Region { x0: number; y0: number; x1: number; y1: number }
const pixelRegion = (frame: LumaFrame, share: Region) => ({
    x0: Math.max(1, Math.round(frame.width * share.x0)), y0: Math.max(1, Math.round(frame.height * share.y0)),
    x1: Math.min(frame.width - 1, Math.round(frame.width * share.x1)), y1: Math.min(frame.height - 1, Math.round(frame.height * share.y1)),
});

function stats(frame: LumaFrame, share: Region) {
    const { data, width } = frame, r = pixelRegion(frame, share);
    let sum = 0, clipped = 0, shine = 0, count = 0, lapSum = 0, lapSquares = 0;
    for (let y = r.y0; y < r.y1; y++) for (let x = r.x0; x < r.x1; x++) {
        const at = y * width + x, value = data[at]!;
        sum += value; count++;
        if (value >= LIMITS.clip) clipped++;
        if (value >= LIMITS.shine) shine++;
        const laplacian = 4 * value - data[at - 1]! - data[at + 1]! - data[at - width]! - data[at + width]!;
        lapSum += laplacian; lapSquares += laplacian * laplacian;
    }
    if (!count) return { brightness: 0, sharpness: 0, glareShare: 0, shineShare: 0 };
    return { brightness: sum / count, sharpness: lapSquares / count - (lapSum / count) ** 2, glareShare: clipped / count, shineShare: shine / count };
}

/** The highest blown-out share among a 4 × 4 grid of tiles over the region. */
function hotspot(frame: LumaFrame, share: Region): number {
    let worst = 0;
    const w = (share.x1 - share.x0) / 4, h = (share.y1 - share.y0) / 4;
    for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) {
        const r = pixelRegion(frame, { x0: share.x0 + col * w, y0: share.y0 + row * h, x1: share.x0 + (col + 1) * w, y1: share.y0 + (row + 1) * h });
        let clipped = 0, count = 0;
        for (let y = r.y0; y < r.y1; y++) for (let x = r.x0; x < r.x1; x++) { count++; if (frame.data[y * frame.width + x]! >= LIMITS.clip) clipped++; }
        if (count) worst = Math.max(worst, clipped / count);
    }
    return worst;
}

/** How many of the guide's four edges have the card's edge on them: a sharp step in brightness found
 * along most of each side, within a band either side of where the guide says it should be. */
export function sidesOnGuide(frame: LumaFrame, inset: number, reachShare = 0.09): number {
    const { data, width, height } = frame;
    const at = (x: number, y: number) => data[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))]!;
    function side(horizontal: boolean, edge: number): boolean {
        const length = horizontal ? width : height, across = horizontal ? height : width, reach = Math.max(3, Math.round(across * reachShare));
        let found = 0, tried = 0;
        for (let along = Math.round(length * 0.15); along < length * 0.85; along += 2) {
            tried++;
            let best = 0;
            for (let offset = -reach; offset <= reach; offset++) {
                const p = edge + offset;
                const step = horizontal ? Math.abs(at(along, p + 1) - at(along, p - 1)) : Math.abs(at(p + 1, along) - at(p - 1, along));
                if (step > best) best = step;
            }
            if (best >= LIMITS.edgeStep) found++;
        }
        return tried > 0 && found / tried >= LIMITS.sideShare;
    }
    const top = Math.round(height * inset), bottom = Math.round(height * (1 - inset)) - 1;
    const left = Math.round(width * inset), right = Math.round(width * (1 - inset)) - 1;
    return [side(true, top), side(true, bottom), side(false, left), side(false, right)].filter(Boolean).length;
}

/** Mean absolute difference between two frames of the same size, over a region. Null if the sizes differ. */
export function frameChange(a: LumaFrame, b: LumaFrame, share: Region = { x0: 0, y0: 0, x1: 1, y1: 1 }): number | null {
    if (a.width !== b.width || a.height !== b.height) return null;
    const r = pixelRegion(a, share);
    let sum = 0, count = 0;
    for (let y = r.y0; y < r.y1; y++) for (let x = r.x0; x < r.x1; x++) { sum += Math.abs(a.data[y * a.width + x]! - b.data[y * b.width + x]!); count++; }
    return count ? sum / count : 0;
}

const isCorner = (kind: ShotKind) => kind.startsWith("corner-") || isBackCorner(kind);

/** RMS change in the central artwork after removing a linear exposure
 * change. A new exposure of the same texture is not a new card face.
 * Incomparable sizes require a manual shutter. */
export function faceChange(a: LumaFrame, b: LumaFrame): number | null {
    if (a.width !== b.width || a.height !== b.height) return null;
    const r = pixelRegion(a, { x0: 0.12, y0: 0.12, x1: 0.88, y1: 0.88 });
    let n = 0, x = 0, y = 0, xx = 0, yy = 0, xy = 0;
    for (let row = r.y0; row < r.y1; row++) for (let col = r.x0; col < r.x1; col++) {
        const i = row * a.width + col, u = a.data[i]!, v = b.data[i]!;
        n++; x += u; y += v; xx += u * u; yy += v * v; xy += u * v;
    }
    if (!n) return null;
    const variance = xx - x * x / n;
    const covariance = xy - x * y / n;
    if (variance <= 0) return null;
    return Math.sqrt(Math.max(0, (yy - y * y / n - covariance ** 2 / variance) / n));
}

// Search each corner in local coordinates, with both axes pointing into
// the card. Require two sustained boundaries ending at the same place.
// This is an advisory framing check, never a finding about card wear.
function cornerInFrame(frame: LumaFrame, right: boolean, bottom: boolean, close: boolean, inset: number) {
    const { width, height, data } = frame;
    if (Math.min(width, height) < 32) return false;
    const at = (x: number, y: number) => data[(bottom ? height - 1 - y : y) * width + (right ? width - 1 - x : x)]!;
    // The close-up bracket starts 22% from the side and 22–32% from
    // the end. Full views have much less padding around the guide.
    const start = close ? 0.08 : 0;
    const end = close ? 0.45 : inset + 0.09;
    const radius = Math.max(2, Math.round(Math.min(width, height) * (close ? 0.045 : 0.02)));
    function boundary(x: number, y: number, horizontal: boolean) {
        const length = Math.round((horizontal ? width : height) * (close ? 0.38 : 0.16));
        const sample = (along: number, across: number) =>
            horizontal ? at(x + along, y + across) : at(x + across, y + along);
        let positive = 0, negative = 0, count = 0, texture = 0;
        for (let d = radius * 2; d <= length; d++) {
            const outside = sample(d, -radius);
            const delta = sample(d, radius) - outside;
            // Detail continuing outside an apparent edge could be printed
            // artwork. Prompt for a plain background instead of auto-taking it.
            if (Math.abs(outside - sample(d - 2, -radius)) > 12) texture++;
            if (delta >= LIMITS.edgeStep) positive++;
            if (delta <= -LIMITS.edgeStep) negative++;
            count++;
        }
        // Repeating bars continue past the apparent corner.
        return count > 0 && texture <= count * .25 && Math.max(positive, negative) >= count * 0.8 &&
            Math.abs(sample(-radius, radius) - sample(-radius, -radius)) < LIMITS.edgeStep;
    }
    for (let y = Math.max(radius, Math.floor(height * start)); y <= height * end; y += radius) {
        for (let x = Math.max(radius, Math.floor(width * start)); x <= width * end; x += radius) {
            if (boundary(x, y, true) && boundary(x, y, false)) return true;
        }
    }
    return false;
}

/** Checks one photo for its step. Blocking problems make it a retake; the rest are warnings the person may send anyway. */
export function assessShot(frame: LumaFrame, context: ShotContext): QualityReport {
    const { kind, holder } = context, inset = context.inset ?? DEFAULT_INSET;
    const plastic = holder !== "none";
    // Measure inside the guide, where the card (or label) is. A corner close-up fills the whole frame.
    const inside: Region = isCorner(kind) ? { x0: 0.08, y0: 0.08, x1: 0.92, y1: 0.92 } : { x0: inset + 0.02, y0: inset + 0.02, x1: 1 - inset - 0.02, y1: 1 - inset - 0.02 };
    const measured = stats(frame, inside);
    const metrics: QualityMetrics = {
        brightness: round(measured.brightness), sharpness: round(measured.sharpness), glareShare: round(measured.glareShare, 4),
        glareHotspot: round(hotspot(frame, inside), 4), sidesFound: null, shineShare: null, shineChange: null,
    };
    const retake: ScanIssue[] = [], warn: ScanIssue[] = [];

    if (metrics.brightness < (isLamp(kind) ? LIMITS.lampDark : LIMITS.dark)) retake.push("too-dark");
    else if (metrics.brightness > LIMITS.bright) warn.push("too-bright");

    const sharpNeeded = kind === "slab-label" ? LIMITS.labelSharp : isCorner(kind) ? LIMITS.cornerSharp : LIMITS.sharp;
    // A dark frame's texture is too faint to judge focus; "too dark" already says what to fix.
    if (!retake.includes("too-dark") && metrics.sharpness < sharpNeeded) retake.push(kind === "slab-label" ? "label-unreadable" : "blurry");

    if (kind === "tilt") {
        // Here the shine is the point: it shows scratches and print lines in the foil.
        metrics.shineShare = round(measured.shineShare, 4);
        if (metrics.shineShare < LIMITS.shineMin) retake.push("no-shine");
        else if (metrics.shineShare > LIMITS.shineMax) warn.push("too-bright");
        const change = context.reference ? frameChange(frame, context.reference, inside) : null;
        metrics.shineChange = change === null ? null : round(change);
        if (change !== null && change < LIMITS.shineMove) retake.push("shine-unchanged");
    } else if (!isLamp(kind)) { // A side lamp is meant to shine across the card.
        // Plastic throws its own reflections; they rarely hide the card, so they only warn unless they cover a lot of it.
        const glareIssue: ScanIssue = plastic ? "glare-on-holder" : "glare";
        const glareRetake = plastic ? LIMITS.holderGlareRetake : LIMITS.glareRetake;
        if (metrics.glareShare > glareRetake || (!plastic && metrics.glareHotspot > LIMITS.hotspotRetake)) retake.push(glareIssue);
        else if (metrics.glareShare > LIMITS.glareWarn || metrics.glareHotspot > LIMITS.hotspotRetake / 2) warn.push(glareIssue);
    }

    if (isCorner(kind)) {
        if (!cornerInFrame(frame, kind.endsWith("-right"), kind.includes("-bottom-"), true, inset))
            warn.push("corner-missing");
    } else if (context.checkFraming !== false) {
        // A hard holder's own edge sits just outside the card, so look a little wider for the card's.
        metrics.sidesFound = sidesOnGuide(frame, inset, isHardHolder(holder) || holder === "slab" ? 0.13 : 0.09);
        const framingMatters = kind !== "tilt";
        if (metrics.sidesFound <= 2) (framingMatters ? retake : warn).push("off-frame");
        else if (metrics.sidesFound === 3 || (kind === "front" || kind === "back") &&
            [false, true].some(right => [false, true].some(bottom => !cornerInFrame(frame, right, bottom, false, inset))))
            warn.push("partly-off-frame");
    }

    const verdict: Verdict = retake.length ? "retake" : warn.length ? "warn" : "good";
    return { verdict, issues: retake, warnings: warn, metrics, checkVersion: CHECK_VERSION };
}

/** The one line to show for a report: the first blocking problem, else the first warning, else null. */
export function headline(report: Pick<QualityReport, "issues" | "warnings">): string | null {
    const first = report.issues[0] ?? report.warnings[0];
    return first ? SCAN_ISSUE_TEXT[first] : null;
}

function round(value: number, places = 2) { const f = 10 ** places; return Math.round(value * f) / f; }
