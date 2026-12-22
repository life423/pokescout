import type { LumaFrame } from "./quality.ts";

// Compare the print, away from the shared border. Within a small tile, a
// modest perspective or rotation change is approximately a translation.
// Positive normalized correlation discounts linear changes of exposure.
// These conservative thresholds are screening heuristics, not face labels.
const RADIUS = 4, AREA = (2 * RADIUS + 1) ** 2, MIN_ENERGY = AREA * 8 ** 2;
const CENTRES = [.22, .41, .59, .78];

type Hit = { x: number; y: number; dx: number; dy: number };

function patchMatch(a: LumaFrame, b: LumaFrame, x: number, y: number, range: number): Hit | false | null {
    let sum = 0, squares = 0;
    for (let j = -RADIUS; j <= RADIUS; j++) for (let i = -RADIUS; i <= RADIUS; i++) {
        const p = a.data[(y + j) * a.width + x + i]!;
        sum += p; squares += p * p;
    }
    const energy = squares - sum * sum / AREA;
    if (energy < MIN_ENERGY) return null;
    const bx = Math.round(x * b.width / a.width), by = Math.round(y * b.height / a.height);
    let best = -Infinity, hit: Hit | false = false, comparable = false;
    for (let dy = -range; dy <= range; dy++) for (let dx = -range; dx <= range; dx++) {
        let total = 0, power = 0, product = 0;
        for (let j = -RADIUS; j <= RADIUS; j++) {
            const start = (y + j) * a.width + x, at = (by + dy + j) * b.width + bx + dx;
            for (let i = -RADIUS; i <= RADIUS; i++) {
                const p = b.data[at + i]!;
                total += p; power += p * p; product += p * a.data[start + i]!;
            }
        }
        const other = power - total * total / AREA;
        if (other < MIN_ENERGY) continue;
        comparable = true;
        const similarity = (product - total * sum / AREA) / Math.sqrt(energy * other);
        // Prefer nearby matches for repeating artwork.
        const score = similarity - .00015 * (dx * dx + dy * dy);
        if (similarity >= .94 && score > best) {
            hit = { x, y, dx, dy };
            best = score;
        }
    }
    // A textureless candidate supplies no evidence of a different print.
    return comparable ? hit : null;
}

/** Only a strong match blocks a manual shot. Inconclusive frames need
 * a manual shutter. Even a clear difference cannot establish identity. */
export function likelySamePrint(a: LumaFrame, b: LumaFrame): boolean | null {
    const min = Math.min(a.width, a.height, b.width, b.height);
    const compatible = (x: number, y: number) => Math.abs(x - y) <= .15 * Math.max(x, y);
    if (min < 56 || !compatible(a.width, b.width) || !compatible(a.height, b.height)) return null;
    const range = Math.min(14, Math.floor(min * .1));
    const forward = compareTiles(a, b, range);
    // A textured patch near an otherwise blank target can make a one-way
    // comparison look decisive. Require agreement in either capture order.
    return forward !== null && forward === compareTiles(b, a, range) ? forward : null;
}

function compareTiles(a: LumaFrame, b: LumaFrame, range: number): boolean | null {
    const hits: Hit[] = [];
    let misses = 0;
    for (const v of CENTRES) for (const u of CENTRES) {
        const match = patchMatch(a, b, Math.round(u * a.width), Math.round(v * a.height), range);
        if (match) hits.push(match);
        if (match === false) misses++;
    }
    if (hits.length + misses < 8) return null;
    if (hits.length < 4) return false;
    if (hits.length < 8) return null;
    // Nearby patches on one card must move together. Allow a little
    // rotation and scale change, and require support in every quadrant.
    const consistent = hits.filter(h => hits.filter(k =>
        Math.hypot(k.dx - h.dx, k.dy - h.dy) <= 3 + .18 * Math.hypot(k.x - h.x, k.y - h.y)
    ).length >= .75 * hits.length);
    const quadrants = new Set(consistent.map(h => Number(h.x > a.width / 2) + 2 * Number(h.y > a.height / 2)));
    return quadrants.size === 4 && consistent.length >= Math.max(8, .75 * (hits.length + misses)) ? true : null;
}
