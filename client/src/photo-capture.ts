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
