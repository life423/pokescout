import type { Mat } from "@techstark/opencv-js";
import { loadCv } from "../training/detect.ts";
import type { View } from "./card-borders.ts";

// Finds the same printed card in two pictures: small marks that look alike in both (ORB), then the one view that most of them agree on.

export interface GrayImage { data: Uint8Array; width: number; height: number }
/** Marks looked for in the seller's photo, which also shows a background, and in the clean picture. */
const PHOTO_MARKS = 4000, PICTURE_MARKS = 2500;
/** Fewer agreeing marks than this could be chance, or another card. */
const FEWEST = 20;
/** OpenCV's most accurate way to find the view (cv.USAC_MAGSAC), which the package's types leave out. */
const USAC_MAGSAC = 38;

/** The view from the picture's pixels to the photo's, or null when the photo doesn't clearly show that card. */
export async function matchPicture(picture: GrayImage, photo: GrayImage): Promise<View | null> {
    const cv = await loadCv(), owned: { delete(): void }[] = [];
    const own = <T extends { delete(): void }>(item: T): T => { owned.push(item); return item; };
    try {
        const even = own(new cv.CLAHE(2, new cv.Size(8, 8))), nothing = own(new cv.Mat());
        const marks = (image: GrayImage, most: number) => {
            const gray = own(cv.matFromArray(image.height, image.width, cv.CV_8UC1, image.data as unknown as number[])), points = own(new cv.KeyPointVector()), looks = own(new cv.Mat());
            even.apply(gray, gray);
            own(new cv.ORB(most, 1.2, 8, 15, 0, 2, cv.ORB_HARRIS_SCORE as never, 31, 12)).detectAndCompute(gray, nothing, points, looks);
            return { points, looks };
        };
        const from = marks(picture, PICTURE_MARKS), to = marks(photo, PHOTO_MARKS);
        if (from.looks.rows < FEWEST || to.looks.rows < FEWEST) return null;
        const pairs = own(new cv.DMatchVectorVector());
        own(new cv.BFMatcher(cv.NORM_HAMMING, false)).knnMatch(to.looks, from.looks, pairs, 2);
        const a: number[] = [], b: number[] = [];
        for (let i = 0; i < pairs.size(); i++) {
            const pair = pairs.get(i);
            if (pair.size() === 2) {
                const best = pair.get(0);
                // A mark that fits two places almost equally well says nothing.
                if (best.distance < 0.8 * pair.get(1).distance) {
                    const p = from.points.get(best.trainIdx).pt, q = to.points.get(best.queryIdx).pt;
                    a.push(p.x, p.y); b.push(q.x, q.y);
                }
            }
            pair.delete();
        }
        if (a.length < FEWEST * 2) return null;
        const pa = own(cv.matFromArray(a.length / 2, 1, cv.CV_32FC2, a)), pb = own(cv.matFromArray(a.length / 2, 1, cv.CV_32FC2, b)), agree = own(new cv.Mat());
        const found: Mat = own(cv.findHomography(pa, pb, USAC_MAGSAC, 2, agree, 5000, 0.9999));
        if (found.rows !== 3) return null;
        const fits = Array.from({ length: a.length / 2 }, (_, i) => i).filter(i => agree.data[i]);
        // Marks from one corner alone would leave the far borders guessed.
        const spread = (offset: number, size: number) => fits.filter(i => a[i * 2 + offset]! < size * 0.4).length >= 4 && fits.filter(i => a[i * 2 + offset]! > size * 0.6).length >= 4;
        return fits.length >= FEWEST && spread(0, picture.width) && spread(1, picture.height) ? Array.from(found.data64F) : null;
    } finally { for (const item of owned.reverse()) item.delete(); }
}
