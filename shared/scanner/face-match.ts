import type { LumaFrame } from "./quality.ts";

// Compare the print, away from the shared border. Within a small tile, a
// modest perspective or rotation change is approximately a translation.
// Positive normalized correlation discounts linear changes of exposure.
// These conservative thresholds are screening heuristics, not face labels.
const RADIUS = 4, AREA = (2 * RADIUS + 1) ** 2, MIN_ENERGY = AREA * 8 ** 2;
const CENTRES = [.22, .41, .59, .78];

function patchMatch(a: LumaFrame, b: LumaFrame, x: number, y: number, range: number): boolean | null {
    let sum = 0, squares = 0;
    for (let j = -RADIUS; j <= RADIUS; j++) for (let i = -RADIUS; i <= RADIUS; i++) {
        const p = a.data[(y + j) * a.width + x + i]!;
        sum += p; squares += p * p;
    }
    const energy = squares - sum * sum / AREA;
    if (energy < MIN_ENERGY) return null;
    const bx = Math.round(x * b.width / a.width), by = Math.round(y * b.height / a.height);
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
        if (other >= MIN_ENERGY && product - total * sum / AREA >= .94 * Math.sqrt(energy * other)) return true;
    }
    return false;
}

/** Only a strong match blocks a manual shot. A miss cannot prove the opposite side. */
export function likelySamePrint(a: LumaFrame, b: LumaFrame): boolean {
    const min = Math.min(a.width, a.height, b.width, b.height);
    if (min < 56 || Math.abs(a.width / b.width - 1) > .15 || Math.abs(a.height / b.height - 1) > .15) return false;
    const range = Math.min(14, Math.floor(min * .1));
    let hits = 0, misses = 0;
    for (const v of CENTRES) for (const u of CENTRES) {
        const match = patchMatch(a, b, Math.round(u * a.width), Math.round(v * a.height), range);
        if (match) hits++;
        if (match === false && ++misses > 4) return false;
    }
    return hits >= 8 && hits >= 3 * misses;
}
