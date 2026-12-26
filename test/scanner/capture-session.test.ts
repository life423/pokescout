import test from "node:test";
import assert from "node:assert/strict";
import { buildBundle, canFinishEarly, captureReducer, initialCapture, readyToSend, resumeCapture, stepIndex, type CaptureAction, type CaptureState } from "../../shared/scanner/capture-session.ts";
import { validateCaptureBundle } from "../../shared/scanner/capture-bundle.ts";
import { lookStep } from "../../client/src/components/grade/mint/look-step.ts";
import { LAMP_LOOKS } from "../../shared/mint-check.ts";
import { shot } from "./fixtures.ts";

const run = (state: CaptureState, ...actions: CaptureAction[]) => actions.reduce(captureReducer, state);
const LAMP_PLAN = LAMP_LOOKS.map(lookStep);
const AT = "2026-12-20T22:00:00.000Z";

test("stationary duplicate is refused before a second face can become ready, in either order", () => {
    for (const first of ["front", "back"] as const) {
        const second = first === "front" ? "back" : "front";
        const start = resumeCapture({ startAt: second, shots: [shot(first)], at: AT });
        for (const source of ["camera-auto", "camera", "file"] as const) {
            const same = shot(second, { image: shot(first).image, source });
            assert.equal(captureReducer(start, { type: "take", shot: same }), start);
        }
    }
});

test("Grade reviews two different faces, preserves optional shots on skip and reviews a targeted replacement", () => {
    const start = resumeCapture({ startAt: "front", at: AT, reviewAfterFaces: true });
    const reviewed = run(start, { type: "take", shot: shot("front") }, { type: "take", shot: shot("back") });
    assert.ok(readyToSend(reviewed));
    const added = run(reviewed, { type: "retake", kind: "corner-bottom-right" }, { type: "take", shot: shot("corner-bottom-right") });
    const kept = run(added, { type: "retake", kind: "corner-bottom-right" }, { type: "skip" });
    assert.deepEqual(kept.shots, added.shots);
    assert.ok(readyToSend(kept));
    const target = resumeCapture({ startAt: "back", shots: Object.values(kept.shots), at: AT, reviewAfterFaces: true });
    const fixed = run(target, { type: "take", shot: shot("back") });
    assert.ok(readyToSend(fixed));
    assert.equal(fixed.shots.back!.retakes, 1);
    assert.equal(fixed.shots["corner-bottom-right"], added.shots["corner-bottom-right"]);
});

test("scanner session: setup picks the plan, start opens the first step", () => {
    let state = run(initialCapture(), { type: "choose", holder: "top-loader" }, { type: "choose", holo: true });
    assert.deepEqual(state.plan.map(step => step.kind), ["front", "back"]);
    state = captureReducer(state, { type: "start", at: AT });
    assert.equal(state.screen, "shoot");
    assert.equal(state.current, "front");
    assert.equal(stepIndex(state), 0);
    // The holder can't change mid-capture.
    assert.equal(captureReducer(state, { type: "choose", holder: "slab" }).holder, "top-loader");
});

test("scanner session: photos advance, the front and back can't be skipped, others can", () => {
    let state = run(initialCapture("none", false), { type: "start", at: AT });
    assert.equal(captureReducer(state, { type: "skip" }), state);
    state = run(state, { type: "take", shot: shot("front") });
    assert.equal(captureReducer(state, { type: "skip" }), state, "the back can't be skipped");
    state = run(state, { type: "take", shot: shot("back") }, { type: "skip" });
    assert.equal(state.current, "corner-top-right");
    assert.deepEqual(state.skipped, ["corner-top-left"]);
    // A photo for some other step than the one on screen is ignored.
    assert.equal(captureReducer(state, { type: "take", shot: shot("tilt") }), state);
    state = run(state, { type: "take", shot: shot("corner-top-left") }, ...["corner-top-right", "corner-bottom-left", "corner-bottom-right"].map(kind => ({ type: "take", shot: shot(kind as never) }) as CaptureAction));
    assert.equal(state.screen, "review");
    assert.ok(readyToSend(state));
});

test("scanner session: a retake from review returns to review and counts the retake", () => {
    const blurry = shot("back", { quality: { ...shot("back").quality, verdict: "retake", issues: ["blurry"] } });
    let state = run(initialCapture("top-loader", false), { type: "start", at: AT }, { type: "take", shot: shot("front") }, { type: "take", shot: blurry });
    assert.equal(state.screen, "review");
    state = run(state, { type: "retake", kind: "back" });
    assert.equal(state.current, "back");
    state = run(state, { type: "take", shot: shot("back") });
    assert.equal(state.screen, "review");
    assert.equal(state.shots.back!.retakes, 1);
});

test("scanner session: back keeps photos: review when any are taken, setup when none", () => {
    assert.equal(captureReducer(run(initialCapture("none", false), { type: "start", at: AT }), { type: "back" }).screen, "setup");
    let state = run(initialCapture("none", false), { type: "start", at: AT }, { type: "take", shot: shot("front") });
    assert.equal(captureReducer(state, { type: "back" }).screen, "review");
    assert.ok(captureReducer(state, { type: "back" }).shots.front);
    state = run(initialCapture("top-loader", false), { type: "start", at: AT }, { type: "take", shot: shot("front") }, { type: "take", shot: shot("back") }, { type: "retake", kind: "back" });
    assert.equal(captureReducer(state, { type: "back" }).screen, "review");
});

test("scanner session: builds a bundle the server-side check accepts, slab included", () => {
    let state = run(initialCapture("none", true), { type: "start", at: AT }, { type: "take", shot: shot("front") }, { type: "take", shot: shot("back") });
    for (let index = 0; index < 5; index++) state = captureReducer(state, { type: "skip" });
    assert.equal(state.screen, "review");
    const plain = buildBundle(state, { id: "b_abcdefgh12", at: "2026-12-20T22:01:00.000Z", platform: "mobile-web" });
    assert.ok(validateCaptureBundle(plain).ok);
    assert.equal(plain.skipped.length, 5);

    let slab = run(initialCapture("slab", false), { type: "start", at: AT }, { type: "take", shot: shot("slab-label", { source: "file" }) },
        { type: "take", shot: shot("slab-front") }, { type: "skip" }, { type: "cert", text: "4821 3907" }, { type: "grader", grader: "PSA" });
    const built = buildBundle(slab, { id: "b_abcdefgh13", at: "2026-12-20T22:01:00.000Z", platform: "android-app" });
    const check = validateCaptureBundle(built);
    assert.ok(check.ok, check.ok ? "" : check.errors.join("; "));
    assert.deepEqual(built.slab, { certNumber: "48213907", grader: "PSA" });
    assert.equal(built.client.camera, "mixed");
    assert.equal(built.throughHolder, true);
});

test("scanner session: Done ends early once the front and back are in, and unreached steps count as skipped", () => {
    let state = run(initialCapture("none", true), { type: "start", at: AT });
    assert.equal(captureReducer(state, { type: "finish" }), state, "nothing to send without the front");
    state = run(state, { type: "take", shot: shot("front") });
    assert.equal(captureReducer(state, { type: "finish" }), state, "or without the back");
    state = run(state, { type: "take", shot: shot("back") }, { type: "finish" });
    assert.equal(state.screen, "review");
    assert.ok(readyToSend(state));
    const built = buildBundle(state, { id: "b_abcdefgh14", at: "2026-12-20T22:01:00.000Z", platform: "mobile-web" });
    assert.equal(built.skipped.length, 5);
    assert.ok(validateCaptureBundle(built).ok);
});

test("scanner session: a photo the checks dislike can still be sent", () => {
    const dark = shot("front", { quality: { ...shot("front").quality, verdict: "retake", issues: ["too-dark"] } });
    const state = run(initialCapture("top-loader", false), { type: "start", at: AT }, { type: "take", shot: dark }, { type: "take", shot: shot("back") });
    assert.ok(readyToSend(state));
    assert.ok(validateCaptureBundle(buildBundle(state, { id: "b_abcdefgh15", at: AT, platform: "mobile-web" })).ok);
});

test("scanner session: a mistyped cert number is dropped rather than blocking the send", () => {
    const state = run(initialCapture("slab", false), { type: "start", at: AT }, { type: "take", shot: shot("slab-label") }, { type: "finish" }, { type: "cert", text: "12ab" });
    const built = buildBundle(state, { id: "b_abcdefgh16", at: AT, platform: "mobile-web" });
    assert.equal(built.slab?.certNumber, null);
    assert.ok(validateCaptureBundle(built).ok);
});

test("scanner session: notes are trimmed into the bundle, and blank notes become null", () => {
    let state = run(initialCapture("none", false), { type: "start", at: AT }, { type: "take", shot: shot("front") }, { type: "take", shot: shot("back") }, { type: "finish" }, { type: "notes", text: "  Is this whitening or dirt?  " });
    assert.equal(buildBundle(state, { id: "b_abcdefgh17", at: AT, platform: "mobile-web" }).notes, "Is this whitening or dirt?");
    state = captureReducer(state, { type: "notes", text: " " });
    assert.equal(buildBundle(state, { id: "b_abcdefgh18", at: AT, platform: "mobile-web" }).notes, null);
    assert.equal(captureReducer(state, { type: "notes", text: "y".repeat(900) }).notesText.length, 500);
});

test("capture session: opening at a step from the photo guide keeps earlier photos and moves on", () => {
    const front = shot("front");
    let state = resumeCapture({ holder: "none", holo: true, startAt: "corner-top-left", shots: [front], at: "2026-12-21T10:00:00Z" });
    assert.equal(state.screen, "shoot");
    assert.equal(state.current, "corner-top-left");
    assert.deepEqual(Object.keys(state.shots), ["front"]);
    state = captureReducer(state, { type: "take", shot: shot("corner-top-left") });
    assert.equal(state.current, "back", "then the first open step in order");
    assert.equal(captureReducer(state, { type: "finish" }), state, "Done waits for the back");
    const stray = resumeCapture({ holder: "top-loader", startAt: "tilt", shots: [shot("tilt")], at: "2026-12-21T10:00:00Z" });
    assert.equal(stray.current, "front", "a step not in this plan opens at the first step");
    assert.deepEqual(stray.shots, {}, "and photos from outside the plan are dropped");
});

test("the lamp steps walk left then right, keep one photo when stepping out, and leave the other photos to the page", () => {
    const start = resumeCapture({ startAt: "lamp-left", steps: LAMP_PLAN, shots: [shot("front"), shot("back")], at: AT });
    assert.deepEqual([start.current, start.shots, canFinishEarly(start)], ["lamp-left", {}, false]);
    const left = run(start, { type: "take", shot: shot("lamp-left") });
    assert.deepEqual([left.current, canFinishEarly(left)], ["lamp-right", true]);
    assert.deepEqual(Object.keys(run(left, { type: "back" }).shots), ["lamp-left"]);
    assert.equal(run(left, { type: "take", shot: shot("lamp-right") }).screen, "review");
    assert.equal(run(start, { type: "skip" }).current, "lamp-right");
    const retake = resumeCapture({ startAt: "lamp-left", steps: LAMP_PLAN, shots: [shot("lamp-left"), shot("lamp-right")], at: AT });
    assert.equal(run(retake, { type: "take", shot: shot("lamp-left") }).screen, "review");
});

test("a removed photo comes back with Undo, unless a new one took its place", () => {
    const both = run(resumeCapture({ startAt: "front", at: AT, reviewAfterFaces: true }), { type: "take", shot: shot("front") }, { type: "take", shot: shot("back") });
    const without = captureReducer(both, { type: "remove", kind: "back" });
    assert.equal(without.screen, "review");
    assert.ok(!readyToSend(without));
    assert.deepEqual(captureReducer(without, { type: "restore" }).shots, both.shots);
    const retaken = run(without, { type: "retake", kind: "back" }, { type: "take", shot: shot("back", { retakes: 0, capturedAt: "2026-12-20T22:05:00.000Z" }) });
    assert.equal(captureReducer(retaken, { type: "restore" }), retaken);
    assert.equal(captureReducer(both, { type: "remove", kind: "tilt" }), both, "nothing there to remove");
});
