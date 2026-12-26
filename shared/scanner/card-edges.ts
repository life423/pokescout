import type { LumaFrame } from "./quality.ts";

// Finds the card's four edges near the guide. Each side is one straight line, so its brightness and color are
// averaged along the whole line: a small step that holds from end to end is an edge, however grainy the table is,
// and a strong one that comes and goes is artwork.

/** A side's line: where it crosses the middle of the frame, and how far it leans from end to end, in pixels. */
export interface EdgeLine { at: number; lean: number; strength: number; /** The step's sign and size from outside to inside, and which picture showed it. */ step: number; channel: Float32Array }
export const SIDES = ["top", "bottom", "left", "right"] as const;
export type Side = typeof SIDES[number];
export type CardEdges = Record<Side, EdgeLine | null>;

// Tuned on 43 real phone photos of loose cards (a grey mat and a wood table), each reframed 60 to 80 ways.
const MIN_STEP = 9, AGREE = 0.8, SAMPLE = 3, GRAIN = 12, OUTER = 0.25, COLORFUL = 10, UNLIKE = 45, REACH = 0.25, LEANS = [0, -2, 2, -4, 4, -6, 6, -8, 8];

export function cardEdges(frame: LumaFrame, inset: number, reachShare = 0.09): CardEdges {
    const { width, height } = frame, channels = frame.tint ? [frame.data, frame.tint] : [frame.data];
    function side(horizontal: boolean, far: boolean): EdgeLine | null {
        const length = horizontal ? width : height, across = horizontal ? height : width, reach = Math.max(3, Math.round(across * reachShare));
        const guide = Math.round((across - 1) * (far ? 1 - inset : inset)), inward = far ? -1 : 1;
        const index = (along: number, p: number) => horizontal ? p * width + along : along * width + p;
        const lines: (EdgeLine | null)[] = [];
        for (let offset = -reach; offset <= reach; offset++) {
            const at = guide + offset * inward;
            let best: EdgeLine | null = null;
            for (const lean of LEANS) {
                // Both ends of the line, and two pixels either side of it, must be in the picture.
                if (at - Math.abs(lean) / 2 < 2 || at + Math.abs(lean) / 2 > across - 3) continue;
                for (const channel of channels) {
                    let sum = 0, up = 0, down = 0, count = 0, rough = 0;
                    for (let along = Math.round(length * 0.14); along < length * 0.86; along += SAMPLE) {
                        const p = Math.round(at + lean * (along / length - 0.5));
                        const step = (channel[index(along, p + inward)]! + channel[index(along, p + 2 * inward)]! - channel[index(along, p - inward)]! - channel[index(along, p - 2 * inward)]!) / 2;
                        sum += step; count++;
                        if (Math.abs(channel[index(along, p - 2 * inward)]! - channel[index(along - 2, p - 2 * inward)]!) > GRAIN) rough++;
                        if (step > MIN_STEP / 3) up++; else if (step < -MIN_STEP / 3) down++;
                    }
                    const strength = Math.abs(sum / count);
                    if (strength < MIN_STEP || best && strength <= best.strength) continue;
                    if (Math.max(up, down) >= count * AGREE && rough <= count * 0.25) best = { at, lean, strength, step: sum / count, channel };
                }
            }
            lines.push(best);
        }
        // From the outside in: the first clear line is the card's edge, and the frame printed inside it comes later.
        const strongest = Math.max(0, ...lines.map(line => line?.strength ?? 0));
        return lines.find((line, i) => line && line.strength >= strongest * OUTER && line.strength >= (lines[i + 1]?.strength ?? 0) && line.strength >= (lines[i + 2]?.strength ?? 0)) ?? null;
    }
    const edges: CardEdges = { top: side(true, false), bottom: side(true, true), left: side(false, false), right: side(false, true) };
    /** The mean along a side's line, some pixels outside (or, if negative, inside) it, between two shares of its length. */
    const strip = (name: Side, away: number, channel: Float32Array, from = 0.14, to = 0.86) => {
        const horizontal = name === "top" || name === "bottom", length = horizontal ? width : height, across = horizontal ? height : width;
        const { at, lean } = edges[name]!, outward = name === "top" || name === "left" ? -1 : 1;
        let sum = 0, count = 0;
        for (let along = Math.max(0, Math.round(length * from)); along < Math.min(length, length * to); along++) {
            const p = Math.min(across - 1, Math.max(0, Math.round(at + lean * (along / length - 0.5) + away * outward)));
            sum += channel[horizontal ? p * width + along : along * width + p]!; count++;
        }
        return count ? sum / count : 0;
    };
    // Where two sides meet there has to be card, or that corner is covered or missing.
    const gone = new Set<Side>();
    for (const across of ["top", "bottom"] as const) for (const down of ["left", "right"] as const) {
        const row = edges[across], column = edges[down];
        if (!row || !column) continue;
        const right = down === "left" ? 1 : -1, below = across === "top" ? 1 : -1;
        const cornerX = column.at + column.lean * (row.at / height - 0.5), cornerY = row.at + row.lean * (cornerX / width - 0.5);
        const patch = (channel: Float32Array, dx: number, dy: number) => {
            let sum = 0;
            for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++)
                sum += channel[Math.min(height - 1, Math.max(0, Math.round(cornerY + dy * below) + j)) * width + Math.min(width - 1, Math.max(0, Math.round(cornerX + dx * right) + i))]!;
            return sum / 25;
        };
        // The border just inside the corner, between the table beside it and the border further along.
        const likeCard = (edge: EdgeLine, along: "x" | "y") => {
            const table = along === "x" ? patch(edge.channel, 12, -4) : patch(edge.channel, -4, 12);
            return Math.sign(edge.step) * (patch(edge.channel, 5, 5) - table) >= edge.strength * REACH;
        };
        if (!likeCard(row, "x") && !likeCard(column, "y")) gone.add(across);
    }
    for (const name of gone) edges[name] = null;
    const { tint } = frame;
    if (!tint) return edges;
    // When a side of the card is out of the picture, the line found there is the frame printed inside its border. The colored
    // border then lies outside the line, where the table should be: more colorful than the inside, or unlike the other sides.
    const found = SIDES.filter(name => edges[name]), outside = new Map(found.map(name => [name, strip(name, 2, tint)]));
    const usual = [...outside.values()].sort((a, b) => a - b)[Math.floor((found.length - 1) / 2)]!;
    for (const name of found) {
        const color = outside.get(name)!;
        if (Math.abs(color) > Math.abs(strip(name, -3, tint)) + COLORFUL || Math.abs(color - usual) > UNLIKE) edges[name] = null;
    }
    return edges;
}

const COLUMNS = 24, ROWS = 33;
/** The card's picture between its own edges, evened out for light, so two photos compare however each was framed. */
function face(frame: LumaFrame, inset: number): number[] | null {
    const { width, height } = frame, { top, bottom, left, right } = cardEdges(frame, inset);
    if (!top || !bottom || !left || !right) return null;
    const on = (line: EdgeLine, share: number) => line.at + line.lean * (share - 0.5);
    return (frame.tint ? [frame.data, frame.tint] : [frame.data]).flatMap(channel => {
        const cells: number[] = [];
        for (let row = 0; row < ROWS; row++) for (let column = 0; column < COLUMNS; column++) {
            const u = 0.08 + 0.84 * (column + 0.5) / COLUMNS, v = 0.06 + 0.88 * (row + 0.5) / ROWS;
            let x = width * u, y = height * v;
            for (let pass = 0; pass < 2; pass++) {
                x = on(left, y / height) + (on(right, y / height) - on(left, y / height)) * u;
                y = on(top, x / width) + (on(bottom, x / width) - on(top, x / width)) * v;
            }
            let sum = 0;
            for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++)
                sum += channel[Math.min(height - 1, Math.max(0, Math.round(y) + j)) * width + Math.min(width - 1, Math.max(0, Math.round(x) + i))]!;
            cells.push(sum / 25);
        }
        const mean = cells.reduce((a, b) => a + b) / cells.length;
        const spread = Math.sqrt(cells.reduce((sum, value) => sum + (value - mean) ** 2, 0) / cells.length) || 1;
        return cells.map(value => (value - mean) / spread);
    });
}

/** Whether two photos show the same side of a card. Null when it's a close call, or when either doesn't
 * show all four edges to line up by. */
export function sameSide(a: LumaFrame, b: LumaFrame, inset: number): boolean | null {
    const first = face(a, inset), second = first && face(b, inset);
    if (!first || !second || first.length !== second.length) return null;
    // Real photos of one side agreed by .58 or more, and a front with its own back by .25 or less.
    const agree = first.reduce((sum, value, i) => sum + value * second[i]!, 0) / first.length;
    return agree > 0.5 ? true : agree < 0.3 ? false : null;
}

/** How far the picture slid between two frames, in pixels, up to three each way. A hand always drifts a little. */
export function handShift(a: LumaFrame, b: LumaFrame): number | null {
    if (a.width !== b.width || a.height !== b.height) return null;
    const { width, height } = a, reach = 3;
    let best = Infinity, shift = 0;
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
        let sum = 0;
        for (let y = reach + 1; y < height - reach; y += 5) for (let x = reach + 1; x < width - reach; x += 3)
            sum += Math.abs(a.data[y * width + x]! - b.data[(y + dy) * width + x + dx]!);
        if (sum < best || sum === best && Math.hypot(dx, dy) < shift) { best = sum; shift = Math.hypot(dx, dy); }
    }
    return shift;
}
