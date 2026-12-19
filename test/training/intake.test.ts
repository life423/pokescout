import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { chooseItems, classify, detectItems, orderQuad, quadAspect, readingOrder, touchesFrame, type Detection, type Point, type Quad, type RgbImage } from "../../server/training/detect.ts";
import { fromPhotoLabel, isCloseUp, runIntake } from "../../server/training/intake.ts";
import { readFinder, readLabel } from "../../server/training/model.ts";
import { createTrainingStore } from "../../server/training/store.ts";
import { effectiveLabel, parseFolderHints, parseReview } from "../../shared/training.ts";

// ---- Synthetic photos: cards on a dark mat, drawn with plain code so the tests need no fixtures.
function fillQuad(image: RgbImage, quad: Point[], color: [number, number, number]) {
    const ys = quad.map(p => p.y), top = Math.max(0, Math.floor(Math.min(...ys))), bottom = Math.min(image.height - 1, Math.ceil(Math.max(...ys)));
    for (let y = top; y <= bottom; y++) {
        const xs: number[] = [];
        for (let i = 0; i < quad.length; i++) {
            const a = quad[i]!, b = quad[(i + 1) % quad.length]!;
            if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) xs.push(a.x + (y - a.y) / (b.y - a.y) * (b.x - a.x));
        }
        xs.sort((p, q) => p - q);
        for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.max(0, Math.ceil(xs[k]!)); x <= Math.min(image.width - 1, Math.floor(xs[k + 1]!)); x++) image.data.set(color, (y * image.width + x) * 3);
    }
}
/** A card's corners: center, size and turn in degrees. */
function cardQuad(cx: number, cy: number, width: number, height: number, degrees: number, shrink = 1): Point[] {
    const angle = degrees * Math.PI / 180, w = width * shrink / 2, h = height * shrink / 2;
    return [[-w, -h], [w, -h], [w, h], [-w, h]].map(([dx, dy]) => ({ x: cx + dx! * Math.cos(angle) - dy! * Math.sin(angle), y: cy + dx! * Math.sin(angle) + dy! * Math.cos(angle) }));
}
function sheet(width: number, height: number, cards: { cx: number; cy: number; turn: number }[], cardWidth = 180): RgbImage {
    const image: RgbImage = { data: new Uint8Array(width * height * 3), width, height };
    let seed = 7;
    for (let i = 0; i < image.data.length; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; image.data[i] = 22 + (seed % 9); }
    const cardHeight = cardWidth * 88 / 63;
    for (const card of cards) {
        // The artwork and text boxes sit up and down the card's own long axis, turning with it.
        const angle = card.turn * Math.PI / 180, along = (offset: number) => [card.cx - Math.sin(angle) * offset, card.cy + Math.cos(angle) * offset] as const;
        fillQuad(image, cardQuad(card.cx, card.cy, cardWidth, cardHeight, card.turn), [236, 200, 60]);
        fillQuad(image, cardQuad(...along(-cardHeight * 0.14), cardWidth * 0.84, cardHeight * 0.4, card.turn), [70, 120, 200]);
        fillQuad(image, cardQuad(...along(cardHeight * 0.25), cardWidth * 0.84, cardHeight * 0.3, card.turn), [245, 240, 230]);
    }
    return image;
}
const jpeg = (image: RgbImage) => sharp(image.data, { raw: { width: image.width, height: image.height, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
const GRID = [
    { cx: 260, cy: 250, turn: 3 }, { cx: 600, cy: 240, turn: -2 }, { cx: 940, cy: 255, turn: 1 },
    { cx: 255, cy: 640, turn: -4 }, { cx: 605, cy: 650, turn: 2 }, { cx: 945, cy: 645, turn: 0 },
];

test("finds every card on a mat, upright and in reading order", async () => {
    const found = await detectItems(sheet(1200, 900, GRID));
    assert.equal(found.length, 6);
    for (const [index, item] of found.entries()) {
        const center = { x: item.quad.reduce((s, p) => s + p.x, 0) / 4, y: item.quad.reduce((s, p) => s + p.y, 0) / 4 };
        assert.ok(Math.abs(center.x - GRID[index]!.cx) < 12 && Math.abs(center.y - GRID[index]!.cy) < 12, `card ${index + 1} at ${JSON.stringify(center)}`);
        assert.equal(item.kind, "card");
        assert.ok(Math.abs(item.aspect - 63 / 88) < 0.03);
        // Long side vertical: every crop comes out portrait.
        assert.ok(Math.hypot(item.quad[3].x - item.quad[0].x, item.quad[3].y - item.quad[0].y) > Math.hypot(item.quad[1].x - item.quad[0].x, item.quad[1].y - item.quad[0].y));
    }
});

test("a card lying sideways still comes out portrait", async () => {
    const found = await detectItems(sheet(1000, 800, [{ cx: 500, cy: 400, turn: 90 }], 260));
    assert.equal(found.length, 1);
    const [a, b, , d] = found[0]!.quad;
    assert.ok(Math.hypot(d.x - a.x, d.y - a.y) > Math.hypot(b.x - a.x, b.y - a.y));
});

test("finds nothing on an empty mat, and skips a card cut off by the photo's edge", async () => {
    assert.deepEqual(await detectItems(sheet(900, 700, [])), []);
    assert.deepEqual(await detectItems(sheet(900, 700, [{ cx: 60, cy: 350, turn: 0 }], 300)), []);
});

const detection = (points: Point[], coverage: number): Detection => {
    const quad = orderQuad(points), aspect = quadAspect(quad);
    return { quad, aspect, kind: classify(aspect)!, coverage };
};
test("keeps the card inside a toploader, the slab around a card, and never a group of cards as one", () => {
    const toploader = detection(cardQuad(500, 500, 76, 101, 0), 0.08), card = detection(cardQuad(500, 502, 63, 88, 0), 0.058);
    assert.deepEqual(chooseItems([toploader, card]), [card]);
    const slab = detection(cardQuad(500, 500, 84, 136, 0), 0.12), inSlab = detection(cardQuad(500, 520, 63, 88, 0), 0.058);
    assert.equal(chooseItems([slab, inSlab])[0], slab);
    const left = detection(cardQuad(300, 500, 63, 88, 0), 0.05), right = detection(cardQuad(380, 500, 63, 88, 0), 0.05);
    const group = detection(cardQuad(340, 500, 150, 200, 0), 0.35);
    assert.deepEqual(new Set(chooseItems([group, left, right])), new Set([left, right]));
});

test("orders corners and rows the way the cards lie", () => {
    const quad = orderQuad([{ x: 10, y: 100 }, { x: 80, y: 0 }, { x: 0, y: 0 }, { x: 80, y: 100 }]);
    assert.deepEqual(quad, [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 100 }, { x: 10, y: 100 }]);
    const at = (x: number, y: number) => ({ quad: cardQuad(x, y, 60, 84, 0) as Quad, name: `${x},${y}` });
    assert.deepEqual(readingOrder([at(300, 110), at(100, 100), at(200, 300), at(100, 290)]).map(item => item.name), ["100,100", "300,110", "100,290", "200,300"]);
    assert.ok(touchesFrame(orderQuad([{ x: 0, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 90 }, { x: 1, y: 90 }]), 200, 200));
    assert.ok(!touchesFrame(orderQuad([{ x: 20, y: 10 }, { x: 70, y: 10 }, { x: 70, y: 90 }, { x: 20, y: 90 }]), 200, 200));
});

test("reads hint folders as the owner's own labels", () => {
    assert.deepEqual(parseFolderHints(["psa-9"]), { grader: "PSA", grade: "9", holder: "slab" });
    assert.deepEqual(parseFolderHints(["CGC 9.5"]), { grader: "CGC", grade: "9.5", holder: "slab" });
    assert.deepEqual(parseFolderHints(["nm"]), { condition: "NM", holder: "raw" });
    assert.deepEqual(parseFolderHints(["base-set-charizard", "backs"]), { card: "base set charizard", side: "back" });
    assert.deepEqual(parseFolderHints(["lp", "psa-11"]), { condition: "LP", holder: "raw", card: "psa 11" });
    assert.deepEqual(parseFolderHints([]), {});
    const label = effectiveLabel({ review: null, hints: { grader: "PSA", grade: "10", holder: "slab" },
        auto: { ...readLabel({ isCard: true, name: "Mew", side: "front", wholeItem: true, slab: { grader: "PSA", grade: "9" }, condition: null }), costUsd: 0 } });
    assert.equal(label.grade, "10");
    assert.equal(label.card.name, "Mew");
});

test("checks a review from the page", () => {
    const at = "2026-12-19T00:00:00.000Z", card = { name: "Charizard", number: "4/102", set: "Base Set", finish: "holo", firstEdition: false };
    assert.deepEqual(parseReview({ status: "confirmed", side: "front", holder: "raw", card, condition: "LP", grader: "PSA", grade: "9" }, at),
        { status: "confirmed", reason: null, at, side: "front", holder: "raw", card, grader: null, grade: null, condition: "LP" });
    assert.equal(parseReview({ status: "confirmed", holder: "slab", grader: "PSA", grade: "11" }, at), null);
    assert.equal(parseReview({ status: "rejected" }, at), null);
    assert.equal(parseReview({ status: "rejected", reason: "bad-crop" }, at)?.reason, "bad-crop");
    assert.equal(parseReview({ status: "confirmed", card: { name: "x".repeat(101) } }, at), null);
});

test("reads the model's answers defensively", () => {
    const back = readLabel({ isCard: true, side: "back", wholeItem: true, upsideDown: false, name: "Pokemon", condition: "NM", slab: null });
    assert.equal(back.side, "back"); assert.equal(back.card.name, null); assert.equal(back.condition, "NM"); assert.equal(back.holder, "raw");
    const slab = readLabel({ isCard: true, side: "front", wholeItem: true, upsideDown: true, name: "Mew", number: "8/102", slab: { grader: "TAG", grade: "9.5" }, condition: "LP" });
    assert.deepEqual([slab.holder, slab.grader, slab.grade, slab.condition, slab.upsideDown], ["slab", "TAG", "9.5", null, true]);
    assert.equal(readLabel({ isCard: false, wholeItem: true }).wholeItem, false);
    const found = readFinder({ items: [{ kind: "card", corners: [{ x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 380 }, { x: 100, y: 380 }] }, { kind: "card", corners: [] }] }, { width: 1001, height: 1001 });
    assert.equal(found.length, 1);
    assert.deepEqual(found[0]!.quad[0], { x: 100, y: 100 });
});

test("an earlier whole-photo label: close-ups stay whole, a single card's label is reused for free", () => {
    assert.ok(isCloseUp({ subject: "single-card", shot: "corner-close-up" }));
    assert.ok(isCloseUp({ subject: "sealed-product-or-packaging", shot: "full-card" }));
    assert.ok(!isCloseUp({ subject: "multiple-cards", shot: "far-away" }));
    const label = fromPhotoLabel({ subject: "single-card", cardCount: 1, side: "front", holder: "graded-slab", slab: { grader: "PSA", grade: 8 },
        card: { name: "Mewtwo", number: "10/102", set: "Base Set", holo: true, firstEdition: false }, rawCondition: { conditionClass: null } });
    assert.deepEqual([label?.holder, label?.grader, label?.grade, label?.card.finish, label?.source], ["slab", "PSA", "8", "holo", "photo-label"]);
    assert.equal(fromPhotoLabel({ subject: "multiple-cards", cardCount: 3 }), null);
});

test("takes a hinted inbox photo in end to end: crops, record, labels, ground truth, and never twice", async () => {
    const root = path.join(isolatedDataDir, "training");
    await fs.mkdir(path.join(root, "inbox", "psa-9"), { recursive: true });
    const photo = await jpeg(sheet(1200, 900, GRID));
    await fs.writeFile(path.join(root, "inbox", "psa-9", "sheet.jpg"), photo);
    await fs.writeFile(path.join(root, "inbox", "empty.jpg"), await jpeg(sheet(900, 700, [])));
    const store = createTrainingStore(root);
    let labelCalls = 0, findCalls = 0;
    const ai = {
        find: async () => { findCalls++; return { value: [], costUsd: 0.0002 }; },
        label: async () => { labelCalls++; return { costUsd: 0.0001, value: { ...readLabel({ isCard: true, side: "front", wholeItem: true, name: "Pikachu", number: "58/102", slab: { grader: "PSA", grade: "8" } }), upsideDown: labelCalls === 1 } }; },
    };
    const report = await runIntake({ store, from: "inbox", aiCorners: true, label: true, maxSpendUsd: 1, ai });
    assert.equal(report.sheets, 2); assert.equal(report.crops, 6); assert.equal(report.noCard, 1);
    assert.equal(findCalls, 1, "the corner finder is asked only about the photo with no card found");
    assert.equal(labelCalls, 6); assert.ok(Math.abs(report.spentUsd - 0.0008) < 1e-9);
    // The originals moved out of the inbox, hint folders kept.
    await fs.access(path.join(root, "sheets", "psa-9", "sheet.jpg"));
    await assert.rejects(fs.access(path.join(root, "inbox", "psa-9", "sheet.jpg")));
    const crops = await store.crops();
    assert.equal(crops.length, 6);
    assert.deepEqual(crops.map(crop => [crop.row, crop.column]), [[1, 1], [1, 2], [1, 3], [2, 1], [2, 2], [2, 3]]);
    const first = await sharp(await store.cropFile(crops[0]!.id) as string).metadata();
    assert.ok(first.height! > first.width!, "crops are portrait");
    assert.ok(Math.abs(first.width! / first.height! - 63 / 88) < 0.04);
    assert.deepEqual(crops[0]!.hints, { grader: "PSA", grade: "9", holder: "slab" });
    // The folder's grade wins over the model's in the ground truth file.
    const lines = (await fs.readFile(path.join(root, "crops", "labels.ndjson"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(lines.length, 6);
    assert.deepEqual([lines[0].grade, lines[0].card.name, lines[0].confirmed], ["9", "Pikachu", false]);

    // A review is saved, survives a fresh read, and a rejected crop leaves the ground truth.
    const at = "2026-12-19T00:00:00.000Z";
    await store.review(crops[1]!.id, parseReview({ status: "confirmed", side: "front", holder: "slab", grader: "PSA", grade: "9", card: { name: "Pikachu" } }, at));
    await store.review(crops[2]!.id, parseReview({ status: "rejected", reason: "bad-crop" }, at));
    const again = createTrainingStore(root);
    assert.equal((await again.crops())[1]!.review?.status, "confirmed");
    const after = (await fs.readFile(path.join(root, "crops", "labels.ndjson"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(after.length, 5); assert.equal(after[1].confirmed, true);

    // The same photo dropped in again is recognised and not cut twice.
    await fs.mkdir(path.join(root, "inbox"), { recursive: true });
    await fs.writeFile(path.join(root, "inbox", "copy.jpg"), photo);
    const second = await runIntake({ store: again, from: "inbox", aiCorners: true, label: true, maxSpendUsd: 1, ai });
    assert.equal(second.alreadyIn, 1); assert.equal(second.sheets, 0); assert.equal(labelCalls, 6);
});

test("stops paid calls at the spending cap", async () => {
    const root = path.join(isolatedDataDir, "capped");
    await fs.mkdir(path.join(root, "inbox"), { recursive: true });
    await fs.writeFile(path.join(root, "inbox", "sheet.jpg"), await jpeg(sheet(1200, 900, GRID)));
    let calls = 0;
    const report = await runIntake({ store: createTrainingStore(root), from: "inbox", aiCorners: false, label: true, maxSpendUsd: 0.0025,
        ai: { find: async () => ({ value: [], costUsd: 0 }), label: async () => { calls++; return { costUsd: 0.0005, value: { ...readLabel({ isCard: true, side: "back", wholeItem: true }), upsideDown: false } }; } } });
    assert.ok(report.stoppedAtCap);
    // Six calls run side by side, but each holds its cost while in flight, so the run never passes the cap.
    assert.equal(calls, 5);
    assert.ok(report.spentUsd <= 0.0025 + 1e-12);
    assert.equal(report.unlabeled, 6 - calls);
});
