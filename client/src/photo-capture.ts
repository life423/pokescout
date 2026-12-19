// Preparing a card photo in the browser before it is graded: scale it to a size the
// grader reads well, and run a free, instant check for the problems that most often
// spoil a grade (too dark, blurry, glare, too small). The server's grader makes the
// final call; this only saves a round trip when the photo is clearly unusable.

export interface CardPhoto { dataUrl: string; width: number; height: number; issues: PhotoIssue[] }
export type PhotoIssue = "too-dark" | "blurry" | "glare" | "too-small";
export const ISSUE_TEXT: Record<PhotoIssue, string> = {
    "too-dark": "It's too dark. Move to brighter, even light.",
    blurry: "It looks blurry. Hold steady and tap the card on screen to focus.",
    glare: "There's glare on the card. Tilt it away from the light.",
    "too-small": "The card is too small in the photo. Move closer so it fills the frame.",
};
/** The same problems for a photo chosen from a computer, where nobody is holding a camera. */
export const UPLOAD_ISSUE_TEXT: Record<PhotoIssue, string> = {
    "too-dark": "It's too dark. Choose a brighter photo, or retake it in even light.",
    blurry: "It looks blurry. Choose a sharper photo, or retake it with the card in focus.",
    glare: "There's glare on the card. Choose a photo without it, or retake it tilted away from the light.",
    "too-small": "The card is too small in the photo. Crop closer, or retake it so the card fills the frame.",
};
/** Issues worth a retake before spending a grade. Glare is a warning: a little often still grades. */
export const BLOCKING: PhotoIssue[] = ["too-dark", "blurry", "too-small"];

const LONG_SIDE = 1600;
const QUALITY = 0.88;

type Source = CanvasImageSource & { width?: number; height?: number };

/** Draws a region of a source into a JPEG no longer than LONG_SIDE on its long side. */
export function toPhoto(source: Source, sx: number, sy: number, sw: number, sh: number): CardPhoto {
    const scale = Math.min(1, LONG_SIDE / Math.max(sw, sh));
    const width = Math.round(sw * scale), height = Math.round(sh * scale);
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser can't prepare photos.");
    context.imageSmoothingQuality = "high";
    context.drawImage(source, sx, sy, sw, sh, 0, 0, width, height);
    return { dataUrl: canvas.toDataURL("image/jpeg", QUALITY), width, height, issues: checkPhoto(canvas, Math.min(sw, sh)) };
}

/** A photo from the library or the phone's camera app, upright (EXIF orientation applied). */
export async function photoFromFile(file: File): Promise<CardPhoto> {
    if (!file.type.startsWith("image/")) throw new Error("Choose a photo (JPEG, PNG or HEIC from your camera).");
    let bitmap: ImageBitmap;
    try { bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }); }
    catch { throw new Error("That photo couldn't be opened. Try taking it again."); }
    try { return toPhoto(bitmap, 0, 0, bitmap.width, bitmap.height); }
    finally { bitmap.close(); }
}

/** Free checks on a small grey copy: brightness, sharpness (Laplacian variance) and blown-out highlights. */
export function checkPhoto(canvas: HTMLCanvasElement, sourceShortSide: number): PhotoIssue[] {
    const size = 384, scale = Math.min(1, size / Math.max(canvas.width, canvas.height));
    const width = Math.max(1, Math.round(canvas.width * scale)), height = Math.max(1, Math.round(canvas.height * scale));
    const small = document.createElement("canvas");
    small.width = width; small.height = height;
    const context = small.getContext("2d", { willReadFrequently: true });
    if (!context) return [];
    context.drawImage(canvas, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    const grey = new Float32Array(width * height);
    let sum = 0, clipped = 0;
    for (let index = 0; index < grey.length; index++) {
        const value = 0.2126 * data[index * 4] + 0.7152 * data[index * 4 + 1] + 0.0722 * data[index * 4 + 2];
        grey[index] = value; sum += value;
        if (value >= 250) clipped++;
    }
    // Sharpness from the middle of the frame, where the card should be.
    let count = 0, mean = 0, squares = 0;
    for (let y = Math.floor(height * 0.15); y < Math.ceil(height * 0.85) - 1; y++) for (let x = Math.floor(width * 0.15); x < Math.ceil(width * 0.85) - 1; x++) {
        if (y < 1 || x < 1) continue;
        const at = y * width + x;
        const laplacian = 4 * grey[at] - grey[at - 1] - grey[at + 1] - grey[at - width] - grey[at + width];
        count++; mean += laplacian; squares += laplacian * laplacian;
    }
    const variance = count ? squares / count - (mean / count) ** 2 : Infinity;
    const issues: PhotoIssue[] = [];
    if (sum / grey.length < 45) issues.push("too-dark");
    else if (variance < 50) issues.push("blurry");
    // Blown-out pixels in a patch this size are almost always a reflection on the card.
    if (clipped / grey.length > 0.015) issues.push("glare");
    if (sourceShortSide < 600) issues.push("too-small");
    return issues;
}

/** The card guide in the live camera: a 63 × 88 mm card centred in a box, as large as fits with a margin. */
export function guideRect(boxWidth: number, boxHeight: number, margin = 0.1) {
    const aspect = 63 / 88;
    let height = boxHeight * (1 - 2 * margin), width = height * aspect;
    if (width > boxWidth * (1 - 2 * margin)) { width = boxWidth * (1 - 2 * margin); height = width / aspect; }
    return { x: (boxWidth - width) / 2, y: (boxHeight - height) / 2, width, height };
}

/** Maps the on-screen guide onto the video's own pixels (the video fills its box with object-fit: cover), with a little room around the card. */
export function videoCrop(videoWidth: number, videoHeight: number, boxWidth: number, boxHeight: number, padding = 0.06) {
    const scale = Math.max(boxWidth / videoWidth, boxHeight / videoHeight);
    const offsetX = (videoWidth * scale - boxWidth) / 2, offsetY = (videoHeight * scale - boxHeight) / 2;
    const guide = guideRect(boxWidth, boxHeight);
    const padX = guide.width * padding, padY = guide.height * padding;
    const left = Math.max(0, (guide.x - padX + offsetX) / scale), top = Math.max(0, (guide.y - padY + offsetY) / scale);
    const right = Math.min(videoWidth, (guide.x + guide.width + padX + offsetX) / scale), bottom = Math.min(videoHeight, (guide.y + guide.height + padY + offsetY) / scale);
    return { sx: left, sy: top, sw: right - left, sh: bottom - top };
}

/** Whether this browser can show a live camera (it needs a secure page, such as https or localhost). */
export const liveCameraAvailable = () => typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && window.isSecureContext;

// Auto-capture. Each tick reads the guide area of the live video as a small grey frame and
// checks it on the phone itself (no AI): the card's four edges sit on the guide, the picture is
// sharp and bright enough, and it has held still for a moment. Then the app takes the shot.

export interface FrameCheck { sides: number; sharp: boolean; bright: boolean; still: boolean; ready: boolean }
/** Grey levels of the guide area at this size (a card's 63:88 shape plus the crop's padding). */
export const SAMPLE = { width: 96, height: 134 };
const EDGE_STEP = 22, SIDE_SHARE = 0.55;

/** Whether the frame shows a card filling the guide. `inset` is where the guide's edges sit,
 * as a share of the frame (the crop adds padding around the guide). */
export function checkFrame(grey: Float32Array, width: number, height: number, previous: Float32Array | null, inset = 0.06 / 1.12): FrameCheck {
    const at = (x: number, y: number) => grey[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))]!;
    const band = (size: number) => Math.max(3, Math.round(size * 0.09));
    // For each side, walk along it and look across a band for a sharp step in brightness: the card's edge.
    function side(horizontal: boolean, edge: number): boolean {
        const length = horizontal ? width : height, across = horizontal ? height : width, reach = band(across);
        let found = 0, tried = 0;
        for (let along = Math.round(length * 0.15); along < length * 0.85; along += 2) {
            tried++;
            let best = 0;
            for (let offset = -reach; offset <= reach; offset++) {
                const p = edge + offset;
                const step = horizontal ? Math.abs(at(along, p + 1) - at(along, p - 1)) : Math.abs(at(p + 1, along) - at(p - 1, along));
                if (step > best) best = step;
            }
            if (best >= EDGE_STEP) found++;
        }
        return tried > 0 && found / tried >= SIDE_SHARE;
    }
    const top = Math.round(height * inset), bottom = Math.round(height * (1 - inset)) - 1;
    const left = Math.round(width * inset), right = Math.round(width * (1 - inset)) - 1;
    const sides = [side(true, top), side(true, bottom), side(false, left), side(false, right)].filter(Boolean).length;

    let sum = 0, count = 0, mean = 0, squares = 0, moved = 0;
    for (let index = 0; index < grey.length; index++) { sum += grey[index]!; if (previous) moved += Math.abs(grey[index]! - previous[index]!); }
    for (let y = Math.round(height * 0.2); y < height * 0.8; y++) for (let x = Math.round(width * 0.2); x < width * 0.8; x++) {
        const value = 4 * at(x, y) - at(x - 1, y) - at(x + 1, y) - at(x, y - 1) - at(x, y + 1);
        count++; mean += value; squares += value * value;
    }
    const sharp = count > 0 && squares / count - (mean / count) ** 2 >= 40;
    const bright = sum / grey.length >= 45;
    const still = previous !== null && moved / grey.length < 7;
    return { sides, sharp, bright, still, ready: sides === 4 && sharp && bright && still };
}

/** One small grey frame of a region of the video. */
export function sampleFrame(source: CanvasImageSource, crop: { sx: number; sy: number; sw: number; sh: number }, canvas: HTMLCanvasElement): Float32Array | null {
    canvas.width = SAMPLE.width; canvas.height = SAMPLE.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(source, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, SAMPLE.width, SAMPLE.height);
    const { data } = context.getImageData(0, 0, SAMPLE.width, SAMPLE.height);
    const grey = new Float32Array(SAMPLE.width * SAMPLE.height);
    for (let index = 0; index < grey.length; index++) grey[index] = 0.2126 * data[index * 4]! + 0.7152 * data[index * 4 + 1]! + 0.0722 * data[index * 4 + 2]!;
    return grey;
}

/** Phones and tablets: a touch screen as the main pointer, or the Android app. Never decided by width.
 * They get the camera; everything else gets drag and drop, paste and a file picker. */
export function canScanCards(): boolean {
    if (typeof window === "undefined") return false;
    const native = (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.() ?? false;
    return native || window.matchMedia?.("(pointer: coarse)").matches === true;
}

/** The image files among dropped or pasted items. */
export function imageFiles(list: FileList | DataTransferItemList | null | undefined): File[] {
    if (!list) return [];
    const files = list instanceof FileList ? [...list]
        : [...(list as DataTransferItemList)].filter(item => item.kind === "file").map(item => item.getAsFile()).filter((file): file is File => !!file);
    return files.filter(file => file.type.startsWith("image/"));
}
