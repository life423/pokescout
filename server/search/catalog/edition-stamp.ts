import sharp from "sharp";

// Finds the printed 1st Edition stamp by its shape, with no AI. The stamp is the same drawing on every card, in
// nearly the same place, so a pattern drawn here from plain geometry is slid over that place and compared.
// Nothing is copied from a card picture: the pattern is a disc, a light "1" and seven letters on an arc.

type Point = readonly [number, number];
/** Letter strokes in a box one unit wide and one tall, y down. */
const LETTERS: Record<string, readonly (readonly Point[])[]> = {
    E: [[[1, 0], [0, 0], [0, 1], [1, 1]], [[0, .5], [.8, .5]]],
    D: [[[0, 0], [.55, 0], [1, .3], [1, .7], [.55, 1], [0, 1], [0, 0]]],
    I: [[[.5, 0], [.5, 1]]],
    T: [[[0, 0], [1, 0]], [[.5, 0], [.5, 1]]],
    O: [[[.5, 0], [.95, .2], [.95, .8], [.5, 1], [.05, .8], [.05, .2], [.5, 0]]],
    N: [[[0, 1], [0, 0], [1, 1], [1, 0]]],
};
/** All sizes are in disc radiuses. */
const ARC = { middle: 1.64, height: .56, width: .42, stroke: .1, from: 173, to: 7 };
const STROKES: (readonly [Point, Point])[] = [..."EDITION"].flatMap((letter, index) => {
    const angle = (ARC.from + (ARC.to - ARC.from) * index / 6) * Math.PI / 180;
    const up: Point = [Math.cos(angle), -Math.sin(angle)], along: Point = [Math.sin(angle), Math.cos(angle)];
    const place = ([x, y]: Point): Point => {
        const side = (x - .5) * ARC.width, out = ARC.middle + (.5 - y) * ARC.height;
        return [up[0] * out + along[0] * side, up[1] * out + along[1] * side];
    };
    return LETTERS[letter]!.flatMap(line => line.slice(1).map((end, at) => [place(line[at]!), place(end)] as const));
});
const ONE: readonly (readonly [Point, Point])[] = [[[.04, -.55], [.04, .55]], [[.04, -.55], [-.2, -.38]], [[-.22, .55], [.28, .55]]];

function near([x, y]: Point, [[ax, ay], [bx, by]]: readonly [Point, Point]) {
    const dx = bx - ax, dy = by - ay, along = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(x - ax - along * dx, y - ay - along * dy);
}
/** Ink at a point of the stamp: 1 is black, 0 is the card behind it. */
export const stampInk = (x: number, y: number) => Math.hypot(x, y) <= 1 ? ONE.some(line => near([x, y], line) <= .1) ? 0 : 1
    : STROKES.some(line => near([x, y], line) <= ARC.stroke) ? 1 : 0;

interface Pattern { width: number; height: number; values: Float64Array; norm: number; letters: number[] }
/** The stamp's pattern for a disc of this many pixels, softened like a small scan. */
function pattern(radius: number): Pattern {
    const left = -2.1, top = -2.05, width = Math.ceil(4.2 * radius), height = Math.ceil(3.2 * radius), values = new Float64Array(width * height), parts = 5, letters: number[] = [];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        let ink = 0;
        // Each pixel averages an area a little over two pixels wide.
        for (let j = 0; j < parts; j++) for (let i = 0; i < parts; i++)
            ink += stampInk(left + (x + .5 + (i / (parts - 1) - .5) * 2.2) / radius, top + (y + .5 + (j / (parts - 1) - .5) * 2.2) / radius);
        values[y * width + x] = -ink / (parts * parts);
        const away = Math.hypot(left + (x + .5) / radius, top + (y + .5) / radius);
        if (away > 1.2 && away < 2.1 && top + y / radius < .4) letters.push(y * width + x);
    }
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    let norm = 0;
    for (let at = 0; at < values.length; at++) { values[at]! -= mean; norm += values[at]! ** 2; }
    return { width, height, values, norm: Math.sqrt(norm), letters };
}

const CARD_WIDTH = 600;
/** Where the stamp is printed, as shares of the card: below the artwork's left corner (Pokemon), low on the left (Trainers)
 * and in the top right corner (Energy). */
const PLACES = [{ left: .01, top: .5, width: .16, height: .1 }, { left: .12, top: .87, width: .16, height: .08 }, { left: .78, top: .04, width: .18, height: .085 }];
/** The disc carries most of the match, so a plain dot would pass without this. The weakest real stamp's letters matched .38. */
const LETTERS_SEEN = .25;
let patterns: Pattern[] | undefined;

/** How alike two sets of pixels are, whatever their brightness and contrast. */
function likeness(first: number[], second: number[]) {
    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length, a = mean(first), b = mean(second);
    let product = 0, one = 0, two = 0;
    for (let at = 0; at < first.length; at++) { const x = first[at]! - a, y = second[at]! - b; product += x * y; one += x * x; two += y * y; }
    return one && two ? product / Math.sqrt(one * two) : 0;
}

/** How closely the picture matches the stamp where one would be printed: 1 is identical, 0 is unrelated. */
export async function stampMatch(bytes: Uint8Array): Promise<number> {
    const { data, info } = await sharp(bytes).flatten({ background: "#fff" }).resize({ width: CARD_WIDTH, kernel: "cubic" }).greyscale().raw().toBuffer({ resolveWithObject: true });
    patterns ??= [8.8, 9.4, 10, 10.6, 11.2, 11.8].map(pattern);
    let whole = 0, letters = 0;
    for (const place of PLACES) for (const { width, height, values, norm, letters: ring } of patterns) {
        const right = Math.min(info.width, Math.round((place.left + place.width) * info.width)) - width;
        const bottom = Math.min(info.height, Math.round((place.top + place.height) * info.height)) - height;
        for (let y = Math.round(place.top * info.height); y <= bottom; y++) for (let x = Math.round(place.left * info.width); x <= right; x++) {
            let sum = 0, squares = 0, product = 0;
            for (let j = 0, at = 0; j < height; j++) for (let i = 0, from = ((y + j) * info.width + x) * info.channels; i < width; i++, at++, from += info.channels) {
                const value = data[from]!;
                sum += value; squares += value * value; product += value * values[at]!;
            }
            const spread = squares - sum * sum / values.length;
            // A flat patch has no shape to compare.
            const match = spread > values.length * 25 ? product / (norm * Math.sqrt(spread)) : 0;
            if (match <= whole) continue;
            whole = match;
            letters = likeness(ring.map(at => values[at]!), ring.map(at => data[((y + Math.floor(at / width)) * info.width + x + at % width) * info.channels]!));
        }
    }
    return letters >= LETTERS_SEEN ? whole : 0;
}
