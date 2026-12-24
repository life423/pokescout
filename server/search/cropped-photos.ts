import sharp from "sharp";
import type { ConditionAssessment } from "../../shared/listing-review.ts";

// Some sellers post flatbed scans cut inside the card, so its printed border runs off all four sides. No corner or outer
// edge can be seen, yet the grader calls them clean. This finds those photos from their pixels, for the yellow fronts and
// blue backs of older English cards. Rounded corners or any background around the card show other colors in the corners.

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
                const at = (y * width + x) * 3;
                if (matches(data[at]!, data[at + 1]!, data[at + 2]!)) count++;
            }
            return count / (wide * tall);
        };
        const fills = (matches: typeof isBlue) =>
            [[0, 0, width, strip], [0, height - strip, width, strip], [0, 0, strip, height], [width - strip, 0, strip, height]].every(([x, y, w, h]) => share(matches, x!, y!, w!, h!) >= 0.9) &&
            [0, width - corner].every(x => [0, height - corner].every(y => share(matches, x, y, corner, corner) >= 0.95));
        return fills(isYellow) ? "front" : fills(isBlue) ? "back" : null;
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
