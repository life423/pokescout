import test from "node:test";
import assert from "node:assert/strict";
import { checkFrame, SAMPLE } from "../../client/src/photo-capture.ts";

// Synthetic frames: a dark table with a bright, textured card where the guide is.
const { width, height } = SAMPLE;
function frame(card: { left: number; top: number; right: number; bottom: number } | null, shift = 0, light = 1): Float32Array {
    const grey = new Float32Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const inside = card && x >= card.left && x <= card.right && y >= card.top && y <= card.bottom;
        // Printed detail on the card keeps it sharp.
        grey[y * width + x] = (inside ? 170 + (((x + shift) * 7 + y * 13) % 40) : 40) * light;
    }
    return grey;
}
const inset = 0.06 / 1.12;
const onGuide = { left: Math.round(width * inset), top: Math.round(height * inset), right: Math.round(width * (1 - inset)) - 1, bottom: Math.round(height * (1 - inset)) - 1 };

test("auto-capture: a still, sharp card on the guide is ready", () => {
    const check = checkFrame(frame(onGuide), width, height, frame(onGuide));
    assert.deepEqual(check, { sides: 4, sharp: true, bright: true, still: true, ready: true });
});

test("auto-capture: a card a little off the guide still counts, an empty table doesn't", () => {
    const nudged = { left: onGuide.left + 4, top: onGuide.top - 3, right: onGuide.right + 2, bottom: onGuide.bottom - 5 };
    assert.equal(checkFrame(frame(nudged), width, height, frame(nudged)).ready, true);
    const empty = checkFrame(frame(null), width, height, frame(null));
    assert.equal(empty.sides, 0);
    assert.equal(empty.ready, false);
});

test("auto-capture: waits while the card is moving, too small or in the dark", () => {
    assert.equal(checkFrame(frame(onGuide, 9), width, height, frame(onGuide)).still, false);
    assert.equal(checkFrame(frame(onGuide), width, height, null).ready, false);
    const small = { left: 30, top: 40, right: 66, bottom: 94 };
    assert.ok(checkFrame(frame(small), width, height, frame(small)).sides < 4);
    assert.equal(checkFrame(frame(onGuide, 0, 0.2), width, height, frame(onGuide, 0, 0.2)).ready, false);
});
