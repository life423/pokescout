import test from "node:test";
import assert from "node:assert/strict";
import { BACK_CORNER_KINDS, BACK_CORNER_PLAN, canFinish, capturePlan, durationText, nextStep, type ShotKind } from "../../shared/scanner/capture-plan.ts";

const kinds = (holder: Parameters<typeof capturePlan>[0]["holder"], holo: boolean) => capturePlan({ holder, holo }).map(step => step.kind);

test("scanner plan: a bare holo card gets front, back, four corners and a tilt", () => {
    assert.deepEqual(kinds("none", true), ["front", "back", "corner-top-left", "corner-top-right", "corner-bottom-left", "corner-bottom-right", "tilt"]);
    assert.deepEqual(kinds("none", false), ["front", "back", "corner-top-left", "corner-top-right", "corner-bottom-left", "corner-bottom-right"]);
});

test("scanner plan: a penny sleeve keeps the corners, a hard holder only front and back", () => {
    assert.equal(kinds("penny-sleeve", true).length, 7);
    assert.deepEqual(kinds("top-loader", true), ["front", "back"]);
    assert.deepEqual(kinds("magnetic-case", false), ["front", "back"]);
    assert.match(capturePlan({ holder: "top-loader", holo: false })[0]!.tip, /not the holder/);
});

test("scanner plan: a slab frames the label first and needs only that", () => {
    const plan = capturePlan({ holder: "slab", holo: true });
    assert.deepEqual(plan.map(step => step.kind), ["slab-label", "slab-front", "slab-back"]);
    assert.deepEqual(plan.filter(step => step.required).map(step => step.kind), ["slab-label"]);
    assert.equal(plan[0]!.guide, "label");
});

test("scanner plan: a grade needs the front and back, and close-ups and tilts never take themselves", () => {
    const plan = capturePlan({ holder: "none", holo: true });
    assert.deepEqual(plan.filter(step => step.required).map(step => step.kind), ["front", "back"]);
    assert.deepEqual(capturePlan({ holder: "top-loader", holo: false }).filter(step => step.required).map(step => step.kind), ["front", "back"]);
    assert.ok(plan.filter(step => step.guide === "corner" || step.kind === "tilt").every(step => !step.autoCapture));
    assert.ok(plan.filter(step => step.guide === "corner").every(step => step.corner && step.kind === `corner-${step.corner}`));
});

test("scanner plan: next step skips taken and skipped ones; finishing needs the required ones", () => {
    const plan = capturePlan({ holder: "none", holo: false });
    const set = (...items: ShotKind[]) => new Set(items);
    assert.equal(nextStep(plan, set(), set())?.kind, "front");
    assert.equal(nextStep(plan, set("front", "back"), set("corner-top-left"))?.kind, "corner-top-right");
    assert.equal(nextStep(plan, set(...plan.map(step => step.kind)), set()), null);
    assert.equal(canFinish(plan, set("back")), false);
    assert.equal(canFinish(plan, set("front")), false);
    assert.equal(canFinish(plan, set("front", "back")), true);
});

test("scanner plan: duration copy", () => {
    assert.equal(durationText(3), "under 30 seconds");
    assert.equal(durationText(7), "about a minute");
    assert.equal(durationText(12), "about 2 minutes");
});

test("scanner plan: the back's close-ups are asked for on their own, one per corner, and never take themselves", () => {
    assert.deepEqual(BACK_CORNER_PLAN.map(step => step.kind), [...BACK_CORNER_KINDS]);
    assert.equal(new Set(BACK_CORNER_PLAN.map(step => step.corner)).size, 4);
    assert.ok(BACK_CORNER_PLAN.every(step => step.guide === "corner" && !step.autoCapture && !step.required));
    assert.ok(!capturePlan({ holder: "none", holo: true }).some(step => BACK_CORNER_KINDS.includes(step.kind as never)));
});
