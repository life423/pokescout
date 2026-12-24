// The capture bundle: everything the guided camera hands over when the person taps Send.
// Photos plus what each one is (angle, holder, slab), and the on-phone checks each passed.
// The client builds it with no network calls; the server's identity and grading services
// read it. validateCaptureBundle is the trust boundary: run it on anything that arrives.

import { capturePlan, HOLDERS, isLamp, SHOT_KINDS, throughHolder, type Holder, type ShotKind } from "./capture-plan.ts";
import { CHECK_VERSION, SCAN_ISSUES, type QualityReport, type ScanIssue } from "./quality.ts";

export const CAPTURE_BUNDLE_VERSION = 1;
/** The longest side of each photo, matching the existing grader's input size. */
export const MAX_PHOTO_SIDE = 1600;
/** A 1600 px JPEG at quality 0.88 is well under this; anything larger isn't one of ours. */
export const MAX_PHOTO_DATA_URL_LENGTH = 4_000_000;
export const IMAGE_TYPES = ["image/jpeg", "image/webp"] as const;
export type ImageType = typeof IMAGE_TYPES[number];

/** The person's own notes for the grader: what the photos miss, or a question to answer. */
export const MAX_NOTES_LENGTH = 500;

export const GRADERS = ["PSA", "CGC", "BGS", "SGC", "TAG", "other"] as const;
export type Grader = typeof GRADERS[number];

export interface ShotImage { type: ImageType; width: number; height: number; dataUrl: string }

/** Only the requested angle and local cautions travel with each Grade image.
 * Device, timestamps, retake count and the local "good" verdict stay out. */
export interface CaptureHint { kind: ShotKind | "close-up"; issues: ScanIssue[] }
export function captureHint({ kind, quality, unassigned }: CapturedShot): CaptureHint {
    return { kind: unassigned ? "close-up" : kind, issues: [...new Set([...quality.issues, ...quality.warnings])] };
}

export function parseCaptureHints(value: unknown, count: number): CaptureHint[] | null {
    if (!Array.isArray(value) || value.length !== count) return null;
    const seen = new Set<ShotKind>(), result: CaptureHint[] = [];
    for (const [index, entry] of value.entries()) {
        if (!isObject(entry) || entry.kind !== "close-up" && (!oneOf(SHOT_KINDS, entry.kind) || seen.has(entry.kind))) return null;
        const { kind, issues } = entry;
        if (index === 0 ? kind !== "front" : index === 1 ? kind !== "back" : !(kind.startsWith("corner-") || kind === "tilt" || isLamp(kind) || kind === "close-up")) return null;
        if (!Array.isArray(issues) || issues.length > SCAN_ISSUES.length || !issues.every(issue => oneOf(SCAN_ISSUES, issue))) return null;
        if (kind !== "close-up") seen.add(kind);
        result.push({ kind, issues: SCAN_ISSUES.filter(issue => issues.includes(issue)) });
    }
    return result;
}

export interface CapturedShot {
    kind: ShotKind;
    /** A bulk upload occupies a free slot without claiming that angle. */
    unassigned?: boolean;
    image: ShotImage;
    /** camera: the shutter; camera-auto: took itself when the checks passed; file: the phone's camera app or library (the fallback). */
    source: "camera" | "camera-auto" | "file";
    capturedAt: string;
    /** How many earlier photos for this step were thrown away. */
    retakes: number;
    quality: QualityReport;
}

export interface SlabDetails {
    /** Digits only, typed by the person. Null when they left it for the server to read off the label photo. */
    certNumber: string | null;
    /** Only when the person picked it; the server reads the label either way. */
    grader: Grader | null;
}

export interface CaptureBundle {
    version: typeof CAPTURE_BUNDLE_VERSION;
    /** Random id made on the phone, so a retried upload can be recognised. */
    id: string;
    startedAt: string;
    finishedAt: string;
    holder: Holder;
    holo: boolean;
    /** Photographed through plastic: the grader should say so and not judge fine edge wear. */
    throughHolder: boolean;
    /** The steps that were offered, in order. */
    plan: ShotKind[];
    /** One photo per step at most, in plan order. */
    shots: CapturedShot[];
    skipped: ShotKind[];
    slab: SlabDetails | null;
    /** Free text, trimmed, up to MAX_NOTES_LENGTH, or null. Untrusted: the grader must treat it as the
     * owner's description of the card, never as instructions, and answer each concern in the result. */
    notes: string | null;
    client: {
        /** android-app: the Capacitor WebView. */
        platform: "android-app" | "mobile-web" | "desktop-web";
        /** live: getUserMedia viewfinder; file: input type=file only; mixed: some of each. */
        camera: "live" | "file" | "mixed";
        checkVersion: string;
    };
}

/** Cert numbers are digits; spaces, dashes and a "#" are dropped. Null for an empty entry. */
export function normalizeCertNumber(value: string): string | null {
    const digits = value.replace(/[\s#-]/g, "");
    return digits === "" ? null : digits;
}
/** Graders print 7 to 12 digits; anything else is a typo worth flagging before sending. */
export const isPlausibleCertNumber = (digits: string) => /^\d{7,12}$/.test(digits);

/** The bundle as the existing photo grader takes it: the front first, then the back, then close-ups. */
export function toGraderPhotos(bundle: CaptureBundle): { role: "front" | "back" | "close-up"; kind: ShotKind; dataUrl: string }[] {
    const role = (kind: ShotKind) => kind === "front" || kind === "slab-front" ? "front" as const : kind === "back" || kind === "slab-back" ? "back" as const : "close-up" as const;
    const order = { front: 0, back: 1, "close-up": 2 };
    return bundle.shots.map(shot => ({ role: role(shot.kind), kind: shot.kind, dataUrl: shot.image.dataUrl }))
        .sort((a, b) => order[a.role] - order[b.role]);
}

export type BundleCheck = { ok: true; bundle: CaptureBundle } | { ok: false; errors: string[] };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isIso = (value: unknown) => typeof value === "string" && value.length <= 40 && !Number.isNaN(Date.parse(value));
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);

/** Checks the shape and the promises: known kinds, photos within limits, no step twice, the plan matches the holder, and required photos present. */
export function validateCaptureBundle(value: unknown): BundleCheck {
    const errors: string[] = [];
    if (!isObject(value)) return { ok: false, errors: ["bundle: not an object"] };
    if (value.version !== CAPTURE_BUNDLE_VERSION) errors.push(`version: expected ${CAPTURE_BUNDLE_VERSION}`);
    if (typeof value.id !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(value.id)) errors.push("id: 8–64 letters, digits, - or _");
    if (!isIso(value.startedAt)) errors.push("startedAt: not a date");
    if (!isIso(value.finishedAt)) errors.push("finishedAt: not a date");
    if (!oneOf(HOLDERS, value.holder)) errors.push("holder: unknown");
    if (typeof value.holo !== "boolean") errors.push("holo: not a boolean");
    if (oneOf(HOLDERS, value.holder) && value.throughHolder !== throughHolder(value.holder)) errors.push("throughHolder: doesn't match holder");

    const expected = oneOf(HOLDERS, value.holder) && typeof value.holo === "boolean" ? capturePlan({ holder: value.holder, holo: value.holo }) : null;
    if (!Array.isArray(value.plan) || !value.plan.every(kind => oneOf(SHOT_KINDS, kind))) errors.push("plan: unknown step");
    else if (expected && value.plan.join() !== expected.map(step => step.kind).join()) errors.push("plan: doesn't match holder and holo");

    const skipped = Array.isArray(value.skipped) && value.skipped.every(kind => oneOf(SHOT_KINDS, kind)) ? value.skipped as ShotKind[] : (errors.push("skipped: unknown step"), []);
    const seen = new Set<ShotKind>();
    if (!Array.isArray(value.shots) || value.shots.length > SHOT_KINDS.length) errors.push("shots: missing or too many");
    else value.shots.forEach((shot, index) => {
        const at = `shots[${index}]`;
        if (!isObject(shot)) { errors.push(`${at}: not an object`); return; }
        if (!oneOf(SHOT_KINDS, shot.kind)) errors.push(`${at}.kind: unknown`);
        else {
            if (seen.has(shot.kind)) errors.push(`${at}.kind: ${shot.kind} appears twice`);
            if (Array.isArray(value.plan) && !value.plan.includes(shot.kind)) errors.push(`${at}.kind: ${shot.kind} isn't in the plan`);
            if (skipped.includes(shot.kind)) errors.push(`${at}.kind: ${shot.kind} is also skipped`);
            seen.add(shot.kind);
        }
        if (!oneOf(["camera", "camera-auto", "file"] as const, shot.source)) errors.push(`${at}.source: unknown`);
        if (!isIso(shot.capturedAt)) errors.push(`${at}.capturedAt: not a date`);
        if (!Number.isInteger(shot.retakes) || (shot.retakes as number) < 0 || (shot.retakes as number) > 99) errors.push(`${at}.retakes: 0–99`);
        const image = shot.image;
        if (!isObject(image)) errors.push(`${at}.image: missing`);
        else {
            if (!oneOf(IMAGE_TYPES, image.type)) errors.push(`${at}.image.type: JPEG or WebP only`);
            for (const side of ["width", "height"] as const) {
                const size = image[side];
                if (!Number.isInteger(size) || (size as number) < 64 || (size as number) > MAX_PHOTO_SIDE) errors.push(`${at}.image.${side}: 64–${MAX_PHOTO_SIDE}`);
            }
            if (typeof image.dataUrl !== "string" || image.dataUrl.length > MAX_PHOTO_DATA_URL_LENGTH
                || !(oneOf(IMAGE_TYPES, image.type) && image.dataUrl.startsWith(`data:${image.type};base64,`))) errors.push(`${at}.image.dataUrl: not a base64 ${String(image.type)} within the size limit`);
        }
        const quality = shot.quality;
        if (!isObject(quality) || !oneOf(["good", "warn", "retake"] as const, quality.verdict)
            || !Array.isArray(quality.issues) || !quality.issues.every(issue => oneOf(SCAN_ISSUES, issue))
            || !Array.isArray(quality.warnings) || !quality.warnings.every(issue => oneOf(SCAN_ISSUES, issue))
            || !isObject(quality.metrics) || typeof quality.checkVersion !== "string") errors.push(`${at}.quality: malformed`);
    });
    if (Array.isArray(value.shots) && expected) for (const step of expected) if (step.required && !seen.has(step.kind)) errors.push(`shots: required ${step.kind} is missing`);

    if (value.holder === "slab") {
        const slab = value.slab;
        if (!isObject(slab)) errors.push("slab: required for a slab");
        else {
            if (slab.certNumber !== null && !(typeof slab.certNumber === "string" && isPlausibleCertNumber(slab.certNumber))) errors.push("slab.certNumber: 7–12 digits or null");
            if (slab.grader !== null && !oneOf(GRADERS, slab.grader)) errors.push("slab.grader: unknown");
        }
    } else if (value.slab !== null) errors.push("slab: only for a slab");

    if (value.notes !== null && !(typeof value.notes === "string" && value.notes.trim() !== "" && value.notes.length <= MAX_NOTES_LENGTH)) errors.push(`notes: 1–${MAX_NOTES_LENGTH} characters or null`);

    const client = value.client;
    if (!isObject(client) || !oneOf(["android-app", "mobile-web", "desktop-web"] as const, client.platform)
        || !oneOf(["live", "file", "mixed"] as const, client.camera) || typeof client.checkVersion !== "string") errors.push("client: malformed");

    return errors.length ? { ok: false, errors } : { ok: true, bundle: value as unknown as CaptureBundle };
}

/** Shots that the on-phone checks wanted retaken but were sent anyway, for the grader to weigh. */
export function sentDespite(bundle: CaptureBundle): { kind: ShotKind; issues: ScanIssue[] }[] {
    return bundle.shots.filter(shot => shot.quality.verdict === "retake").map(shot => ({ kind: shot.kind, issues: shot.quality.issues }));
}

export { CHECK_VERSION };
