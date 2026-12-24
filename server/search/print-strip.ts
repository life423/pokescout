import sharp from "sharp";
import type { ListingImage } from "./listing-images.ts";

/** Enlarged left and right halves of a front photo's lower part, where a card prints its copyright years and number.
 * A whole photo is scaled down before the AI reads it, so this small print survives only in a closer view. */
export async function enlargedPrint(photo: ListingImage): Promise<ListingImage[]> {
    if (!/^data:image\/(?:png|jpeg|webp);base64,/.test(photo.dataUrl)) return [];
    try {
        const bytes = Buffer.from(photo.dataUrl.slice(photo.dataUrl.indexOf(",") + 1), "base64");
        const { data, info } = await sharp(bytes, { limitInputPixels: 20_000_000 }).autoOrient().toColourspace("srgb").removeAlpha().raw().toBuffer({ resolveWithObject: true });
        const { width, height, channels } = info;
        if (Math.min(width, height) < 400) return [];
        // The halves overlap, so a line across the middle is whole in at least one of them.
        const top = Math.round(height * 0.5), half = Math.round(width * 0.58);
        return await Promise.all([0, width - half].map(async left => {
            const crop = await sharp(data, { raw: { width, height, channels } }).extract({ left, top, width: half, height: height - top })
                .resize(1500, 1500, { fit: "inside", kernel: "lanczos3" }).jpeg({ quality: 90 }).toBuffer();
            return { url: photo.url, dataUrl: `data:image/jpeg;base64,${crop.toString("base64")}` };
        }));
    } catch { return []; }
}

/** The answer with every photo number above the gallery's own count pointed back at the photo the enlargements came from. */
export function citeOriginal(value: unknown, count: number, original: number): unknown {
    const back = (index: unknown) => typeof index === "number" && index > count && index <= count + 2 ? original : index;
    if (Array.isArray(value)) return value.map(item => citeOriginal(item, count, original));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === "photoIndex" ? back(item)
        : key === "photoIndices" && Array.isArray(item) ? [...new Set(item.map(back))] : citeOriginal(item, count, original)]));
}
