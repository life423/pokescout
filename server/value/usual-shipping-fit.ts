import { median } from "../../shared/median.ts";
import { curveAt, type ShippingCurve } from "../../shared/usual-shipping.ts";

// Learns the shipping buyers usually pay at each price from saved listings. How many points the line gets is chosen on cards it
// wasn't drawn from, so nothing here is set by hand. Every card counts the same, however many of its listings were saved.

export interface ShippingSeen {
    card: string;
    itemId: string;
    /** Dollars: what the card is worth, or the item price where no worth was saved. */
    price: number;
    /** Dollars. Null when eBay gave none; such a listing teaches nothing and is only counted. */
    shipping: number | null;
}
type Point = { card: string; x: number; y: number; weight: number };

/** One row per listing, with its card's weight shared between that card's listings. */
export function shippingPoints(rows: readonly ShippingSeen[]): Point[] {
    const seen = new Map<string, ShippingSeen & { shipping: number }>();
    for (const row of rows) if (row.shipping !== null && row.shipping >= 0 && row.price > 0) seen.set(row.itemId, { ...row, shipping: row.shipping });
    const kept = [...seen.values()], perCard = new Map<string, number>();
    for (const { card } of kept) perCard.set(card, (perCard.get(card) ?? 0) + 1);
    return kept.map(row => ({ card: row.card, x: Math.log(row.price), y: row.shipping, weight: 1 / perCard.get(row.card)! }));
}

/** Prices that split the listings into equal parts, by weight: where the line may bend. */
function knots(points: readonly Point[], count: number): number[] {
    const sorted = [...points].sort((a, b) => a.x - b.x), total = sorted.reduce((sum, point) => sum + point.weight, 0);
    const at = (share: number) => {
        let running = 0;
        for (const point of sorted) if ((running += point.weight) >= share * total - 1e-9) return point.x;
        return sorted.at(-1)!.x;
    };
    return [...new Set(Array.from({ length: count }, (_, index) => at((index + 0.5) / count)))];
}

/** Solves a small symmetric system by elimination with pivoting. */
function solve(matrix: number[][], right: number[]): number[] {
    const rows = matrix.map((row, index) => [...row, right[index]!]), size = rows.length;
    for (let column = 0; column < size; column++) {
        const pivot = rows.slice(column).reduce((best, row, index) => Math.abs(row[column]!) > Math.abs(rows[best]![column]!) ? index + column : best, column);
        [rows[column], rows[pivot]] = [rows[pivot]!, rows[column]!];
        if (Math.abs(rows[column]![column]!) < 1e-12) throw new Error("Too few listings to draw the shipping line.");
        for (let row = 0; row < size; row++) if (row !== column) {
            const factor = rows[row]![column]! / rows[column]![column]!;
            for (let cell = column; cell <= size; cell++) rows[row]![cell]! -= factor * rows[column]![cell]!;
        }
    }
    return rows.map((row, index) => row[size]! / row[index]!);
}

/** The line through `count` points that misses the listings' shipping by the least, flat before the first and after the last. */
export function drawCurve(points: readonly Point[], count: number): ShippingCurve {
    const xs = knots(points, count), size = xs.length;
    const matrix = xs.map(() => xs.map(() => 0)), right = xs.map(() => 0);
    for (const { x, y, weight } of points) {
        const after = xs.findIndex(knot => knot >= x), parts: [number, number][] = after === 0 ? [[0, 1]] : after < 0 ? [[size - 1, 1]]
            : [[after - 1, (xs[after]! - x) / (xs[after]! - xs[after - 1]!)], [after, (x - xs[after - 1]!) / (xs[after]! - xs[after - 1]!)]];
        for (const [i, a] of parts) { right[i]! += weight * a * y; for (const [j, b] of parts) matrix[i]![j]! += weight * a * b; }
    }
    const curve: ShippingCurve = [];
    for (const [index, shipping] of solve(matrix, right).entries()) {
        const price = Math.exp(xs[index]!), before = curve.at(-1);
        // Shipping may get cheaper as cards get dearer, but never by more than the card gains, or a better copy would be worth less delivered.
        curve.push({ price, shipping: Math.max(0, shipping, before ? before.shipping - before.price * Math.log(price / before.price) : 0) });
    }
    return curve;
}

const FOLDS = 5, MOST_POINTS = 8;
export interface CurveScore { points: number; /** Mean squared miss in dollars on cards left out. */ error: number; /** The same for each card, in one order for every line. */ each: number[] }

/** Each line's miss on cards it never saw. The cards are dealt into the folds in order of name, so a run repeats exactly. */
export function scoreCurves(points: readonly Point[]): CurveScore[] {
    const cards = [...new Set(points.map(point => point.card))].sort(), fold = new Map(cards.map((card, index) => [card, index % FOLDS]));
    return Array.from({ length: MOST_POINTS }, (_, index) => index + 1).flatMap(count => {
        const misses = new Map<string, number>();
        try {
            for (let part = 0; part < FOLDS; part++) {
                const curve = drawCurve(points.filter(point => fold.get(point.card) !== part), count);
                for (const point of points) if (fold.get(point.card) === part)
                    misses.set(point.card, (misses.get(point.card) ?? 0) + point.weight * (point.y - curveAt(curve, Math.exp(point.x))) ** 2);
            }
        } catch { return []; }
        const each = cards.map(card => misses.get(card)!);
        return [{ points: count, error: each.reduce((sum, value) => sum + value, 0) / each.length, each }];
    });
}

/** How much more a line misses by than another on the same cards, and that difference's margin of error. Cards differ far more from
 * each other than two lines do on one card, so only the difference card by card can tell the lines apart. */
export function behind(line: CurveScore, best: CurveScore) {
    const gaps = line.each.map((value, index) => value - best.each[index]!), gap = gaps.reduce((sum, value) => sum + value, 0) / gaps.length;
    return { gap, margin: Math.sqrt(gaps.reduce((sum, value) => sum + (value - gap) ** 2, 0)) / gaps.length };
}

/** The simplest line that can't be told apart from the best one. */
export function fitShipping(rows: readonly ShippingSeen[]) {
    const points = shippingPoints(rows), scores = scoreCurves(points);
    if (!scores.length) throw new Error("Too few listings to learn the usual shipping.");
    const best = scores.reduce((a, b) => b.error < a.error ? b : a), chosen = scores.find(score => { const { gap, margin } = behind(score, best); return gap <= margin; })!;
    return { curve: drawCurve(points, chosen.points), chosen: chosen.points, best, scores, listings: points.length, cards: new Set(points.map(point => point.card)).size,
        unknown: new Set(rows.filter(row => row.shipping === null).map(row => row.itemId)).size, free: points.filter(point => point.y === 0).length, middle: median(points.map(point => point.y)) };
}
