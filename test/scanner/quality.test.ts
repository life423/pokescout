import test from "node:test";
import assert from "node:assert/strict";
import { analysisSize, assessShot, faceChange, headline, sidesOnGuide, toLuma, DEFAULT_INSET, ANALYSIS_LONG_SIDE, issueText } from "../../shared/scanner/quality.ts";
import { handShift, sameSide } from "../../shared/scanner/card-edges.ts";
import { frame, onGuide, WIDTH, HEIGHT } from "./fixtures.ts";
import { likelySamePrint } from "../../shared/scanner/face-match.ts";

test("exposure and contrast changes alone are not a card flip", () => {
    const first = frame(), shifted = frame({ shift: 3 });
    const brighter = { ...first, data: first.data.map(x => 20 + x * 1.1) };
    assert.ok(faceChange(first, brighter)! < 0.01);
    assert.ok(likelySamePrint(first, shifted));
    assert.ok(likelySamePrint(first, brighter));
    assert.equal(faceChange(first, { ...shifted, width: 80 }), null);
});

test("the auto shutter distinguishes different patterns at identical brightness in both directions", () => {
    const front = frame(), back = frame();
    for (let i = 0; i < front.data.length; i++) {
        front.data[i] = Math.floor(i / WIDTH) % 8 < 4 ? 110 : 210;
        back.data[i] = i % WIDTH % 8 < 4 ? 110 : 210;
    }
    for (const [a, b] of [[front, back], [back, front]] as const) {
        assert.ok(faceChange(a, b)! > 7);
        assert.ok(!likelySamePrint(a, b));
        for (const delta of [12, -22]) {
            const changed = { ...a, data: a.data.map(p => p + delta) };
            assert.ok(faceChange(a, changed)! < 7);
            assert.ok(faceChange(changed, b)! > 7);
        }
    }
});

test("small reframes of the same printing match while different prints with the same border do not", () => {
    function art(angle: number, offset: number, perspective: number, other = false) {
        const f = frame();
        for (let y = 15; y < HEIGHT - 15; y++) for (let x = 12; x < WIDTH - 12; x++) {
            const u = x - WIDTH / 2, v = y - HEIGHT / 2, scale = 1 + perspective * v;
            const a = (u * Math.cos(angle) - v * Math.sin(angle) + offset) / scale;
            const b = (v * Math.cos(angle) + u * Math.sin(angle)) / scale;
            f.data[y * WIDTH + x] = 115 + 43 * Math.sin(a * (other ? .91 : .39) + Math.sin(b * .37))
                + 36 * Math.cos(b * (other ? .24 : .57)) + 21 * Math.sin((a + b) * .3);
        }
        return f;
    }
    const reference = art(0, 0, 0);
    for (const candidate of [art(0, 5, 0), art(.09, 1, 0), art(-.06, -2, .001)]) {
        candidate.data = candidate.data.map(v => 18 + v * .8);
        assert.equal(likelySamePrint(reference, candidate), true);
        assert.equal(likelySamePrint(candidate, reference), true);
    }
    assert.equal(likelySamePrint(reference, art(.03, 2, 0, true)), false);
    const blank = frame(); blank.data.fill(100);
    assert.equal(likelySamePrint(reference, blank), null, "low contrast cannot prove a difference");
    assert.equal(likelySamePrint(blank, reference), null);
});

test("different-sized uploads make the same duplicate decision in either order", () => {
    function stripes(width: number, height: number) {
        return { width, height, data: Float32Array.from({ length: width * height },
            (_, i) => Math.floor(i / width) % 8 < 4 ? 90 : 195) };
    }
    const wide = stripes(137, 192), narrow = stripes(118, 192), cropped = stripes(108, 192);
    assert.equal(likelySamePrint(narrow, wide), true);
    assert.equal(likelySamePrint(wide, narrow), true);
    assert.equal(likelySamePrint(wide, cropped), null);
    assert.equal(likelySamePrint(cropped, wide), null);
});

test("a low-contrast reframe is inconclusive in both orders even when still and sharp", () => {
    const [first, second] = [[140, 140, 160, 160], [142, 157, 157, 142]].map(levels => {
        const f = frame();
        for (let y = onGuide.top; y <= onGuide.bottom; y++) for (let x = onGuide.left; x <= onGuide.right; x++)
            f.data[y * WIDTH + x] = levels[y % 4]!;
        return f;
    });
    assert.equal(assessShot(second!, { kind: "back", holder: "none" }).verdict, "good");
    assert.ok(faceChange(first!, second!)! > 7);
    assert.equal(likelySamePrint(first!, second!), null);
    assert.equal(likelySamePrint(second!, first!), null);
});

test("matching just the top half of an image is insufficient to reject the other face", () => {
    const a = frame(), b = frame();
    for (let y = HEIGHT / 2; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
        a.data[y * WIDTH + x] = 112;
        b.data[y * WIDTH + x] = x % 8 < 4 ? 210 : 80;
    }
    assert.equal(likelySamePrint(a, b), null, "require manual confirmation");
    assert.equal(likelySamePrint(b, a), null);
    for (let y = HEIGHT / 4; y < HEIGHT / 2; y++) for (let x = 0; x < WIDTH; x++)
        a.data[y * WIDTH + x] = 112;
    assert.equal(likelySamePrint(a, { ...a, data: a.data.map(p => p + 12) }), null, "too little texture for automatic acceptance");
});

test("scanner quality: a sharp, bright card on the guide is good", () => {
    const report = assessShot(frame(), { kind: "front", holder: "none" });
    assert.equal(report.verdict, "good", JSON.stringify(report));
    assert.equal(report.metrics.sidesFound, 4);
    assert.equal(report.checkVersion, "scanner-quality-5");
    assert.equal(headline(report), null);
});

test("scanner quality: dark, blurry and off-frame photos are retakes", () => {
    assert.deepEqual(assessShot(frame({ light: 0.2 }), { kind: "front", holder: "none" }).issues.slice(0, 1), ["too-dark"]);
    const blurry = assessShot(frame({ blur: true }), { kind: "back", holder: "none" });
    assert.ok(blurry.issues.includes("blurry"), JSON.stringify(blurry));
    const small = assessShot(frame({ card: { left: 45, top: 60, right: 95, bottom: 130 } }), { kind: "front", holder: "none" });
    assert.ok(small.issues.includes("off-frame"));
    assert.equal(small.verdict, "retake");
    assert.match(headline(small)!, /\w/);
});

test("scanner quality: a little glare warns, a lot on a bare card is a retake", () => {
    const some = assessShot(frame({ glare: { left: 40, top: 40, right: 57, bottom: 57 } }), { kind: "front", holder: "none" });
    assert.equal(some.verdict, "warn", JSON.stringify(some.metrics));
    assert.deepEqual(some.warnings, ["glare"]);
    const lots = assessShot(frame({ glare: { left: 30, top: 30, right: 80, bottom: 80 } }), { kind: "front", holder: "none" });
    assert.deepEqual(lots.issues, ["glare"]);
});

test("scanner quality: glare on a sleeve or top loader only warns unless it covers much of the card", () => {
    const glare = { left: 30, top: 30, right: 80, bottom: 80 };
    const sleeve = assessShot(frame({ glare }), { kind: "front", holder: "top-loader" });
    assert.equal(sleeve.verdict, "warn");
    assert.deepEqual(sleeve.warnings, ["glare-on-holder"]);
    const huge = assessShot(frame({ glare: { left: 10, top: 10, right: 125, bottom: 120 } }), { kind: "front", holder: "penny-sleeve" });
    assert.ok(huge.issues.includes("glare-on-holder"));
});

test("scanner quality: a card one guide edge short is a warning, not a retake", () => {
    const shifted = { ...onGuide, right: onGuide.right - 30 };
    const report = assessShot(frame({ card: shifted }), { kind: "front", holder: "none" });
    assert.equal(report.metrics.sidesFound, 3);
    assert.deepEqual(report.warnings, ["partly-off-frame"]);
});

test("scanner quality: a hard holder's card may sit a little inside the guide", () => {
    const inset = { left: onGuide.left + 14, top: onGuide.top + 18, right: onGuide.right - 14, bottom: onGuide.bottom - 18 };
    assert.ok(sidesOnGuide(frame({ card: inset }), DEFAULT_INSET, 0.09) < 4);
    assert.equal(assessShot(frame({ card: inset }), { kind: "front", holder: "top-loader" }).metrics.sidesFound, 4);
});

test("texture without the requested corner gets a framing warning", () => {
    const report = assessShot(frame({ card: { left: 0, top: 0, right: WIDTH, bottom: HEIGHT } }), { kind: "corner-top-left", holder: "none" });
    assert.equal(report.metrics.sidesFound, null);
    assert.ok(report.warnings.includes("corner-missing"));
});

test("each close-up needs two meeting edges in the requested orientation", () => {
    const corners = ["corner-top-left", "corner-top-right", "corner-bottom-left", "corner-bottom-right"] as const;
    for (const kind of corners) {
        const left = kind.endsWith("left"), top = kind.includes("-top-");
        const close = frame({ card: { left: left ? 30 : 0, top: top ? 42 : 0, right: left ? WIDTH : 106, bottom: top ? HEIGHT : 130 } });
        for (const requested of corners) {
            const report = assessShot(close, { kind: requested, holder: "none" });
            assert.equal(report.verdict === "good", kind === requested, kind + " as " + requested);
        }
    }
});

test("an interior artwork rectangle with printed detail outside it is not proof of physical corners", () => {
    for (const kind of ["front", "back", "corner-top-left"] as const) {
        const full = kind !== "corner-top-left";
        const box = full ? onGuide : { left: 30, top: 42, right: 117, bottom: 163 };
        const crop = frame({ card: box });
        for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++)
            if (x < box.left || x > box.right || y < box.top || y > box.bottom)
                crop.data[y * WIDTH + x] = 58 + (x * 3 + y * 7) % 46;
        assert.notEqual(assessShot(crop, { kind, holder: "none" }).verdict, "good", kind);
    }
});

test("stripes, grid texture and missing extremities cannot indicate good whole-card framing", () => {
    for (const axis of ["x", "y", "both"]) {
        const stripes = frame();
        for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++)
            stripes.data[y * WIDTH + x] = 70 + (axis !== "y" && x % 8 < 4 ? 65 : 0) + (axis !== "x" && y % 8 < 4 ? 65 : 0);
        for (const kind of ["front", "back", "corner-top-left"] as const)
            assert.notEqual(assessShot(stripes, { kind, holder: "none" }).verdict, "good", axis + kind);
    }
    for (const xSide of [0, 1]) for (const ySide of [0, 1]) {
        const clipped = frame();
        for (let x = 0; x < 24; x++) for (let y = 0; y < 32; y++)
            clipped.data[(ySide ? HEIGHT - y - 1 : y) * WIDTH + (xSide ? WIDTH - x - 1 : x)] = 40;
        assert.notEqual(assessShot(clipped, { kind: "front", holder: "none" }).verdict, "good");
    }
});

test("scanner quality: the tilt photo passes once the light has moved, however bright the shine is", () => {
    const front = frame();
    const flat = assessShot(frame(), { kind: "tilt", holder: "none", reference: front });
    assert.deepEqual([flat.verdict, flat.warnings], ["warn", ["shine-unchanged"]], "advice, never a bad photo");
    // The bug: colored foil shine never comes near white, so it was never seen.
    const lit = (gain: number, over: number) => { const f = frame({ shift: 2 }); f.data = f.data.map((value, i) => value * gain * (Math.floor(i / WIDTH) < HEIGHT * .4 ? over : 1)); return f; };
    const dim = assessShot(lit(.6, 1.5), { kind: "tilt", holder: "none", reference: front });
    assert.ok(dim.metrics.shineShare === 0 && dim.verdict === "good", JSON.stringify(dim));
    for (const gain of [.8, 1.1]) assert.ok(assessShot(lit(gain, 1), { kind: "tilt", holder: "none", reference: front }).warnings.includes("shine-unchanged"), "a new exposure or a shaking hand isn't a tilt");
    const tilted = assessShot(frame({ glare: { left: 30, top: 40, right: 60, bottom: 90 }, shift: 5 }), { kind: "tilt", holder: "none", reference: front });
    assert.equal(tilted.verdict, "good", JSON.stringify(tilted));
    assert.ok((tilted.metrics.shineShare ?? 0) > 0);
    // A tilted card can't line up with the flat guide, so that is never asked for.
    assert.equal(tilted.metrics.sidesFound, null);
    // Glare in a tilt is the point, never reported as a problem.
    assert.ok(!tilted.warnings.includes("glare") && !tilted.issues.includes("glare"));
    const noReference = assessShot(frame({ glare: { left: 30, top: 40, right: 60, bottom: 90 } }), { kind: "tilt", holder: "none" });
    assert.equal(noReference.metrics.shineChange, null);
});

test("scanner quality: a slab label needs extra sharpness to read the cert number", () => {
    const soft = frame({ blur: true });
    assert.ok(assessShot(soft, { kind: "slab-label", holder: "slab" }).issues.includes("label-unreadable"));
    assert.equal(assessShot(frame(), { kind: "slab-label", holder: "slab" }).verdict, "good");
});

test("scanner quality: luma and analysis size helpers", () => {
    const luma = toLuma([255, 255, 255, 255, 0, 0, 0, 255], 2, 1);
    assert.ok(Math.abs(luma.data[0]! - 255) < 0.01 && luma.data[1] === 0);
    assert.deepEqual(analysisSize(1146, 1600), { width: Math.round(1146 * ANALYSIS_LONG_SIDE / 1600), height: ANALYSIS_LONG_SIDE });
});

test("scanner quality: an uploaded photo skips the framing check", () => {
    const report = assessShot(frame({ card: { left: 45, top: 60, right: 95, bottom: 130 } }), { kind: "front", holder: "none", checkFraming: false });
    assert.equal(report.metrics.sidesFound, null);
    assert.ok(!report.issues.includes("off-frame"));
});

test("scanner quality: a side lamp may be dim and shine on the card, but not black or blurry", () => {
    const shine = { left: 30, top: 40, right: 60, bottom: 90 };
    assert.ok(assessShot(frame({ glare: shine }), { kind: "front", holder: "none" }).issues.includes("glare"));
    assert.equal(assessShot(frame({ glare: shine }), { kind: "lamp-left", holder: "none" }).verdict, "good");
    const dim = frame({ light: .2, background: 0 });
    assert.ok(assessShot(dim, { kind: "front", holder: "none" }).issues.includes("too-dark"));
    assert.ok(!assessShot(dim, { kind: "lamp-right", holder: "none" }).issues.includes("too-dark"));
    assert.ok(assessShot(frame({ light: .05 }), { kind: "lamp-right", holder: "none" }).issues.includes("too-dark"));
    assert.match(issueText("lamp-left", "too-dark"), /lamp/);
});

/** A card with a colored border around busy print, on a table of its own color. Colors are red, green and blue. */
function photo(options: { table: number[]; border: number[]; scale?: number; dx?: number; dy?: number; seed?: number }) {
    const { table, border, scale = 1, dx = 0, dy = 0, seed = 1 } = options, rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
    const w = (onGuide.right - onGuide.left) * scale, h = (onGuide.bottom - onGuide.top) * scale, left = (WIDTH - w) / 2 + dx, top = (HEIGHT - h) / 2 + dy;
    for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
        const u = (x - left) / w, v = (y - top) / h, card = u >= 0 && u <= 1 && v >= 0 && v <= 1, print = u > .06 && u < .94 && v > .045 && v < .955;
        const cell = Math.sin((Math.floor(u * 9) * 12.9 + Math.floor(v * 12) * 78.2) * seed) * 60;
        const color = print ? [120 + cell, 120 - cell / 2, 130 - cell] : card ? border : table.map(value => value + (x * 5 + y * 3) % 7);
        rgba.set([...color, 255], (y * WIDTH + x) * 4);
    }
    return toLuma(rgba, WIDTH, HEIGHT);
}
const WOOD = [74, 58, 48], BLUE = [28, 64, 112], YELLOW = [232, 200, 50];

test("a blue back shows on a table that is just as dark, because its color does", () => {
    const back = photo({ table: WOOD, border: BLUE });
    assert.equal(assessShot(back, { kind: "back", holder: "none" }).verdict, "good");
});

test("a card too close to fit isn't good framing, though its printed frame sits on the guide", () => {
    for (const border of [BLUE, YELLOW]) {
        const near = photo({ table: WOOD, border, scale: 1.14 });
        assert.notEqual(assessShot(near, { kind: "front", holder: "none" }).verdict, "good");
        const oneSide = photo({ table: WOOD, border, scale: 1.02, dx: 11 });
        assert.notEqual(assessShot(oneSide, { kind: "front", holder: "none" }).verdict, "good");
    }
});

test("the same side is recognized however it was framed, and another side isn't", () => {
    const front = photo({ table: WOOD, border: YELLOW }), again = photo({ table: WOOD, border: YELLOW, scale: .93, dx: 3, dy: -3 });
    assert.equal(sameSide(front, again, DEFAULT_INSET), true);
    assert.equal(sameSide(front, photo({ table: WOOD, border: BLUE, seed: 2.3 }), DEFAULT_INSET), false);
    assert.equal(sameSide(front, frame({ card: null }), DEFAULT_INSET), null);
});

test("a hand's drift is told from a phone on the move", () => {
    const at = (dx: number) => photo({ table: WOOD, border: YELLOW, dx });
    assert.equal(handShift(at(0), at(0)), 0);
    assert.equal(handShift(at(0), at(1)), 1);
    assert.equal(handShift(at(0), at(3)), 3);
});
