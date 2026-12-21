import test from "node:test";
import assert from "node:assert/strict";
import { isPlausibleCertNumber, normalizeCertNumber, sentDespite, toGraderPhotos, validateCaptureBundle, type CaptureBundle } from "../../shared/scanner/capture-bundle.ts";
import { capturePlan } from "../../shared/scanner/capture-plan.ts";
import { shot } from "./fixtures.ts";

function bundle(overrides: Partial<CaptureBundle> = {}): CaptureBundle {
    const plan = capturePlan({ holder: "none", holo: false }).map(step => step.kind);
    return {
        version: 1, id: "b_1234567890", startedAt: "2026-12-20T21:59:00.000Z", finishedAt: "2026-12-20T22:01:00.000Z",
        holder: "none", holo: false, throughHolder: false, plan, shots: [shot("front"), shot("back"), shot("corner-top-left")],
        skipped: ["corner-top-right"], slab: null, notes: null, client: { platform: "android-app", camera: "live", checkVersion: "scanner-quality-1" },
        ...overrides,
    };
}

test("scanner bundle: a well-formed bundle passes", () => {
    const check = validateCaptureBundle(bundle());
    assert.ok(check.ok, check.ok ? "" : check.errors.join("; "));
});

test("scanner bundle: rejects junk, repeats, steps outside the plan and a missing front", () => {
    assert.equal(validateCaptureBundle(null).ok, false);
    const errors = (value: unknown) => { const check = validateCaptureBundle(value); return check.ok ? [] : check.errors; };
    assert.ok(errors(bundle({ shots: [shot("front"), shot("front")] })).some(error => /twice/.test(error)));
    assert.ok(errors(bundle({ shots: [shot("front"), shot("tilt")] })).some(error => /isn't in the plan/.test(error)));
    assert.ok(errors(bundle({ shots: [shot("back")] })).some(error => /required front/.test(error)));
    assert.ok(errors(bundle({ shots: [shot("front")] })).some(error => /required back/.test(error)));
    assert.ok(errors(bundle({ shots: [shot("front"), shot("back")], skipped: ["back"] })).some(error => /also skipped/.test(error)));
    assert.ok(errors(bundle({ plan: ["front"] })).some(error => /plan/.test(error)));
    assert.ok(errors(bundle({ throughHolder: true })).some(error => /throughHolder/.test(error)));
    assert.ok(errors({ ...bundle(), version: 2 }).some(error => /version/.test(error)));
});

test("scanner bundle: images must be our own small JPEG or WebP data URLs", () => {
    const errors = (overrides: object) => { const check = validateCaptureBundle(bundle({ shots: [shot("front", overrides)] })); return check.ok ? [] : check.errors; };
    assert.ok(errors({ image: { type: "image/png", width: 800, height: 1100, dataUrl: "data:image/png;base64,AA" } }).length > 0);
    assert.ok(errors({ image: { type: "image/jpeg", width: 4000, height: 1100, dataUrl: "data:image/jpeg;base64,AA" } }).some(error => /width/.test(error)));
    assert.ok(errors({ image: { type: "image/jpeg", width: 800, height: 1100, dataUrl: "https://example.com/a.jpg" } }).some(error => /dataUrl/.test(error)));
    assert.ok(errors({ image: { type: "image/jpeg", width: 800, height: 1100, dataUrl: "data:image/jpeg;base64," + "A".repeat(4_000_001) } }).some(error => /dataUrl/.test(error)));
});

test("scanner bundle: a slab needs its label and slab details; others must not carry them", () => {
    const plan = capturePlan({ holder: "slab", holo: false }).map(step => step.kind);
    const slab = bundle({ holder: "slab", throughHolder: true, plan, shots: [shot("slab-label")], skipped: [], slab: { certNumber: "48213907", grader: "PSA" } });
    assert.ok(validateCaptureBundle(slab).ok);
    assert.equal(validateCaptureBundle({ ...slab, slab: { certNumber: "12", grader: null } }).ok, false);
    assert.equal(validateCaptureBundle({ ...slab, slab: null }).ok, false);
    assert.equal(validateCaptureBundle({ ...slab, shots: [shot("slab-front")] }).ok, false);
    assert.equal(validateCaptureBundle(bundle({ slab: { certNumber: null, grader: null } })).ok, false);
});

test("scanner bundle: cert numbers keep only digits", () => {
    assert.equal(normalizeCertNumber(" 4821-3907 "), "48213907");
    assert.equal(normalizeCertNumber("#"), null);
    assert.equal(isPlausibleCertNumber("48213907"), true);
    assert.equal(isPlausibleCertNumber("4821A907"), false);
    assert.equal(isPlausibleCertNumber("123"), false);
});

test("scanner bundle: maps to the existing grader's photo order", () => {
    const value = bundle({ shots: [shot("corner-top-left"), shot("back"), shot("front")] });
    assert.deepEqual(toGraderPhotos(value).map(photo => photo.role), ["front", "back", "close-up"]);
    assert.equal(toGraderPhotos(value)[2]!.kind, "corner-top-left");
});

test("scanner bundle: lists photos sent despite a retake warning", () => {
    const blurry = shot("back", { quality: { ...shot("back").quality, verdict: "retake", issues: ["blurry"] } });
    assert.deepEqual(sentDespite(bundle({ shots: [shot("front"), blurry] })), [{ kind: "back", issues: ["blurry"] }]);
});

test("scanner bundle: owner notes are optional, non-empty and capped", () => {
    assert.ok(validateCaptureBundle(bundle({ notes: "There's more scratching on the holo than the photos show." })).ok);
    assert.equal(validateCaptureBundle(bundle({ notes: "   " })).ok, false);
    assert.equal(validateCaptureBundle(bundle({ notes: "x".repeat(501) })).ok, false);
    assert.equal(validateCaptureBundle({ ...bundle(), notes: 5 }).ok, false);
});
