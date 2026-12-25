// Measures how well a card is centered from one photo of its front, with plain image code and no AI.
//
// 1. The caller lines the photo up with a clean picture of the same card (card-match.ts), which says roughly where the printed frame is.
// 2. The frame's four lines are found again in the photo itself. Every older English card has the same frame, so its known
//    size then straightens the photo exactly.
// 3. Going outward from the frame, the first place the border's color ends is the card's cut edge.
// The card must come out at its real size, or nothing is reported: a wrong line is worse than no answer.

/** Three bytes a pixel, red first. */
export interface Pixels { data: Uint8Array; width: number; height: number }
/** A straight-line-keeping map between two flat views, as a 3 x 3 matrix in row order. */
export type View = readonly number[];
export interface Borders {
    /** The wider border's share of the two, in percent: 50 is perfect. */
    leftRight: number; topBottom: number;
    /** Border widths in millimeters. */
    left: number; right: number; top: number; bottom: number;
}
type Point = readonly [number, number];
type Side = "left" | "right" | "top" | "bottom";
const SIDES: readonly Side[] = ["left", "right", "top", "bottom"];

/** The yellow border's inner frame on English cards from 1999 to 2002, in millimeters. It varied by about 0.1 on 1,100 flat scans. */
export const FRAME = { width: 56.8, height: 80.75 };
const CARD = { width: 63, height: 88 };

/** Millimeters between two samples going outward, and between two rows along a side. */
const STEP = 0.05, ROW = 0.2;
/** How far a color has to move from the border's own to count as something else. */
const CHANGE = 14;
/** The part of each side that is read. The rounded corners and the frame's own corners are left out. */
const FROM = 0.07, TO = 0.93;

export const applyView = (m: View, x: number, y: number): Point => {
    const w = m[6]! * x + m[7]! * y + m[8]!;
    return [(m[0]! * x + m[1]! * y + m[2]!) / w, (m[3]! * x + m[4]! * y + m[5]!) / w];
};
export const joinViews = (a: View, b: View): View => Array.from({ length: 9 }, (_, i) => {
    const row = Math.floor(i / 3) * 3, column = i % 3;
    return a[row]! * b[column]! + a[row + 1]! * b[column + 3]! + a[row + 2]! * b[column + 6]!;
});
/** The view that takes four corners to four others, or null when they don't form a proper shape. */
export function viewBetween(from: readonly Point[], to: readonly Point[]): View | null {
    const rows = from.flatMap(([x, y], i) => {
        const [u, v] = to[i]!;
        return [[x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]];
    });
    for (let column = 0; column < 8; column++) {
        let best = column;
        for (let row = column + 1; row < 8; row++) if (Math.abs(rows[row]![column]!) > Math.abs(rows[best]![column]!)) best = row;
        [rows[column], rows[best]] = [rows[best]!, rows[column]!];
        const pivot = rows[column]!;
        if (Math.abs(pivot[column]!) < 1e-10) return null;
        for (let row = 0; row < 8; row++) {
            if (row === column) continue;
            const factor = rows[row]![column]! / pivot[column]!;
            for (let i = column; i < 9; i++) rows[row]![i]! -= factor * pivot[i]!;
        }
    }
    return [...rows.map((row, i) => row[8]! / row[i]!), 1];
}

const linear = Float32Array.from({ length: 256 }, (_, i) => i / 255 <= 0.04045 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4);
const cube = (t: number) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
/** The smoothing across neighboring samples, which keeps print dots and noise from looking like an edge. */
const SMOOTH = [0.0545, 0.2442, 0.4026, 0.2442, 0.0545];

/** One side of the frame, read outward from `inside` millimeters within it to `outside` beyond it. Each row holds the colors at one place along the side. */
interface Strip { rows: number; columns: number; colors: Float32Array; along: Float64Array }
function readStrip(photo: Pixels, view: View, side: Side, inside: number, outside: number): Strip {
    const length = side === "left" || side === "right" ? FRAME.height : FRAME.width;
    const rows = Math.floor(length * (TO - FROM) / ROW), columns = Math.round((inside + outside) / STEP) + 1;
    const along = Float64Array.from({ length: rows }, (_, row) => length * FROM + (row + 0.5) * ROW);
    const { data, width, height } = photo, sums = new Float32Array(columns * 3), colors = new Float32Array(rows * columns * 3);
    for (let row = 0; row < rows; row++) {
        sums.fill(0);
        for (const shift of [-1 / 3, 0, 1 / 3]) for (let column = 0; column < columns; column++) {
            const out = column * STEP - inside, at = along[row]! + shift * ROW;
            const [px, py] = side === "left" ? applyView(view, -out, at) : side === "right" ? applyView(view, FRAME.width + out, at)
                : side === "top" ? applyView(view, at, -out) : applyView(view, at, FRAME.height + out);
            const x = Math.min(Math.max(px, 0), width - 1.001), y = Math.min(Math.max(py, 0), height - 1.001);
            const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, i = (y0 * width + x0) * 3, below = i + width * 3;
            for (let c = 0; c < 3; c++)
                sums[column * 3 + c]! += (linear[data[i + c]!]! * (1 - fx) + linear[data[i + 3 + c]!]! * fx) * (1 - fy) + (linear[data[below + c]!]! * (1 - fx) + linear[data[below + 3 + c]!]! * fx) * fy;
        }
        for (let column = 0; column < columns; column++) {
            let r = 0, g = 0, b = 0;
            for (let k = -2; k <= 2; k++) {
                const from = Math.min(Math.max(column + k, 0), columns - 1) * 3, weight = SMOOTH[k + 2]! / 3;
                r += sums[from]! * weight; g += sums[from + 1]! * weight; b += sums[from + 2]! * weight;
            }
            const fx = cube((0.412453 * r + 0.35758 * g + 0.180423 * b) / 0.950456), fy = cube(0.212671 * r + 0.71516 * g + 0.072169 * b), fz = cube((0.019334 * r + 0.119193 * g + 0.950227 * b) / 1.088754);
            const to = (row * columns + column) * 3;
            // Lightness counts for less than hue, because shadows and glare change it along a plain border. The scale is that of an 8-bit Lab picture.
            colors[to] = (116 * fy - 16) * 2.55 * 0.7; colors[to + 1] = 500 * (fx - fy); colors[to + 2] = 200 * (fy - fz);
        }
    }
    return { rows, columns, colors, along };
}

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;
/** In each row, the column where the color stops being the border's. The border's color is taken from `base` columns that end at `from`,
 * and the search goes on from there. `step` is 1 going outward and -1 going inward. NaN where the color never changes. */
function colorEnds({ rows, columns, colors }: Strip, from: number, base: number, step: 1 | -1): Float64Array {
    const own = Array.from({ length: rows }, (_, row) => [0, 1, 2].map(c => median(Array.from({ length: base + 1 }, (_, i) => colors[(row * columns + from - step * i) * 3 + c]!))));
    const ends = new Float64Array(rows).fill(NaN), length = step === 1 ? columns - from : from + 1, gap = new Float64Array(length);
    for (let row = 0; row < rows; row++) {
        // The border's color is averaged over 3 mm of its length.
        const first = Math.max(0, row - 7), last = Math.min(rows - 1, row + 7), mean = [0, 0, 0];
        for (let i = first; i <= last; i++) for (let c = 0; c < 3; c++) mean[c]! += own[i]![c]! / (last - first + 1);
        for (let i = 0; i < length; i++) {
            const at = (row * columns + from + step * i) * 3;
            gap[i] = Math.hypot(colors[at]! - mean[0]!, colors[at + 1]! - mean[1]!, colors[at + 2]! - mean[2]!);
        }
        let start = 0;
        while (start < length - 3 && !(gap[start]! > CHANGE && gap[start + 1]! > CHANGE && gap[start + 2]! > CHANGE && gap[start + 3]! > CHANGE)) start++;
        if (start >= length - 3) continue;
        // The edge itself is halfway between the border's color and the color just past it.
        let peak = 0;
        for (let i = start; i < Math.min(start + 7, length); i++) peak = Math.max(peak, gap[i]!);
        const half = Math.max(peak / 2, CHANGE * 0.6);
        let edge = start;
        for (let i = Math.max(1, start - 5); i <= Math.min(start + 6, length - 1); i++) if (gap[i - 1]! <= half && gap[i]! > half) {
            edge = i - 1 + (half - gap[i - 1]!) / Math.max(gap[i]! - gap[i - 1]!, 1e-3);
            break;
        }
        ends[row] = from + step * edge;
    }
    return ends;
}

/** offset + slope x (place along the side - middle), in millimeters outward from the expected frame. */
interface Line { offset: number; slope: number; middle: number; /** The part of the side whose rows lie on it. */ share: number }
/** The straight line most rows lie on. Every pair of rows from a fixed pattern is tried, so the same photo always gives the same answer. */
function fitLine(at: Float64Array, along: Float64Array, tolerance = 0.125, steepest = 0.02): Line | null {
    const rows = at.length, middle = (along[0]! + along[rows - 1]!) / 2, known = [...at.keys()].filter(i => !Number.isNaN(at[i]!));
    if (known.length < rows * 0.3) return null;
    const on = (offset: number, slope: number) => known.filter(i => Math.abs(at[i]! - offset - slope * (along[i]! - middle)) < tolerance);
    let best: number[] = [];
    const picks = Math.min(24, known.length), pick = (i: number) => known[Math.floor((i + 0.5) * known.length / picks)]!;
    for (let i = 0; i < picks; i++) for (let j = i + 1; j < picks; j++) {
        const a = pick(i), b = pick(j), apart = along[b]! - along[a]!;
        if (apart < (along[rows - 1]! - along[0]!) * 0.2) continue;
        const slope = (at[b]! - at[a]!) / apart;
        if (Math.abs(slope) > steepest) continue;
        const rowsOn = on(at[a]! - slope * (along[a]! - middle), slope);
        if (rowsOn.length > best.length) best = rowsOn;
    }
    if (best.length < 2) return null;
    let t = 0, v = 0, tt = 0, tv = 0;
    for (const i of best) { t += along[i]! - middle; v += at[i]!; }
    t /= best.length; v /= best.length;
    for (const i of best) { const d = along[i]! - middle - t; tt += d * d; tv += d * (at[i]! - v); }
    const slope = tv / tt, offset = v - slope * t;
    return { offset, slope, middle, share: on(offset, slope).length / rows };
}

/** Where a side's line crosses another's, in frame millimeters. */
function crossing(upright: Line, side: "left" | "right", level: Line, end: "top" | "bottom"): Point {
    const sx = side === "left" ? -1 : 1, sy = end === "top" ? -1 : 1, x0 = side === "left" ? 0 : FRAME.width, y0 = end === "top" ? 0 : FRAME.height;
    let x = x0, y = y0;
    for (let i = 0; i < 4; i++) { x = x0 + sx * (upright.offset + upright.slope * (y - upright.middle)); y = y0 + sy * (level.offset + level.slope * (x - level.middle)); }
    return [x, y];
}

const frameCorners: readonly Point[] = [[0, 0], [FRAME.width, 0], [FRAME.width, FRAME.height], [0, FRAME.height]];
/** Finds the four frame lines near where `view` expects them and returns the view that fits them exactly.
 * `start` is how far outside the frame the search begins, across and down, and `reach` how far off a line may be. */
function refineFrame(photo: Pixels, view: View, [across, down]: Point, reach: number, share: number): View | null {
    const inside = reach + 0.6, base = Math.round(0.5 / STEP), lines = {} as Record<Side, Line>;
    for (const side of SIDES) {
        const start = side === "left" || side === "right" ? across : down;
        const strip = readStrip(photo, view, side, inside, start + 0.5);
        const ends = colorEnds(strip, Math.round((inside + start) / STEP), base, -1).map(column => column * STEP - inside);
        const line = fitLine(ends, strip.along);
        if (!line || line.share < share || Math.abs(line.offset) > reach) return null;
        lines[side] = line;
    }
    const found = [crossing(lines.left, "left", lines.top, "top"), crossing(lines.right, "right", lines.top, "top"),
        crossing(lines.right, "right", lines.bottom, "bottom"), crossing(lines.left, "left", lines.bottom, "bottom")];
    return viewBetween(frameCorners, found.map(([x, y]) => applyView(view, x, y)));
}

/** The frame of a clean, straight picture of a card: the view from frame millimeters to its pixels. Null for a card without
 * the plain yellow border, or a picture that shows more or less than the card. */
export function frameOfPicture(picture: Pixels): View | null {
    const { width, height } = picture, x = (CARD.width - FRAME.width) / 2, y = (CARD.height - FRAME.height) / 2;
    if (width < 380 || width / height < 0.68 || width / height > 0.75) return null;
    const sx = width / CARD.width, sy = height / CARD.height;
    // Catalogs crop their pictures up to 2 mm inside the card, so the search starts just inside the picture's own edge.
    const found = refineFrame(picture, [sx, 0, x * sx, 0, sy, y * sy, 0, 0, 1], [x - 0.85, y - 0.85], 2.5, 0.5);
    if (!found) return null;
    const [a, b, c, d] = frameCorners.map(corner => applyView(found, ...corner)) as [Point, Point, Point, Point];
    const wide = (b[0] - a[0] + c[0] - d[0]) / 2, tall = (d[1] - a[1] + c[1] - b[1]) / 2;
    // Some pictures are stretched a little too.
    return Math.abs(wide / tall / (FRAME.width / FRAME.height) - 1) < 0.03 ? found : null;
}

/** Why a photo gave no measurement, for tests and the measuring script. */
export type Unread = "frame" | "edge" | "size" | "cropped" | "small";
/** The borders of the card in a photo. `view` goes from frame millimeters to the photo's pixels, about right. */
export function measureBorders(photo: Pixels, view: View): Borders | Unread {
    const rough = refineFrame(photo, view, [1.1, 1.1], 0.7, 0.4), exact = rough && refineFrame(photo, rough, [0.7, 0.7], 0.3, 0.45);
    if (!exact) return "frame";
    const corners = frameCorners.map(corner => applyView(exact, ...corner));
    const apart = (i: number, j: number) => Math.hypot(corners[i]![0] - corners[j]![0], corners[i]![1] - corners[j]![1]);
    // Below 6 pixels a millimeter, one pixel is already 3 points of centering.
    if (Math.min(apart(0, 1), apart(2, 3)) / FRAME.width < 6) return "small";
    const border = {} as Record<Side, number>;
    for (const side of SIDES) {
        const strip = readStrip(photo, exact, side, 0, 6.5), ends = colorEnds(strip, Math.round(0.8 / STEP), Math.round(0.65 / STEP), 1).map(column => column * STEP);
        const line = fitLine(ends, strip.along);
        if (!line || line.share < 0.45) return "edge";
        border[side] = line.offset;
        // A photo cut at the card's own edge hides how much border there was.
        for (const part of [0.1, 0.5, 0.9]) {
            const at = part * (side === "left" || side === "right" ? FRAME.height : FRAME.width), out = line.offset + line.slope * (at - line.middle) + 0.4;
            const [x, y] = side === "left" ? applyView(exact, -out, at) : side === "right" ? applyView(exact, FRAME.width + out, at)
                : side === "top" ? applyView(exact, at, -out) : applyView(exact, at, FRAME.height + out);
            if (x < 0 || y < 0 || x > photo.width - 1 || y > photo.height - 1) return "cropped";
        }
    }
    const { left, right, top, bottom } = border;
    if (Math.abs(FRAME.width + left + right - CARD.width) > 0.75 || Math.abs(FRAME.height + top + bottom - CARD.height) > 1.05) return "size";
    const wider = (a: number, b: number) => 100 * Math.max(a, b) / (a + b);
    return { left, right, top, bottom, leftRight: wider(left, right), topBottom: wider(top, bottom) };
}
