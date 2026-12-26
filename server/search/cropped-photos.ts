import sharp from "sharp";
import type { ConditionAssessment } from "../../shared/listing-review.ts";

// Some sellers post flatbed scans cut inside the card, so its printed border runs off all four sides. No corner or outer
// edge can be seen, yet the grader calls them clean. This finds those photos from their pixels: the blue back of an English
// card, and a front with a yellow border or with art up to its edge. Rounded corners or any background around the card show
// other colors in the corners. A plain silver border can't be told from a plain background, so those fronts are left alone.

type Face = "front" | "back";
const isYellow = (r: number, g: number, b: number) => r >= 140 && g >= 105 && r - b > 50 && g - b > 30 && r >= g - 12;
const isBlue = (r: number, g: number, b: number) => b >= 50 && b - r > 25 && b - g > 12;

/** The face whose border fills all four sides and corners of the photo, or null. */
async function borderToTheEdge(dataUrl: string): Promise<Face | null> {
    if (!/^data:image\/(?:png|jpeg|webp);base64,/.test(dataUrl)) return null;
    try {
        const { data, info: { width, height } } = await sharp(Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64"), { limitInputPixels: 40_000_000 })
            .autoOrient().resize(400, 400, { fit: "inside", withoutEnlargement: true }).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
        // A whole card is 0.72 as wide as it is tall. Other shapes are close-ups or show more than the card.
        if (width < 100 || width / height < 0.6 || width / height > 0.82) return null;
        const strip = Math.max(2, Math.round(width * 0.012)), corner = Math.round(width * 0.03);
        const share = (matches: typeof isBlue, left: number, top: number, wide: number, tall: number) => {
            let count = 0;
            for (let y = top; y < top + tall; y++) for (let x = left; x < left + wide; x++) {
                const start = (y * width + x) * 3;
                if (matches(data[start]!, data[start + 1]!, data[start + 2]!)) count++;
            }
            return count / (wide * tall);
        };
        const fills = (matches: typeof isBlue) =>
            [[0, 0, width, strip], [0, height - strip, width, strip], [0, 0, strip, height], [width - strip, 0, strip, height]].every(([x, y, w, h]) => share(matches, x!, y!, w!, h!) >= 0.9) &&
            [0, width - corner].every(x => [0, height - corner].every(y => share(matches, x, y, corner, corner) >= 0.95));
        if (fills(isYellow)) return "front";
        if (fills(isBlue)) return "back";
        // Art up to the edge: the colors change along every side, and the four corners don't share one, as they do when a
        // background shows around the card or behind its rounded corners.
        const at = (x: number, y: number) => [0, 1, 2].map(channel => data[(y * width + x) * 3 + channel]!);
        const distance = (a: number[], b: number[]) => Math.hypot(...a.map((value, channel) => value - b[channel]!));
        const area = (left: number, top: number, wide: number, tall: number) => Array.from({ length: wide * tall }, (_, i) => at(left + i % wide, top + Math.floor(i / wide)));
        const plain = (pixels: number[][]) => {
            const middle = [0, 1, 2].map(channel => pixels.map(pixel => pixel[channel]!).sort((a, b) => a - b)[pixels.length >> 1]!);
            return pixels.filter(pixel => distance(pixel, middle) < 36).length / pixels.length >= 0.7;
        };
        const tips = [0, width - 3].flatMap(x => [0, height - 3].map(y => area(x, y, 3, 3))).map(pixels => [0, 1, 2].map(channel => pixels.reduce((sum, pixel) => sum + pixel[channel]!, 0) / pixels.length));
        return tips.some(a => tips.some(b => distance(a, b) >= 40)) &&
            ![area(0, 0, width, strip), area(0, height - strip, width, strip), area(0, 0, strip, height), area(width - strip, 0, strip, height)].some(plain) ? "front" : null;
    } catch { return null; }
}

/** Whether none of these photos can show the card's corners and outer edges. It takes a cropped front and a cropped back:
 * one side alone could be a card lying on a mat of the same color, and one whole side still shows real edges. */
export async function cornersHidden(images: readonly string[]): Promise<boolean> {
    const faces = await Promise.all(images.map(borderToTheEdge));
    return faces.every(Boolean) && faces.includes("front") && faces.includes("back");
}

/** A grade from photos that hide the corners and edges: at most lightly played, and nothing said about what wasn't seen. */
export function withoutCorners(assessment: ConditionAssessment): ConditionAssessment {
    const { condition, grade, cgcGrade } = assessment;
    const summary = assessment.summary.split(/(?<=[.!?])\s+/).filter(sentence => !/\b(?:corner|edge|perimeter)/i.test(sentence)).join(" ");
    return { ...assessment, summary: summary || "The photos are cropped inside the card's border.",
        findings: assessment.findings.filter(item => item.area !== "corners" && item.area !== "edges"),
        condition: condition === "mint" || condition === "near-mint" ? "lightly-played" : condition,
        grade: grade && Math.min(grade, 6), ...(cgcGrade !== undefined && { cgcGrade: cgcGrade && Math.min(cgcGrade, 6.5) }) };
}
