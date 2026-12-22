// Browser glue between the live video (or a picked file) and the pure checks in shared/scanner:
// where each guide sits on screen, which video pixels it covers, and the small grey copy the
// checks read. Nothing here leaves the phone.

import { photoFromFile, toPhoto } from "../../photo-capture.ts";
import type { Corner, FrameGuide } from "../../../../shared/scanner/capture-plan.ts";
import { analysisSize, toLuma, type LumaFrame } from "../../../../shared/scanner/quality.ts";
import type { ShotImage } from "../../../../shared/scanner/capture-bundle.ts";

/** Width over height of what each guide frames. A PSA-size slab is 3.3 × 5.4 in; its label is about 3.2 times as wide as tall. */
export const GUIDE_ASPECT: Record<Exclude<FrameGuide, "corner">, number> = { card: 63 / 88, slab: 3.3125 / 5.375, label: 3.2 };
/** The crop's room around the guide, as a share of the guide (photo-capture uses the same 6%). */
export const PADDING = 0.06;
export const INSET = PADDING / (1 + 2 * PADDING);

export interface Rect { x: number; y: number; width: number; height: number }
export interface Crop { sx: number; sy: number; sw: number; sh: number }

/** The guide on screen: as large as fits with a margin, centred (a label sits a little above centre, where a slab's label is). Null for corners, which use the whole frame. */
export function guideRect(boxWidth: number, boxHeight: number, guide: FrameGuide): Rect | null {
    if (guide === "corner" || boxWidth <= 0 || boxHeight <= 0) return null;
    const aspect = GUIDE_ASPECT[guide], margin = guide === "label" ? 0.08 : 0.1;
    let height = boxHeight * (1 - 2 * margin), width = height * aspect;
    if (width > boxWidth * (1 - 2 * margin)) { width = boxWidth * (1 - 2 * margin); height = width / aspect; }
    const y = guide === "label" ? Math.max(boxHeight * 0.12, boxHeight * 0.38 - height / 2) : (boxHeight - height) / 2;
    return { x: (boxWidth - width) / 2, y, width, height };
}

/** The video pixels behind a guide (the video fills its box with object-fit: cover), padded a little. The whole frame for a corner. */
export function videoCropFor(videoWidth: number, videoHeight: number, boxWidth: number, boxHeight: number, guide: FrameGuide): Crop {
    const rect = guideRect(boxWidth, boxHeight, guide);
    const scale = Math.max(boxWidth / videoWidth, boxHeight / videoHeight);
    const offsetX = (videoWidth * scale - boxWidth) / 2, offsetY = (videoHeight * scale - boxHeight) / 2;
    // A corner keeps only what is on screen, so the photo matches what the person framed.
    const area = rect ?? { x: 0, y: 0, width: boxWidth, height: boxHeight };
    const padX = rect ? area.width * PADDING : 0, padY = rect ? area.height * PADDING : 0;
    const left = Math.max(0, (area.x - padX + offsetX) / scale), top = Math.max(0, (area.y - padY + offsetY) / scale);
    const right = Math.min(videoWidth, (area.x + area.width + padX + offsetX) / scale), bottom = Math.min(videoHeight, (area.y + area.height + padY + offsetY) / scale);
    return { sx: left, sy: top, sw: Math.max(1, right - left), sh: Math.max(1, bottom - top) };
}

/** The small grey copy the checks read, drawn from any image source. */
export function lumaOf(source: CanvasImageSource, crop: Crop, canvas: HTMLCanvasElement = document.createElement("canvas")): LumaFrame | null {
    const size = analysisSize(crop.sw, crop.sh);
    canvas.width = size.width; canvas.height = size.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(source, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, size.width, size.height);
    return toLuma(context.getImageData(0, 0, size.width, size.height).data, size.width, size.height);
}

export interface Still { image: ShotImage; luma: LumaFrame | null }

// Follow the in-memory image across review, cancel and resume without
// serialising the analysis frame into the bundle or any storage.
const references = new WeakMap<ShotImage, LumaFrame>();
export const referenceFor = (image?: ShotImage) => image ? references.get(image) ?? null : null;

function still(image: ShotImage, luma: LumaFrame | null): Still {
    if (luma) references.set(image, luma);
    return { image, luma };
}

/** One photo from the live video at the guide, plus its grey copy for the checks. */
export function stillFromVideo(video: HTMLVideoElement, crop: Crop): Still {
    const photo = toPhoto(video, crop.sx, crop.sy, crop.sw, crop.sh);
    return still({ type: "image/jpeg", width: photo.width, height: photo.height, dataUrl: photo.dataUrl }, lumaOf(video, crop));
}

/** A photo from the phone's camera app or library: upright, scaled like the live ones. */
export async function stillFromFile(file: File): Promise<Still> {
    const photo = await photoFromFile(file);
    const image = new Image();
    image.src = photo.dataUrl;
    await image.decode();
    return still({ type: "image/jpeg", width: photo.width, height: photo.height, dataUrl: photo.dataUrl },
        lumaOf(image, { sx: 0, sy: 0, sw: photo.width, sh: photo.height }));
}

/** Where the corner bracket points, for CSS. */
export const CORNER_TRANSFORM: Record<Corner, string> = {
    "top-left": "none", "top-right": "scaleX(-1)", "bottom-left": "scaleY(-1)", "bottom-right": "scale(-1, -1)",
};

/** The Android app (Capacitor), a phone or tablet browser, or a desktop browser. */
export function capturePlatform(): "android-app" | "mobile-web" | "desktop-web" {
    if (typeof window === "undefined") return "desktop-web";
    const native = (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.() ?? false;
    if (native) return "android-app";
    return window.matchMedia?.("(pointer: coarse)").matches ? "mobile-web" : "desktop-web";
}

/** A random bundle id: letters and digits only. */
export function bundleId(): string {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return "cap_" + [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
