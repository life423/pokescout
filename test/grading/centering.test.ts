import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { FRAME, applyView, frameOfPicture, joinViews, viewBetween, type Borders } from "../../server/grading/card-borders.ts";
import { readCentering } from "../../server/grading/centering-read.ts";
import { centeringLimit, createCentering } from "../../server/grading/centering.ts";
import { centeringMatters, withCentering } from "../../server/grading/photo-grade.ts";

// Drawn cards: a yellow border around a frame full of random shapes, so no real card or photo is needed.
type Rgb = readonly [number, number, number];
const random = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
function artwork(seed: number) {
    const next = random(seed), shapes = Array.from({ length: 260 }, () => ({ x: next() * FRAME.width, y: next() * FRAME.height, w: 0.8 + next() * 5, h: 0.8 + next() * 5, round: next() > 0.5,
        color: [next() * 200, next() * 160, 60 + next() * 190] as Rgb }));
    // Painted once on a fine grid, because the photos below look up millions of points.
    const grid = 12, wide = Math.ceil(FRAME.width * grid) + 1, tall = Math.ceil(FRAME.height * grid) + 1, painted: Rgb[] = new Array(wide * tall).fill([70, 120, 150]);
    for (const s of shapes) for (let y = Math.max(0, Math.floor((s.y - s.h) * grid)); y < Math.min(tall, (s.y + s.h) * grid); y++) for (let x = Math.max(0, Math.floor((s.x - s.w) * grid)); x < Math.min(wide, (s.x + s.w) * grid); x++) {
        const dx = (x / grid - s.x) / s.w, dy = (y / grid - s.y) / s.h;
        if (s.round ? dx * dx + dy * dy < 0.3 : Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) painted[y * wide + x] = s.color;
    }
    return (x: number, y: number): Rgb => painted[Math.round(y * grid) * wide + Math.round(x * grid)]!;
}
/** A photo of a card whose left and top borders are given in millimeters, seen through four corners in pixels. */
async function photograph(art: ReturnType<typeof artwork>, left: number, top: number, corners: [number, number][], width: number, height: number, background: Rgb = [60, 62, 66]) {
    const view = viewBetween(corners, [[0, 0], [63, 0], [63, 88], [0, 88]])!, data = new Uint8Array(width * height * 3);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const sum = [0, 0, 0];
        for (const [dx, dy] of [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]]) {
            const [cx, cy] = applyView(view, x + dx!, y + dy!), fx = cx - left, fy = cy - top;
            const color = cx < 0 || cy < 0 || cx > 63 || cy > 88 ? background : fx < 0 || fy < 0 || fx > FRAME.width || fy > FRAME.height ? [238, 200, 60] as Rgb : art(fx, fy);
            for (let c = 0; c < 3; c++) sum[c]! += color[c]! / 4;
        }
        data.set(sum, (y * width + x) * 3);
    }
    return sharp(data, { raw: { width, height, channels: 3 } }).jpeg({ quality: 88 }).toBuffer();
}
const picture = (art: ReturnType<typeof artwork>) => photograph(art, 3.1, 3.6, [[0, 0], [600, 0], [600, 838], [0, 838]], 600, 838);
const flat: [number, number][] = [[80, 70], [710, 70], [710, 950], [80, 950]], tilted: [number, number][] = [[95, 120], [690, 80], [735, 930], [60, 965]];

test("measures known borders in a flat and in a tilted photo", async () => {
    const art = artwork(7), clean = await picture(art);
    for (const [left, top, corners] of [[3.1, 3.6, flat], [2.3, 3.6, tilted], [3.9, 4.6, tilted]] as const) {
        const found = await readCentering(await photograph(art, left, top, corners as [number, number][], 800, 1040), clean) as Borders;
        assert.equal(typeof found, "object", String(found));
        assert.ok(Math.abs(found.left - left) < 0.1 && Math.abs(found.top - top) < 0.12, JSON.stringify(found));
        assert.ok(found.leftRight >= 50 && found.topBottom >= 50);
    }
});

test("says nothing when the borders can't be trusted", async () => {
    const art = artwork(7), clean = await picture(art);
    // Cut at the card's own edge, so nobody can tell how much border there was.
    const cut = await sharp(await photograph(art, 2.3, 3.6, flat, 800, 1040)).extract({ left: 82, top: 60, width: 640, height: 900 }).jpeg().toBuffer();
    assert.equal(typeof await readCentering(cut, clean), "string");
    assert.equal(await readCentering(await photograph(artwork(99), 3.1, 3.6, flat, 800, 1040), clean), "no-match");
    // A card without the plain yellow frame.
    const plain = await sharp({ create: { width: 600, height: 838, channels: 3, background: "#888" } }).png().toBuffer();
    assert.equal(await readCentering(await photograph(art, 3.1, 3.6, flat, 800, 1040), plain), "picture");
    // A mat of the border's own color hides the card's edge.
    assert.equal(typeof await readCentering(await photograph(art, 2.3, 3.6, flat, 800, 1040, [238, 200, 60]), clean), "string");
});

test("a picture cropped inside the card still gives its frame", async () => {
    const clean = await sharp(await picture(artwork(3))).extract({ left: 12, top: 16, width: 576, height: 806 }).raw().toBuffer({ resolveWithObject: true });
    const frame = frameOfPicture({ data: clean.data, width: clean.info.width, height: clean.info.height })!;
    const [x, y] = applyView(frame, 0, 0);
    assert.ok(Math.abs(x - (3.1 * 600 / 63 - 12)) < 1.5 && Math.abs(y - (3.6 * 838 / 88 - 16)) < 1.5, `${x}, ${y}`);
});

test("views join and undo each other", () => {
    const square = [[0, 0], [1, 0], [1, 1], [0, 1]] as const, there = viewBetween(square, [[5, 5], [40, 8], [44, 60], [2, 50]])!, back = viewBetween([[5, 5], [40, 8], [44, 60], [2, 50]], square)!;
    const [x, y] = applyView(joinViews(back, there), 0.3, 0.8);
    assert.ok(Math.abs(x - 0.3) < 1e-9 && Math.abs(y - 0.8) < 1e-9);
    assert.equal(viewBetween([[0, 0], [1, 1], [2, 2], [3, 3]], square), null);
});

test("the limits start past 57.5 and past 62.5, on the worse of the two directions", () => {
    const limits = [[50, 57.5], [57.6, 50], [51, 62.5], [62.6, 58]].map(([leftRight, topBottom]) => centeringLimit({ leftRight: leftRight!, topBottom: topBottom! }));
    assert.deepEqual(limits, [10, 9, 9, 8]);
});

test("a measurement only lowers a grade", () => {
    const ten = { status: "graded" as const, psa: 10, cgc: 10 };
    assert.deepEqual(withCentering(ten, { leftRight: 58, topBottom: 50 }), { ...ten, psa: 9, cgc: 9.5 });
    assert.deepEqual(withCentering(ten, { leftRight: 50, topBottom: 63 }), { ...ten, psa: 8, cgc: 8.5 });
    assert.equal(withCentering(ten, null), ten);
    assert.equal(withCentering(ten, { leftRight: 50, topBottom: 50 }), ten);
    const five = { status: "graded" as const, psa: 5, cgc: 5.5 };
    assert.deepEqual(withCentering(five, { leftRight: 70, topBottom: 50 }), five);
    assert.deepEqual([ten, { ...ten, psa: 8, cgc: 9 }, { ...ten, psa: 8, cgc: 8.5 }, { ...ten, status: "retake" as const }].map(centeringMatters), [true, true, false, false]);
});

const card = { name: "Test", number: "1/102", set: "Base Set" }, front = "data:image/jpeg;base64,AAAA";
const borders: Borders = { leftRight: 60, topBottom: 51, left: 2.5, right: 3.7, top: 3.6, bottom: 3.7 };
test("tries the other printing's picture, and measures the same photo once", async () => {
    const tried: string[] = [];
    const measure = createCentering({ pictures: async () => ["gone", "one", "two"], download: async url => { if (url === "gone") throw new Error("404"); return Buffer.from(url); }, measure: async (_, picture) => { tried.push(Buffer.from(picture).toString()); return tried.length === 1 ? "size" : borders; } });
    assert.deepEqual(await Promise.all([measure(front, card), measure(front, card)]), [borders, borders]);
    assert.deepEqual(tried, ["one", "two"]);
});

test("a grade never fails or waits long for its measurement", async () => {
    const failing = { pictures: async () => ["one"], download: async () => { throw new Error("offline"); } };
    assert.equal(await createCentering(failing)(front, card), null);
    assert.equal(await createCentering({ pictures: async () => ["one"], download: async () => new Uint8Array(1), measure: () => new Promise(() => {}) }, 20)(front, card), null);
    assert.equal(await createCentering({ pictures: async () => { throw new Error("asked"); } })(front, null), null);
    assert.equal(await createCentering({ pictures: async () => [] })(front, card), null);
});

test("the real process measures a photo", async () => {
    const art = artwork(7), clean = await picture(art), photo = await photograph(art, 2.5, 3.6, tilted, 800, 1040);
    const found = await createCentering({ pictures: async () => ["x"], download: async () => clean })(`data:image/jpeg;base64,${photo.toString("base64")}`, card);
    assert.ok(found && found.leftRight > 58 && centeringLimit(found) === 9, JSON.stringify(found));
});
