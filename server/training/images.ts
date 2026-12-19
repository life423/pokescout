import type { RgbImage } from "./detect.ts";

// Reading and writing photos for the training intake, with sharp (local, free).
// sharp is a development dependency: the intake runs on the owner's computer, never in the hosted app.

type Sharp = typeof import("sharp").default;
let loading: Promise<Sharp> | null = null;
const sharp = () => loading ??= import("sharp").then(module => module.default);

/** The photo upright (EXIF rotation applied) as plain RGB at full resolution. */
export async function decodePhoto(bytes: Buffer): Promise<RgbImage> {
    const { data, info } = await (await sharp())(bytes, { limitInputPixels: 120_000_000 }).rotate().removeAlpha().toColourspace("srgb").raw()
        .toBuffer({ resolveWithObject: true });
    if (info.channels !== 3) throw new Error("The photo could not be read as color.");
    return { data: new Uint8Array(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height };
}

/** A smaller copy whose long side is at most `size`, for detection and AI calls. Returns the scale used. */
export async function shrink(image: RgbImage, size: number): Promise<{ image: RgbImage; scale: number }> {
    const scale = Math.min(1, size / Math.max(image.width, image.height));
    if (scale === 1) return { image, scale };
    const { data, info } = await (await sharp())(image.data, { raw: { width: image.width, height: image.height, channels: 3 } })
        .resize(Math.round(image.width * scale), Math.round(image.height * scale), { fit: "fill", kernel: "lanczos3" }).raw()
        .toBuffer({ resolveWithObject: true });
    return { image: { data: new Uint8Array(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height }, scale };
}

export async function encodeJpeg(image: RgbImage, quality = 95): Promise<Buffer> {
    return (await sharp())(image.data, { raw: { width: image.width, height: image.height, channels: 3 } })
        .jpeg({ quality, chromaSubsampling: quality >= 90 ? "4:4:4" : "4:2:0", mozjpeg: true }).toBuffer();
}

/** An inline JPEG no longer than `size` on its long side, for the AI. */
export async function photoDataUrl(image: RgbImage, size: number): Promise<string> {
    const small = await shrink(image, size);
    return `data:image/jpeg;base64,${(await encodeJpeg(small.image, 85)).toString("base64")}`;
}

/** A 64-bit difference hash: near-identical shots of the same thing differ in only a few bits. */
export async function differenceHash(image: RgbImage): Promise<string> {
    const pixels = await (await sharp())(image.data, { raw: { width: image.width, height: image.height, channels: 3 } })
        .greyscale().resize(9, 8, { fit: "fill" }).raw().toBuffer();
    let hash = 0n;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) hash = (hash << 1n) | (pixels[y * 9 + x]! > pixels[y * 9 + x + 1]! ? 1n : 0n);
    return hash.toString(16).padStart(16, "0");
}
export function hashDistance(a: string, b: string): number {
    let value = BigInt(`0x${a}`) ^ BigInt(`0x${b}`), bits = 0;
    while (value) { bits += Number(value & 1n); value >>= 1n; }
    return bits;
}

/** Turns a saved JPEG upside down, without another round of compression loss beyond one re-encode at the same quality. */
export async function turnJpeg(file: string): Promise<void> {
    const fs = await import("node:fs/promises");
    const turned = await (await sharp())(await fs.readFile(file)).rotate(180).jpeg({ quality: 95, chromaSubsampling: "4:4:4", mozjpeg: true }).toBuffer();
    await fs.writeFile(`${file}.tmp`, turned);
    await fs.rename(`${file}.tmp`, file);
}
