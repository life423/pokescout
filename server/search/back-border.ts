import sharp from "sharp";

/** A visibility warning, never a diagnosis or a numerical grade. Only call
 * on cited back views. A null result supplies no evidence of cleanliness. */
export type BackBorderRisk = "interrupted" | "unresolved";
const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

export async function backBorderRisk(dataUrl: string): Promise<BackBorderRisk | null> {
    if (!/^data:image\/(?:png|jpeg|webp);base64,/.test(dataUrl)) return null;
    try {
        const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
        const { data, info } = await sharp(bytes, { limitInputPixels: 20_000_000 })
            .autoOrient().resize(800, 800, { fit: "inside", withoutEnlargement: true })
            .removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
        return inspect(data, info.width, info.height);
    } catch { return null; }
}

// Find long blue lines independently on each side so small rotations and
// perspective don't shift the paper into the card. Ignore the rounded ends.
function inspect(rgb: Buffer, width: number, height: number): BackBorderRisk | null {
    if (Math.min(width, height) < 80) return null;
    const colors = new Uint8Array(width * height);
    const BLUE = 1, WHITE = 2, YELLOW = 3;
    let yellow = 0;
    for (let i = 0; i < colors.length; i++) {
        const r = rgb[i*3], g = rgb[i*3+1], b = rgb[i*3+2];
        if (b >= 60 && b - r > 30 && b - g > 20) colors[i] = BLUE;
        else if (r >= 150 && g >= 115 && r - b > 55 && g - b > 36 && r >= g - 10) { colors[i] = YELLOW; yellow++; }
        else if (Math.min(r,g,b) >= 183 && Math.max(r,g,b) - Math.min(r,g,b) <= 40) colors[i] = WHITE;
    }
    function side(vertical: boolean, reverse: boolean) {
        const length = vertical ? height : width, depth = vertical ? width : height;
        function at(i: number, offset: number) {
            if (offset < 0 || offset >= depth) return 0;
            const j = reverse ? depth - 1 - offset : offset;
            return colors[vertical ? i * width + j : j * width + i];
        }
        const start = Math.floor(length * .32), end = length - start;
        const hits: number[] = [];
        for (let i = start; i < end; i++) {
            let j = 0;
            while (j < depth * .46 && !(at(i,j) === BLUE && at(i,j+1) === BLUE)) j++;
            hits.push(j);
        }
        const gap = Math.floor(hits.length / 2);
        const slope = median(hits.slice(gap).map((v,i) => (v - hits[i]) / gap));
        const offset = median(hits.map((v,i) => v - slope * (i + start - length / 2)));
        const edge = (i: number) => Math.round(offset + slope * (i - length / 2));
        const supported = hits.filter((v,i) => Math.abs(edge(i+start) - v) <= 2).length;
        if (Math.abs(slope) > .2 || supported < hits.length * .72) return null;
        return { at, edge, offset, length };
    }
    const left = side(true,false), right = side(true,true), top = side(false,false), bottom = side(false,true);
    if (yellow > colors.length * .08 && yellow < colors.length * .4) {
        // A citation can point to a front corner. Look for two long
        // perpendicular yellow strips near the sides of the photo.
        // Never infer the correct photo ID.
        const strip = (vertical: boolean) => {
            const length = vertical ? height : width, depth = vertical ? width : height;
            for (let d = 0; d < depth; d += 3) {
                if (d > depth * .34 && d < depth * .66) continue;
                for (const slope of [0, .08, -.08]) {
                    let run = 0;
                    for (let i = 0; i < length; i += 3) {
                        const j = d + Math.round((i - length / 2) * slope);
                        if (j >= 0 && j < depth && colors[vertical ? i * width + j : j * width + i] === YELLOW) {
                            if (++run * 3 >= length * .45) return true;
                        } else run = 0;
                    }
                }
            }
            return false;
        };
        if (strip(true) && strip(false)) return "unresolved";
    }
    if (!left || !right || !top || !bottom) return null;
    const w = width - left.offset - right.offset, h = height - top.offset - bottom.offset;
    const short = Math.min(w,h), ratio = short / Math.max(w,h);
    if (ratio < .62 || ratio > .82) return null;
    const inset = Math.max(2, Math.round(short * .005));
    let lightSides = 0, interrupted = false;
    for (const [s,from,to] of [[left,top,bottom],[right,top,bottom],[top,left,right],[bottom,left,right]] as const) {
        const margin = Math.round(short * .08);
        const start = Math.ceil(from.offset) + margin, end = s.length - Math.ceil(to.offset) - margin;
        let paper = 0, run = 0;
        for (let i = start; i < end; i++) {
            const p = s.edge(i);
            if (s.at(i, p - 3) === WHITE) paper++;
            // A continuous white path extending past the estimated boundary,
            // followed by blue toward the center, excludes the inner artwork.
            if (s.at(i, p-2) === WHITE && s.at(i,p) === WHITE && s.at(i,p+inset) === WHITE &&
                s.at(i,p+Math.round(short*.03)) === BLUE) {
                if (++run >= Math.max(3, inset)) interrupted = true;
            } else run = 0;
        }
        if (paper > .6 * (end-start)) lightSides++;
    }
    if (lightSides < 2) return null;
    if (short < 240) return "unresolved";
    return interrupted ? "interrupted" : null;
}
