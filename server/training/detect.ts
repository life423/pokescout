import type { Mat } from "@techstark/opencv-js";

// Finds every card or slab in a photo with plain image code (OpenCV, run locally, free).
// The cheap AI corner finder (corner-finder.ts) is only asked when this finds nothing.
//
// Two passes feed one pool of four-sided shapes: edges (Canny), which separates cards that
// touch, and a foreground mask against the background, which catches cards whose edges are
// soft (toploaders, glare). Each shape is kept only when it has the proportions of a card
// (63 x 88 mm), a toploader, or a graded slab. Overlapping shapes are then reduced to one per
// card: a card inside a toploader wins over the toploader, and a slab wins over the card inside it.

export interface Point { x: number; y: number }
/** Corners in order: top-left, top-right, bottom-right, bottom-left, with the long side vertical. */
export type Quad = [Point, Point, Point, Point];
export type ItemKind = "card" | "slab";
export interface Detection { quad: Quad; kind: ItemKind; /** short side over long side */ aspect: number; /** share of the photo it covers */ coverage: number }
export interface RgbImage { data: Uint8Array; width: number; height: number }

// Short side over long side. A bare card is 0.716, a 3x4 toploader 0.75, a semi-rigid about 0.72;
// slabs run 0.58 (BGS) to 0.63 (CGC). Perspective stretches these a little either way.
const CARD_ASPECT: [number, number] = [0.655, 0.80];
const SLAB_ASPECT: [number, number] = [0.53, 0.655];
/** A shape smaller than this share of the photo is a sticker or price tag, not a card. */
const MIN_COVERAGE = 0.006;
const LONE_MIN_COVERAGE = 0.04;
/** A card-shaped shape inside another this big (by area) is the card in its toploader or sleeve. */
const HOLDER_RATIO = 0.6;

type Cv = typeof import("@techstark/opencv-js");
let loading: Promise<Cv> | null = null;
/** OpenCV's WebAssembly build, loaded once per process (about 60 ms). */
export function loadCv(): Promise<Cv> {
    // The package's default export is a promise of the ready module in recent builds, the module itself in older ones.
    loading ??= import("@techstark/opencv-js").then(async module => {
        const cv = await (module.default as unknown as Promise<Cv & { onRuntimeInitialized?: () => void }>);
        if (typeof cv.Mat === "function") return cv;
        return new Promise<Cv>(resolve => { cv.onRuntimeInitialized = () => resolve(cv); });
    });
    return loading;
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export function polygonArea(points: Point[]): number {
    let sum = 0;
    for (let i = 0; i < points.length; i++) { const a = points[i]!, b = points[(i + 1) % points.length]!; sum += a.x * b.y - b.x * a.y; }
    return Math.abs(sum) / 2;
}
const centroid = (points: Point[]): Point => ({ x: points.reduce((s, p) => s + p.x, 0) / points.length, y: points.reduce((s, p) => s + p.y, 0) / points.length });

/** Puts four corners in top-left, top-right, bottom-right, bottom-left order with the long side vertical,
 * so every crop comes out portrait. */
export function orderQuad(points: Point[]): Quad {
    const center = centroid(points);
    const around = [...points].sort((a, b) => Math.atan2(a.y - center.y, a.x - center.x) - Math.atan2(b.y - center.y, b.x - center.x));
    // Clockwise on screen from the corner nearest the top-left.
    let start = 0;
    around.forEach((point, index) => { if (point.x + point.y < around[start]!.x + around[start]!.y) start = index; });
    let quad = [0, 1, 2, 3].map(i => around[(start + i) % 4]!) as Quad;
    const top = (distance(quad[0], quad[1]) + distance(quad[3], quad[2])) / 2, side = (distance(quad[0], quad[3]) + distance(quad[1], quad[2])) / 2;
    if (top > side) quad = [quad[3], quad[0], quad[1], quad[2]];
    return quad;
}
export function quadAspect(quad: Quad): number {
    const top = (distance(quad[0], quad[1]) + distance(quad[3], quad[2])) / 2, side = (distance(quad[0], quad[3]) + distance(quad[1], quad[2])) / 2;
    return Math.min(top, side) / Math.max(top, side);
}
/** The corner angles stay near square: a real card seen from above, not a sliver or a kite. */
function squareEnough(quad: Quad): boolean {
    for (let i = 0; i < 4; i++) {
        const a = quad[(i + 3) % 4], b = quad[i], c = quad[(i + 1) % 4];
        const v1 = { x: a.x - b.x, y: a.y - b.y }, v2 = { x: c.x - b.x, y: c.y - b.y };
        const cos = (v1.x * v2.x + v1.y * v2.y) / (Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y));
        if (Math.abs(cos) > 0.34) return false; // outside about 70 to 110 degrees
    }
    return true;
}
export function classify(aspect: number): ItemKind | null {
    if (aspect >= CARD_ASPECT[0] && aspect <= CARD_ASPECT[1]) return "card";
    if (aspect >= SLAB_ASPECT[0] && aspect < SLAB_ASPECT[1]) return "slab";
    return null;
}

/** Whether a point lies inside a convex quad. */
function inside(point: Point, quad: Quad): boolean {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
        const a = quad[i]!, b = quad[(i + 1) % 4]!;
        const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
        if (cross !== 0) { if (sign && Math.sign(cross) !== sign) return false; sign = Math.sign(cross); }
    }
    return true;
}
/** Share of `inner` that lies inside `outer`, sampled on a grid: plenty for choosing between overlapping shapes. */
export function overlapShare(inner: Quad, outer: Quad): number {
    let hits = 0, total = 0;
    for (let u = 0.05; u < 1; u += 0.1) for (let v = 0.05; v < 1; v += 0.1) {
        const top = { x: inner[0].x + (inner[1].x - inner[0].x) * u, y: inner[0].y + (inner[1].y - inner[0].y) * u };
        const bottom = { x: inner[3].x + (inner[2].x - inner[3].x) * u, y: inner[3].y + (inner[2].y - inner[3].y) * u };
        total++;
        if (inside({ x: top.x + (bottom.x - top.x) * v, y: top.y + (bottom.y - top.y) * v }, outer)) hits++;
    }
    return hits / total;
}

/** Reduces overlapping shapes to one per item. Pure, so it is tested without OpenCV. */
export function chooseItems(candidates: Detection[]): Detection[] {
    // A shape around two or more separate card-sized shapes is a group of cards (the outline of the
    // whole spread, or a row in a binder page), never one item.
    const group = (outer: Detection) => {
        // Only card-shaped parts count: a card's own artwork and text boxes are not two cards.
        const parts = candidates.filter(inner => inner !== outer && inner.kind === "card" && inner.coverage < outer.coverage * HOLDER_RATIO && inner.coverage > outer.coverage * 0.02
            && overlapShare(inner.quad, outer.quad) >= 0.85);
        return parts.some((a, i) => parts.some((b, j) => j > i && overlapShare(a.quad, b.quad) < 0.2 && overlapShare(b.quad, a.quad) < 0.2
            && Math.min(a.coverage, b.coverage) > Math.max(a.coverage, b.coverage) / 2));
    };
    const sorted = candidates.filter(candidate => !group(candidate)).sort((a, b) => b.coverage - a.coverage);
    let kept: Detection[] = [];
    for (const candidate of sorted) {
        let drop = false;
        const next: Detection[] = [];
        for (const item of kept) {
            const within = overlapShare(candidate.quad, item.quad), ratio = candidate.coverage / item.coverage;
            if (within < 0.5 && overlapShare(item.quad, candidate.quad) < 0.5) { next.push(item); continue; }
            // The same item found twice, or a card in its toploader or sleeve: keep the card itself.
            if (within >= 0.85 && ratio >= HOLDER_RATIO && item.kind === "card" && candidate.kind === "card") { next.push(candidate); drop = true; continue; }
            // Anything else overlapping a kept item (the card in a slab, the artwork box, a slab's label) is part of it.
            next.push(item); drop = true;
        }
        if (!drop) next.push(candidate);
        // A holder swap can leave the same card in twice; keep one.
        kept = next.filter((item, index) => next.findIndex(other => other === item) === index);
    }
    // Items of one kind on one sheet are about the same size: a much smaller one is a sticker, a coin,
    // glare, or a card's artwork box whose card outline was missed.
    const median = (kind: ItemKind) => {
        const areas = kept.filter(item => item.kind === kind).map(item => item.coverage).sort((a, b) => a - b);
        return areas[Math.floor(areas.length / 2)] ?? 0;
    };
    const medians = { card: median("card"), slab: median("slab") };
    // One item alone in a photo is shot up close; a speck of a few percent is a sticker or a letter, not a card.
    if (kept.length === 1 && kept[0]!.coverage < LONE_MIN_COVERAGE) return [];
    // A slab is about twice a bare card's area, so a "slab" smaller than the cards beside it is a piece of something else.
    return kept.filter(item => item.coverage >= medians[item.kind] * 0.5 && (item.kind === "card" || !medians.card || item.coverage >= medians.card * 1.2));
}

/** Whether a side of the quad runs along the photo's edge: the photo cut that item off, or the shape is the frame itself. */
export function touchesFrame(quad: Quad, width: number, height: number): boolean {
    const margin = Math.max(3, Math.min(width, height) * 0.012);
    const near = (p: Point) => ({ left: p.x < margin, right: p.x > width - 1 - margin, top: p.y < margin, bottom: p.y > height - 1 - margin });
    return quad.some((point, i) => {
        const a = near(point), b = near(quad[(i + 1) % 4]!);
        return a.left && b.left || a.right && b.right || a.top && b.top || a.bottom && b.bottom;
    });
}

function quadsFromContours(cv: Cv, contours: InstanceType<Cv["MatVector"]>, width: number, height: number, out: Detection[]) {
    const area = width * height;
    for (let i = 0; i < contours.size(); i++) {
        const contour = contours.get(i);
        const hull = new cv.Mat(), approx = new cv.Mat();
        try {
            cv.convexHull(contour, hull, false, true);
            const hullArea = cv.contourArea(hull);
            if (hullArea < area * MIN_COVERAGE || hullArea > area * 0.97) continue;
            cv.approxPolyDP(hull, approx, 0.02 * cv.arcLength(hull, true), true);
            let points: Point[] | null = null;
            if (approx.rows === 4) points = Array.from({ length: 4 }, (_, k) => ({ x: approx.data32S[k * 2]!, y: approx.data32S[k * 2 + 1]! }));
            else {
                // Rounded corners or a bent edge give more than four points; a near-rectangular hull is still a card.
                const rect = cv.minAreaRect(hull);
                if (hullArea / (rect.size.width * rect.size.height) > 0.9) {
                    const angle = rect.angle * Math.PI / 180, w = rect.size.width / 2, h = rect.size.height / 2;
                    points = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([dx, dy]) => ({
                        x: rect.center.x + dx! * Math.cos(angle) - dy! * Math.sin(angle), y: rect.center.y + dx! * Math.sin(angle) + dy! * Math.cos(angle) }));
                }
            }
            if (!points) continue;
            const quad = orderQuad(points);
            const quadArea = polygonArea(quad);
            // The outline must fill its four corners: an L-shaped clump of two cards does not.
            if (hullArea / quadArea < 0.88 || !squareEnough(quad) || touchesFrame(quad, width, height)) continue;
            const aspect = quadAspect(quad), kind = classify(aspect);
            if (kind) out.push({ quad, kind, aspect, coverage: quadArea / area });
        } finally { hull.delete(); approx.delete(); contour.delete(); }
    }
}

/** Every card or slab in the photo, in its own coordinates, left to right in rows. */
export async function detectItems(image: RgbImage): Promise<Detection[]> {
    const cv = await loadCv();
    const { width, height } = image, area = width * height;
    const mats: Mat[] = [];
    const mat = <T extends Mat>(value: T) => { mats.push(value); return value; };
    const candidates: Detection[] = [];
    try {
        const rgb = mat(new cv.Mat(height, width, cv.CV_8UC3));
        rgb.data.set(image.data);
        const gray = mat(new cv.Mat()), blurred = mat(new cv.Mat());
        cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
        cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0);
        const kernel = mat(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5)));

        // Edges, at a few strengths: soft edges (a toploader on wood) need a low threshold, busy backgrounds a high one.
        const sorted = Uint8Array.from(blurred.data).sort(), median = sorted[sorted.length >> 1]!;
        const small = mat(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3)));
        for (const sigma of [0.33, 0.66, 1]) for (const join of [null, small, kernel]) {
            const edges = mat(new cv.Mat()), closed = mat(new cv.Mat());
            cv.Canny(blurred, edges, Math.max(5, (1 - sigma) * median * 0.6), Math.min(255, (1 + sigma) * median * 0.9));
            // Unjoined edges keep touching cards apart; joined ones close the gaps glare leaves in an outline.
            if (join) cv.morphologyEx(edges, closed, cv.MORPH_CLOSE, join); else edges.copyTo(closed);
            const contours = new cv.MatVector(), hierarchy = mat(new cv.Mat());
            cv.findContours(closed, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
            quadsFromContours(cv, contours, width, height, candidates);
            contours.delete();
        }

        // Foreground against the background: the border of the photo is mostly mat or table.
        const lab = mat(new cv.Mat());
        cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
        const border = Math.max(4, Math.round(Math.min(width, height) * 0.03));
        const samples: number[][] = [[], [], []];
        for (let y = 0; y < height; y += 3) for (let x = 0; x < width; x += 3) {
            if (x >= border && x < width - border && y >= border && y < height - border) continue;
            const offset = (y * width + x) * 3;
            for (let c = 0; c < 3; c++) samples[c]!.push(lab.data[offset + c]!);
        }
        const background = samples.map(values => values.sort((a, b) => a - b)[values.length >> 1]!);
        const difference = mat(new cv.Mat(height, width, cv.CV_8UC1));
        for (let p = 0, q = 0; p < area; p++, q += 3) {
            const d = Math.hypot(lab.data[q]! - background[0]!, 1.5 * (lab.data[q + 1]! - background[1]!), 1.5 * (lab.data[q + 2]! - background[2]!));
            difference.data[p] = Math.min(255, d);
        }
        for (const threshold of [0, 40]) {
            const mask = mat(new cv.Mat()), opened = mat(new cv.Mat());
            if (threshold === 0) cv.threshold(difference, mask, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
            else cv.threshold(difference, mask, threshold, 255, cv.THRESH_BINARY);
            cv.morphologyEx(mask, opened, cv.MORPH_OPEN, kernel);
            cv.morphologyEx(opened, mask, cv.MORPH_CLOSE, kernel, new cv.Point(-1, -1), 2);
            const contours = new cv.MatVector(), hierarchy = mat(new cv.Mat());
            cv.findContours(mask, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
            quadsFromContours(cv, contours, width, height, candidates);
            contours.delete();
        }
    } finally { for (const item of mats) item.delete(); }
    return readingOrder(chooseItems(candidates));
}

/** Left to right in rows, top row first, the way the cards lie on the mat. */
export function readingOrder<T extends { quad: Quad }>(items: T[]): T[] {
    const placed = items.map(item => ({ item, center: centroid(item.quad), height: Math.abs(item.quad[3].y - item.quad[0].y) }))
        .sort((a, b) => a.center.y - b.center.y);
    const rows: typeof placed[] = [];
    for (const entry of placed) {
        const row = rows.at(-1);
        // Same row while its center sits within half a card height of the row's first card.
        if (row && Math.abs(entry.center.y - row[0]!.center.y) < Math.max(entry.height, row[0]!.height) / 2) row.push(entry);
        else rows.push([entry]);
    }
    return rows.flatMap(row => row.sort((a, b) => a.center.x - b.center.x).map(entry => entry.item));
}

/** Row and column (from 1) of each item in reading order. */
export function gridPositions(quads: Quad[]): { row: number; column: number }[] {
    const positions: { row: number; column: number }[] = [];
    let row = 0, column = 0, rowY = -Infinity, rowHeight = 0;
    for (const quad of quads) {
        const center = centroid(quad), height = Math.abs(quad[3].y - quad[0].y);
        if (Math.abs(center.y - rowY) >= Math.max(height, rowHeight) / 2) { row++; column = 0; rowY = center.y; rowHeight = height; }
        positions.push({ row, column: ++column });
    }
    return positions;
}

/** Pushes each corner outward from the center by a share of the item's size, so a crop keeps the
 * whole edge and every corner (the parts a grader looks at hardest) with a thin border of background. */
export function expandQuad(quad: Quad, share: number, bounds: { width: number; height: number }): Quad {
    const center = centroid(quad);
    return quad.map(point => ({
        x: Math.min(bounds.width - 1, Math.max(0, center.x + (point.x - center.x) * (1 + share))),
        y: Math.min(bounds.height - 1, Math.max(0, center.y + (point.y - center.y) * (1 + share))),
    })) as Quad;
}

/** Straightens one item into its own upright image at the photo's full resolution. */
export async function warpQuad(image: RgbImage, quad: Quad): Promise<RgbImage> {
    const cv = await loadCv();
    const width = Math.round(Math.max(distance(quad[0], quad[1]), distance(quad[3], quad[2])));
    const height = Math.round(Math.max(distance(quad[0], quad[3]), distance(quad[1], quad[2])));
    const source = new cv.Mat(image.height, image.width, cv.CV_8UC3), output = new cv.Mat();
    const from = cv.matFromArray(4, 1, cv.CV_32FC2, quad.flatMap(point => [point.x, point.y]));
    const to = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, width - 1, 0, width - 1, height - 1, 0, height - 1]);
    const transform = cv.getPerspectiveTransform(from, to);
    try {
        source.data.set(image.data);
        cv.warpPerspective(source, output, transform, new cv.Size(width, height), cv.INTER_CUBIC, cv.BORDER_REPLICATE);
        return { data: Uint8Array.from(output.data), width, height };
    } finally { source.delete(); output.delete(); from.delete(); to.delete(); transform.delete(); }
}
