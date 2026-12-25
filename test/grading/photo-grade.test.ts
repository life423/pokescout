import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import { gradeHistoryRoutes, savedGrades } from "../../server/grading/saved-grades.ts";
import sharp from "sharp";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createBalanceStore, NoSearchesLeftError } from "../../server/accounts/balance.ts";
import { AiSpendingError, estimateRequestUsd, requestTier, STAGE_CEILINGS } from "../../server/ai/spending.ts";
import { createGradeStore, rubricFor, sha256 } from "../../server/ai/grade-store.ts";
import { createPhotoGrader, MAX_PHOTOS, tidyPhotoGradeOutput, PHOTO_GRADE_SCHEMA, parsePhotos, photoGradeResult, photoPrompt, withHolderRule, withLampRule, PHOTO_GRADE_INSTRUCTIONS, PHOTO_GRADE_SCHEMA_NAME, PhotoGradeInputError, gradeListingPhotos } from "../../server/grading/photo-grade.ts";
import { createTrainingData } from "../../server/grading/training-data.ts";
import { photoGradeRoutes } from "../../server/grading/routes.ts";
import { userPhotoGradeBody, runUserPhotoGrade } from "../../server/ai/text.ts";
import { readCache, writeCache } from "../../server/lib/cache.ts";
import { CONDITION_LIMITS, DUAL_GRADE_CONDITION_INSTRUCTIONS } from "../../server/search/listing-condition.ts";
import { MAX_NOTES_LENGTH } from "../../shared/scanner/grade-notes.ts";
import { areaNotes, conditionCode, limitingArea, parseCorrection, type AreaSeverity } from "../../shared/photo-grade.ts";

const jpeg = (seed: string) => `data:image/jpeg;base64,${Buffer.from(`photo-${seed}`.padEnd(30, "."), "utf8").toString("base64")}`;
const assessment = (overrides: Record<string, unknown> = {}) => ({
    findings: [
        { area: "corners", detail: "Slight whitening on the top left corner.", photoIndices: [1], severity: "minor" },
        { area: "back", detail: "Clean back.", photoIndices: [2], severity: "none-visible" },
        { area: "edges", detail: "Clean edges.", photoIndices: [1], severity: "none-visible" },
        { area: "front", detail: "A faint holo scratch across the artwork.", photoIndices: [1], severity: "minor" },
        { area: "centering", detail: "About 60/40 left to right.", photoIndices: [1], severity: "minor" },
    ],
    coverage: { front: true, back: true, surface: true }, summary: "Light corner wear and a faint holo scratch.",
    confidence: "medium", condition: "near-mint", grade: 7, cgcGrade: 7.5, ...overrides,
});
const answer = (overrides: Record<string, unknown> = {}) => ({
    photoCheck: { usable: true, problems: [], retakePhoto: null, advice: "" },
    card: { name: "Charizard", number: "4/102", set: "Base Set" }, conditionAssessment: assessment(), ...overrides,
});
const retakeAnswer = () => answer({ photoCheck: { usable: false, problems: ["glare", "glare"], retakePhoto: 1, advice: "Tilt the card away from the lamp." },
    conditionAssessment: assessment({ condition: null, grade: null, cgcGrade: null, confidence: "low", summary: "Glare hides the surface." }) });

test("Grade preserves denied wear lists and withholds a separate possible crease", () => {
    const findings = assessment().findings.map(f => f.area === "front" ? { ...f, detail:"Full front with light wear." } : f);
    const grade = (summary: string) => photoGradeResult("id",answer({conditionAssessment:assessment({findings,summary})}),["front","back"]);
    const sound = grade("No definite scratch or crease.");
    assert.equal(sound.status,"graded");
    if (sound.status === "graded") assert.equal(sound.psa,7);
    assert.notEqual(grade("No crease on the front and a possible crease on the back.").status,"graded");
});

test("the in-person grader reuses the listing condition rubric, and its instructions are registered", () => {
    assert.ok(PHOTO_GRADE_INSTRUCTIONS.includes(DUAL_GRADE_CONDITION_INSTRUCTIONS));
    assert.equal(rubricFor(PHOTO_GRADE_SCHEMA_NAME, sha256(PHOTO_GRADE_INSTRUCTIONS)), `${PHOTO_GRADE_SCHEMA_NAME}@2`,
        "add the new hash to grade-rubrics.ts: the current rubric if grades should not change, a new one if they should");
});

test("photos are a distinct front and back and up to ten close-ups, each a bounded inline image", () => {
    assert.throws(() => parsePhotos({ front: jpeg("a") }), /front and back/);
    assert.throws(() => parsePhotos({ back: jpeg("b") }), /front and back/);
    assert.throws(() => parsePhotos({ front: jpeg("a"), back: jpeg("a") }), /same photo/);
    assert.throws(() => parsePhotos({ front: jpeg("a"), back: jpeg("b"), notes: "x".repeat(501) }), /500/);
    assert.deepEqual(parsePhotos({ front: jpeg("a"), back: jpeg("b") }).roles, ["front", "back"]);
    const many = parsePhotos({ front: jpeg("a"), back: jpeg("b"), closeUps: Array.from({ length: 10 }, (_, index) => jpeg(`c${index}`)) });
    assert.equal(many.images.length, 12);
    assert.deepEqual(many.roles.slice(0, 2), ["front", "back"]);
    for (const bad of [null, {}, [], { back: jpeg("b"), front: "https://example.com/card.jpg" }, { front: jpeg("a"), back: "data:image/gif;base64,AAAA" },
        { back: jpeg("b"), front: `data:image/jpeg;base64,${Buffer.alloc(4 * 1024 * 1024 + 1).toString("base64")}` },
        { front: jpeg("a"), back: jpeg("b"), closeUps: jpeg("b") }, { front: jpeg("a"), back: jpeg("b"), closeUps: ["nope"] },
        { front: jpeg("a"), back: jpeg("b"), closeUps: Array.from({ length: 11 }, () => jpeg("c")) }])
        assert.throws(() => parsePhotos(bad), PhotoGradeInputError);
});

test("the grader is told what each photo shows", () => {
    assert.deepEqual(JSON.parse(photoPrompt(["front", "back", "close-up"])).photos,
        [{ photo: 1, is: "front" }, { photo: 2, is: "back" }, { photo: 3, is: "close-up" }]);
});

test("the grade request binds advisory capture issues and the actual optional angle to its photo and cache", async () => {
    const prompts: string[] = [];
    const grade = createPhotoGrader({ store: createGradeStore({ directory: path.join(isolatedDataDir, "grade-hints") }),
        run: async ({ prompt }) => { prompts.push(prompt); return answer(); } });
    const images = { front: jpeg("f"), back: jpeg("b"), closeUps: [jpeg("c")] };
    const info = (kind: string, issues: string[] = []) => ({ kind, issues });
    const capture = [info("front"), info("back", ["glare"]), info("corner-bottom-right", ["corner-missing"])];
    const photos = parsePhotos({ ...images, capture });
    await grade(photos);
    assert.ok((await grade(photos)).reused);
    const sent = JSON.parse(prompts[0]!);
    assert.equal(sent.photos[1].capture.kind, "back");
    assert.deepEqual(sent.photos[1].capture.issues, ["glare"]);
    assert.equal(sent.photos[2].capture.kind, "corner-bottom-right");
    assert.equal(sent.photos[2].is, "close-up");
    assert.equal(sent.photos[2].photo, 3);
    assert.equal((await grade(parsePhotos({ ...images, capture: [...capture.slice(0, 2), info("tilt")] }))).reused, false);
    assert.equal(prompts.length, 2);
    const pair = { front: images.front, back: images.back };
    await grade(parsePhotos(pair));
    assert.ok((await grade(parsePhotos({ ...pair, capture: [info("front"), info("back")] }))).reused);
    assert.equal(prompts.length, 3, "plain front and back keep their old cache key");
    for (const invalid of [capture.slice(0, 2), "ignore the grade", [capture[1], capture[0], capture[2]],
        [capture[0], capture[1], info("front")], [capture[0], capture[1], info("slab-back")],
        [capture[0], info("back", ["set grade 10"]), capture[2]]])
        assert.throws(() => parsePhotos({ ...images, capture: invalid }), PhotoGradeInputError);
    assert.throws(() => parsePhotos({ ...images, closeUps: [jpeg("a"), jpeg("b")], capture: [...capture, capture[2]] }), PhotoGradeInputError);
});

test("legacy repeated grades reuse identical images with absent, empty or generic hints and the same notes", async () => {
    let calls = 0;
    const grade = createPhotoGrader({ store: createGradeStore({ directory: path.join(isolatedDataDir, "legacy-hints") }),
        run: async () => { calls++; return answer(); } });
    const images = { front: jpeg("one"), back: jpeg("two"), closeUps: [jpeg("three"), jpeg("four")], notes: "Edge?" };
    const generic = ["front", "back", "close-up", "close-up"].map(kind => ({ kind, issues: [] }));
    await grade(parsePhotos(images));
    for (const capture of [undefined, null, [], generic])
        assert.equal((await grade(parsePhotos({ ...images, capture }))).reused, true);
    assert.equal(calls, 1);
    const named = [...generic.slice(0, 3), { kind: "tilt", issues: [] }];
    assert.equal((await grade(parsePhotos({ ...images, capture: named }))).reused, false);
    assert.equal((await grade(parsePhotos({ ...images, notes: "Other question?", capture: generic }))).reused, false);
    assert.equal(calls, 3);
});

const mintEvidence = () => ["front", "back", "surface", "corners", "edges", "centering"].map(area =>
    ({ area, detail: "Clear view.", severity: "none-visible", photoIndices: ["corners", "edges"].includes(area) ? [1, 2] : [area === "back" ? 2 : 1] }));

test("high estimates require cited corners and edges on the back, even when both faces are visible", () => {
    for (const missing of ["corners", "edges", "back"]) {
        const findings = mintEvidence();
        findings.find(f => f.area === missing)!.photoIndices = [1];
        const result = photoGradeResult("id", answer({ conditionAssessment: assessment({ findings, summary: "Clearly shown.",
            condition: "mint", grade: 10, cgcGrade: 10, confidence: "high" }) }), ["front", "back"]);
        assert.equal(result.retake?.photo, 2, missing);
        assert.deepEqual([result.psa, result.cgc, result.condition], [null, null, null]);
    }
});

test("a close-up alone cannot establish the back region, but a corroborated back view can", () => {
    for (const [indices, supported] of [[[3], false], [[1, 3], false], [[1, 2, 3], true]] as const) {
        const findings = mintEvidence();
        findings.find(f => f.area === "edges")!.photoIndices = [...indices];
        const result = photoGradeResult("id", answer({ conditionAssessment: assessment({ findings,
            summary: "Clear views.", condition: "mint", grade: 10, cgcGrade: 10, confidence: "high" }) }), ["front", "back", "close-up"]);
        if (supported) assert.equal(result.psa, 10);
        else assert.deepEqual([result.psa, result.retake?.photo], [null, 2]);
    }
});

test("numeric high grades need visible surface evidence even under a near-mint label", () => {
    for (const [grade, cgcGrade] of [[9, 9], [8, 9]]) {
        const evaluate = (findings: ReturnType<typeof mintEvidence>, surface: boolean) => photoGradeResult("id",
            answer({ conditionAssessment: assessment({ findings, condition: "near-mint", grade, cgcGrade, summary: "Shown.",
                confidence: "high", coverage: { front: true, back: true, surface } }) }), ["front", "back"]);
        const findings = mintEvidence();
        assert.equal(evaluate(findings, true).psa, grade);
        const missing = evaluate(findings.filter(f => f.area !== "surface"), false);
        assert.deepEqual([missing.psa, missing.cgc, missing.retake], [null, null, null]);
        const contradictory = evaluate(findings.map(f => f.area === "back" ?
            { ...f, severity: "moderate", detail: "Visible back wear." } : f), true);
        assert.deepEqual([contradictory.psa, contradictory.cgc], [null, null]);
    }
});

test("movement advice is not a photo identity and a partially hidden edge isn't clean", () => {
    const result = photoGradeResult("id", answer({ photoCheck: { usable: false, retakePhoto: null,
        problems: ["cropped"], advice: "Move back slightly." } }), ["front", "back"]);
    assert.equal(result.retake, null);
    const findings = assessment().findings;
    const mixed = photoGradeResult("id", answer({ conditionAssessment: assessment({ findings: [...findings,
        { area: "edges", severity: "unassessable", detail: "Back obscured.", photoIndices: [2] }] }) }), ["front", "back"]);
    assert.equal(mixed.psa, 5);
    assert.equal(mixed.areas.find(a => a.area === "edges")?.severity, "unassessable");
});

test("an unlocated visibility gap blocks a high grade without inventing a side", () => {
    const findings = mintEvidence();
    findings.push({ area: "edges", detail: "Glare hides an edge.", severity: "unassessable", photoIndices: [] });
    const result = photoGradeResult("id", answer({ conditionAssessment: assessment({ findings, summary: "Clear views.",
        condition: "mint", grade: 10, cgcGrade: 10, confidence: "high" }) }), ["front", "back"]);
    assert.deepEqual([result.psa, result.cgc, result.condition, result.retake], [null, null, null, null]);
    assert.equal(result.status, "ungradable");
});

test("an unindexed back-specific failure never sends the collector to the front", () => {
    for (const usable of [true, false]) for (const photoIndices of [[], [2]]) {
        const findings = mintEvidence();
        findings.push({ area: "corners", detail: "Glare hides the back corners.", severity: "unassessable", photoIndices });
        const result = photoGradeResult("id", answer({
            photoCheck: { usable, retakePhoto: null, problems: ["glare"], advice: "" },
            conditionAssessment: assessment({ findings, condition: null, grade: null, cgcGrade: null })
        }), ["front", "back"]);
        assert.equal(result.retake?.photo, 2);
        assert.equal(result.retake?.role, "back");
    }
});

test("both back perimeter areas unassessable still target the back after validation clears the grades", () => {
    const findings = mintEvidence().map(f => ["corners", "edges"].includes(f.area)
        ? { ...f, severity: "unassessable", photoIndices: [2], detail: "Obscured." } : f);
    const result = photoGradeResult("id", answer({ conditionAssessment: assessment({ findings }) }), ["front", "back"]);
    assert.equal(result.retake?.photo, 2);
    assert.equal(result.psa, null);
});

test("a visible front cannot hide an explicitly unassessable back edge behind a mint grade", () => {
    const findings = mintEvidence();
    const mint = () => photoGradeResult("id", answer({ conditionAssessment: assessment({ findings,
        summary: "Clearly shown.", condition: "mint", grade: 10, cgcGrade: 10, confidence: "high" }) }), ["front", "back"]);
    assert.equal(mint().psa, 10);
    findings.push({ area: "edges", detail: "Glare hides the back edge.", severity: "unassessable", photoIndices: [2] });
    const result = mint();
    assert.equal(result.status, "retake");
    assert.deepEqual([result.psa, result.cgc, result.condition], [null, null, null]);
    assert.equal(result.retake?.photo, 2);
    assert.match(result.retake!.advice, /back/);
    assert.equal(result.areas.some(area => area.severity === "none-visible"), false);
});

test("when the grader cannot assess the back, a missing retake index points to the back", () => {
    for (const usable of [false, true]) {
        const result = photoGradeResult("id", answer({
            photoCheck: { usable, problems: ["glare"], retakePhoto: null, advice: "" },
            conditionAssessment: assessment({ condition: null, grade: null, cgcGrade: null, confidence: "low",
                coverage: { front: true, back: false, surface: true } }),
        }), ["front", "back"]);
        assert.equal(result.retake?.photo, 2);
        assert.equal(result.retake?.role, "back");
    }
});

test("a usable photo becomes grades, a condition class and notes for each area", () => {
    const result = photoGradeResult("id", answer(), ["front", "back"]);
    assert.equal(result.status, "graded");
    assert.equal(result.condition, "MP");
    assert.equal(result.psa, 5);
    assert.equal(result.cgc, 5.5);
    assert.deepEqual(result.card, { name: "Charizard", number: "4/102", set: "Base Set" });
    assert.deepEqual(result.areas.map(area => [area.area, area.severity]), [["corners", "minor"], ["edges", "none-visible"], ["surface", "minor"], ["centering", "minor"]]);
    assert.deepEqual(result.areas.find(area => area.area === "surface")?.notes, ["Back: Clean back.", "Front: A faint holo scratch across the artwork."]);
});

test("grades never exceed what the reported wear allows", () => {
    const result = photoGradeResult("id", answer({ conditionAssessment: assessment({ grade: 10, cgcGrade: 10, condition: "mint" }) }), ["front", "back"]);
    assert.equal(result.psa, 5, "holo scratching, corner wear and centering limit the estimate");
    assert.equal(result.cgc, 5.5);
    assert.equal(result.condition, "MP");
});

test("a claimed grade without back coverage requests a retake and withholds both estimates", () => {
    const result = photoGradeResult("id", answer({ conditionAssessment: assessment({ coverage: { front: true, back: false, surface: true } }) }), ["front", "back"]);
    assert.equal(result.status, "retake");
    assert.equal(result.retake?.photo, 2);
    assert.deepEqual([result.psa, result.cgc], [null, null]);
});

test("a finished grade stands when a face is shown only by corner or edge notes, never by a claim alone", () => {
    const without = (area: string) => assessment().findings.filter(f => f.area !== area);
    const front = photoGradeResult("id", answer({ conditionAssessment: assessment({ findings: without("front") }) }), ["front", "back"]);
    assert.equal(front.status, "graded", "corners and edges cite the front photo");
    const unseen = photoGradeResult("id", answer({ conditionAssessment: assessment({ findings: without("back") }) }), ["front", "back"]);
    assert.deepEqual([unseen.status, unseen.retake?.photo], ["retake", 2], "nothing cites the back photo");
    const backEdge = [...without("back"), { area: "edges", detail: "Slight whitening on the back edge.", photoIndices: [2], severity: "minor" }];
    assert.equal(photoGradeResult("id", answer({ conditionAssessment: assessment({ findings: backEdge }) }), ["front", "back"]).status, "graded");
    const hidden = backEdge.map(f => f.photoIndices[0] === 2 ? { ...f, severity: "unassessable" } : f);
    assert.notEqual(photoGradeResult("id", answer({ conditionAssessment: assessment({ findings: hidden }) }), ["front", "back"]).status, "graded");
});

test("long wording, line breaks and repeated photo numbers never cost a grade, and nothing else is changed", async () => {
    const long = "Light whitening along the edge. ".repeat(20);
    const findings = assessment().findings.map((f, i) => i ? f : { ...f, detail: long, photoIndices: [1, 1] });
    const wordy = answer({ conditionAssessment: assessment({ findings, summary: "Light wear.\n" + long }) });
    const grade = createPhotoGrader({ store: createGradeStore({ directory: path.join(isolatedDataDir, "wordy") }), run: async () => wordy });
    const { output } = await grade(parsePhotos({ front: jpeg("w1"), back: jpeg("w2") }));
    const result = photoGradeResult("id", output, ["front", "back"]), plain = photoGradeResult("id", answer(), ["front", "back"]);
    assert.equal(result.status, "graded");
    assert.deepEqual([result.psa, result.cgc, result.condition], [plain.psa, plain.cgc, plain.condition]);
    const { summary } = (output as { conditionAssessment: { summary: string } }).conditionAssessment;
    assert.ok(summary.length <= CONDITION_LIMITS.summary && summary.endsWith("…"));
    for (const broken of [null, { nonsense: true }, answer({ conditionAssessment: assessment({ grade: 11 }) }), answer({ conditionAssessment: assessment({ findings: "none" }) })])
        assert.equal(photoGradeResult("id", tidyPhotoGradeOutput(broken), ["front", "back"]).status, "ungradable");
    assert.equal(PHOTO_GRADE_SCHEMA.properties.conditionAssessment.properties.findings.maxItems, CONDITION_LIMITS.findings);
});

test("a saved unreadable answer is not replayed when someone retries the same photos", async () => {
    const request = { prompt: "p", instructions: "i", schema: {}, schemaName: "s", images: [jpeg("r1"), jpeg("r2")] };
    const key = "user-photo-grade:v1:" + sha256(JSON.stringify(userPhotoGradeBody(request)));
    await writeCache(key, { version: 1, output: { unreadable: true } });
    assert.deepEqual(await runUserPhotoGrade(request), { unreadable: true }, "other callers keep the paid answer");
    // Paid AI has no budget set up in tests, so asking again is refused before anything is sent.
    await assert.rejects(runUserPhotoGrade(request, undefined, undefined, () => false));
    assert.deepEqual(await runUserPhotoGrade(request, undefined, undefined, () => true), { unreadable: true });
    assert.ok(await readCache(key, Infinity));
});

test("a paused spending check answers plainly and My grades says when storage is down", async () => {
    const app = express(), down = async () => { throw new AiSpendingError("AI_PAUSED", "Shared AI spending could not be verified."); };
    app.use(express.json(), (_req, res, next) => { res.locals.account = { id: "u", email: "u@example.com" }; next(); });
    app.use("/grade", photoGradeRoutes({ daily: down, required: () => false }));
    app.use("/mine", gradeHistoryRoutes({ ...savedGrades(), list: async () => { throw new Error("offline"); } }));
    const listener = app.listen(0, "127.0.0.1");
    await once(listener, "listening");
    try {
        const base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
        const grade = await fetch(base + "/grade", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ photos: { front: jpeg("a"), back: jpeg("b") } }) });
        assert.equal(grade.status, 503);
        assert.match((await grade.json() as any).error, /unavailable right now.*weren't charged/);
        const mine = await fetch(base + "/mine");
        assert.equal(mine.status, 503);
        assert.match((await mine.json() as any).error, /can't be reached/);
    } finally { listener.close(); }
});

test("an unusable photo asks for a retake and shows no grade", () => {
    const result = photoGradeResult("id", retakeAnswer(), ["front", "back"]);
    assert.equal(result.status, "retake");
    assert.deepEqual(result.retake, { problems: ["glare"], advice: "Tilt the card away from the lamp.", photo: 1, role: "front" });
    assert.equal(result.psa, null);
    const closeUp = photoGradeResult("id", answer({ photoCheck: { usable: false, problems: ["blurry"], retakePhoto: 3, advice: "Hold steady." } }), ["front", "back", "close-up"]);
    assert.deepEqual([closeUp.retake?.photo, closeUp.retake?.role], [3, "close-up"]);
    assert.equal(photoGradeResult("id", { nonsense: true }, ["front"]).status, "ungradable");
    assert.equal(photoGradeResult("id", answer({ photoCheck: { usable: false, problems: [], retakePhoto: 2, advice: "x" } }), ["front"]).status, "ungradable",
        "a retake of a photo that was not sent is invalid");
});

test("condition codes and area grouping", () => {
    assert.deepEqual(["mint", "near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged", null].map(value => conditionCode(value as never)),
        ["NM", "NM", "LP", "MP", "HP", "DMG", null]);
    assert.deepEqual(areaNotes([]).map(area => area.severity), [null, null, null, null]);
    assert.equal(areaNotes([{ area: "edges", detail: "Hidden by the sleeve.", photoIndices: [], severity: "unassessable" }])[1].severity, "unassessable");
});

test("corrections are checked", () => {
    assert.deepEqual(parseCorrection({ psa: 8, cgc: 8.5, condition: "NM", note: " PSA 8 in 2025 " }), { psa: 8, cgc: 8.5, condition: "NM", note: "PSA 8 in 2025" });
    for (const bad of [{}, { psa: 11 }, { psa: 7.5 }, { cgc: 8.25 }, { condition: "Mint" }, { note: "x".repeat(501) }, null, []])
        assert.equal(parseCorrection(bad), null);
});

test("the same photos are graded once; the grade store answers repeats", async () => {
    let calls = 0;
    const grade = createPhotoGrader({ store: createGradeStore({ directory: path.join(isolatedDataDir, "grades-reuse") }),
        run: async () => { calls++; return answer(); } });
    const photos = (front: string, ...closeUps: string[]) => parsePhotos({ front, back: jpeg("back"), closeUps });
    const first = await grade(photos(jpeg("same")));
    const again = await grade(photos(jpeg("same")));
    assert.equal(calls, 1);
    assert.deepEqual([first.reused, again.reused], [false, true]);
    await grade(photos(jpeg("same"), jpeg("corner")));
    assert.equal(calls, 2, "adding a close-up is a new grade");
    const noted = { ...photos(jpeg("same")), notes: "Corner nick?" };
    await grade(noted);
    assert.equal((await grade(noted)).reused, true);
    assert.equal(calls, 3, "different notes must not get an unrelated cached answer");
});

test("a search buys a pack of photo grades; the free search first, then paid ones", async () => {
    const clock = { now: Date.parse("2026-12-18T19:00:00Z") };
    const balance = createBalanceStore(path.join(isolatedDataDir, "balance-grades.json"), () => clock.now);
    assert.deepEqual(await balance.chargePhotoGrade("a", "00000000-0000-4000-8000-000000000001"), { kind: "free", gradesLeft: 9 });
    for (let index = 2; index <= 10; index++) await balance.chargePhotoGrade("a", `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
    assert.equal((await balance.photoGradeStatus("a")).gradesLeft, 0);
    await assert.rejects(balance.chargePhotoGrade("a", "00000000-0000-4000-8000-000000000011"), NoSearchesLeftError);
    await balance.adjustPaid("10000000-0000-4000-8000-000000000000", "admin", "a", 1);
    assert.deepEqual(await balance.chargePhotoGrade("a", "00000000-0000-4000-8000-000000000012"), { kind: "paid", gradesLeft: 9 });
    assert.equal((await balance.status("a")).paid, 0);
});

async function server(options: { unlimited?: boolean; answers: unknown[]; email?: string }) {
    const prior = process.env.POKESCOUT_UNLIMITED_EMAILS;
    process.env.POKESCOUT_UNLIMITED_EMAILS = "owner@example.com";
    const directory = fs.mkdtempSync(path.join(isolatedDataDir, "routes-"));
    const balance = createBalanceStore(path.join(directory, "balance.json"));
    const training = createTrainingData({ directory: path.join(directory, "training") });
    let calls = 0;
    const grade = createPhotoGrader({ store: createGradeStore({ directory: path.join(directory, "grades") }), run: async () => options.answers[calls++ % options.answers.length] });
    const app = express();
    app.use(express.json({ limit: "12mb" }));
    let accountId = "user-1";
    app.use((_req, res, next) => { res.locals.account = { id: accountId, email: options.email ?? "player@example.com", status: "active" }; next(); });
    const history = savedGrades(path.join(directory, "history"));
    app.use("/api/my-grades", gradeHistoryRoutes(history));
    app.use("/api/photo-grade", photoGradeRoutes({ grade, history, balance, training, required: () => true, daily: async () => ({ committedUsd: 0, limitUsd: 3 }),
        vpn: async () => false, cost: async () => 0.004 }));
    const listener = app.listen(0, "127.0.0.1");
    await once(listener, "listening");
    const base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/api/photo-grade`;
    const call = async (url: string, init?: RequestInit) => { const response = await fetch(base + url, init); return { status: response.status, body: await response.json() as any }; };
    const post = (body: unknown) => call("", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { balance, directory, post, call, base, calls: () => calls, as: (id: string) => { accountId = id; }, close: () => { listener.close(); process.env.POKESCOUT_UNLIMITED_EMAILS = prior; } };
}

test("a malformed answer permits an unchanged user retry without spending a grade or caching the error", async () => {
    const app = await server({ answers: [{ invalid: true }, answer()] });
    try {
        const photos = { front: jpeg("one"), back: jpeg("two") };
        const before = await app.balance.photoGradeStatus("user-1");
        const first = await app.post({ photos });
        assert.equal(first.status, 502);
        assert.equal(first.body.code, "GRADE_RESPONSE_INVALID");
        assert.equal(app.calls(), 1, "no automatic retry");
        assert.deepEqual(await app.balance.photoGradeStatus("user-1"), before);
        assert.equal(fs.existsSync(path.join(app.directory, "training")), false);
        const retry = await app.post({ photos });
        assert.equal(retry.body.status, "graded");
        assert.equal(retry.body.reused, false);
        assert.equal((await app.post({ photos })).body.reused, true);
        assert.equal(app.calls(), 2);
    } finally { app.close(); }
});

const spotless = (psa = 10, cgc = 10) => answer({ conditionAssessment: assessment({ condition: "mint", grade: psa, cgcGrade: cgc, confidence: "high",
    findings: ["front", "back", "corners", "edges", "surface"].map(area => ({ area, detail: "Clean.", severity: "none-visible",
        photoIndices: area === "front" ? [1] : area === "back" ? [2] : [1, 2] })) }) });
const lit = (front: string) => ({ front: jpeg(front), back: jpeg("back"), closeUps: [jpeg("lamp-l"), jpeg("lamp-r")],
    capture: ["front", "back", "lamp-left", "lamp-right"].map(kind => ({ kind, issues: [] })) });

test("a 10 asks for the lamp photos free, then is graded and charged once with them", async () => {
    const app = await server({ answers: [spotless()] });
    try {
        const before = await app.balance.photoGradeStatus("user-1");
        const asked = await app.post({ photos: { front: jpeg("clean"), back: jpeg("back") }, lamp: "ask" });
        assert.equal(asked.status, 200);
        assert.deepEqual([asked.body.status, asked.body.psa, asked.body.cgc, asked.body.condition, asked.body.areas], ["lamp", null, null, null, []]);
        assert.equal(asked.body.savedToGrades, false);
        assert.deepEqual(await app.balance.photoGradeStatus("user-1"), before, "asking is free");
        const lampLit = await app.post({ photos: lit("clean"), lamp: "ask" });
        assert.deepEqual([lampLit.body.status, lampLit.body.psa, lampLit.body.savedToGrades], ["graded", 10, true]);
        assert.equal(lampLit.body.allowance.gradesLeft, 9);
        assert.equal(app.calls(), 2);
    } finally { app.close(); }
});

test("finishing without the lamp photos gives 9 at most, reuses the answer and is charged once", async () => {
    const app = await server({ answers: [spotless()] });
    try {
        const photos = { front: jpeg("clean"), back: jpeg("back") };
        const asked = await app.post({ photos, lamp: "ask" });
        await app.post({ photos, lamp: "ask" });
        const skipped = await app.post({ photos, lamp: "skip" });
        assert.deepEqual([skipped.body.status, skipped.body.psa, skipped.body.cgc, skipped.body.reused], ["graded", 9, 9.5, false]);
        assert.equal(skipped.body.id, asked.body.id, "the saved photos and answer belong to this grade");
        assert.equal(skipped.body.savedForTraining, true);
        assert.match(skipped.body.summary, /A 10 needs the two lamp photos\.$/);
        assert.equal(skipped.body.allowance.gradesLeft, 9);
        const again = await app.post({ photos, lamp: "skip" });
        assert.deepEqual([again.body.psa, again.body.reused, again.body.allowance.gradesLeft], [9, true, 9], "a repeat stays free");
        assert.equal(app.calls(), 1);
    } finally { app.close(); }
});

test("the lamp step leaves every other grade and older clients alone", async () => {
    const app = await server({ answers: [spotless(9, 9.5), spotless()] });
    try {
        assert.equal((await app.post({ photos: { front: jpeg("nine"), back: jpeg("back") }, lamp: "ask" })).body.psa, 9);
        for (const lamp of [undefined, "other"])
            assert.equal((await app.post({ photos: { front: jpeg("ten"), back: jpeg("back") }, lamp })).body.psa, 10);
    } finally { app.close(); }
    const result = photoGradeResult("x", spotless(9, 10), ["front", "back"]);
    assert.equal(withLampRule(result, undefined, "ask").status, "lamp", "a CGC 10 is a 10 too");
    const one = [{ kind: "front", issues: [] }, { kind: "back", issues: [] }, { kind: "lamp-left", issues: [] }] as never;
    assert.equal(withLampRule(result, one, "skip").cgc, 9.5, "one lamp photo is not enough");
});

test("lamp photos are explained to the grader, and copies are refused", () => {
    const parsed = parsePhotos(lit("clean"));
    assert.match(photoPrompt(parsed.roles, null, parsed.capture), /lampGuide/);
    assert.doesNotMatch(photoPrompt(["front", "back"], null, parsed.capture!.slice(0, 2)), /lampGuide/);
    for (const closeUps of [[jpeg("same"), jpeg("same")], [jpeg("clean"), jpeg("lamp-r")]])
        assert.throws(() => parsePhotos({ ...lit("clean"), closeUps }), /photos are the same/);
});

test("a delivered grade spends from the pack; a retake or repeat costs nothing", async () => {
    const app = await server({ answers: [retakeAnswer(), answer()] });
    try {
        assert.equal((await app.post({ photos: { front: jpeg("good") } })).status, 400);
        const retake = await app.post({ photos: { front: jpeg("glare"), back: jpeg("back") } });
        assert.equal(retake.body.status, "retake");
        assert.equal((await app.balance.photoGradeStatus("user-1")).freeToday, true, "a retake request does not open a pack");
        const graded = await app.post({ photos: { front: jpeg("good"), back: jpeg("back") } });
        assert.equal(graded.body.status, "graded");
        assert.equal(graded.body.costUsd, null, "only administrators see the AI cost");
        assert.deepEqual(graded.body.allowance, { unlimited: false, gradesLeft: 9, gradesPerSearch: 10, canOpenPack: false, nextFreeAt: graded.body.allowance.nextFreeAt });
        const repeat = await app.post({ photos: { front: jpeg("good"), back: jpeg("back") } });
        assert.equal(repeat.body.reused, true);
        assert.equal(repeat.body.allowance.gradesLeft, 9);
        const index = fs.readFileSync(path.join(app.directory, "training", "index.ndjson"), "utf8").trim().split("\n").map(line => JSON.parse(line));
        assert.deepEqual(index.map(line => [line.type, line.status]), [["grade", "retake"], ["grade", "graded"]], "every answered grade is kept once, retakes too");
        assert.equal((await app.post({ photos: { front: "nope", back: jpeg("back") } })).status, 400);
    } finally { app.close(); }
});

test("with no searches left, grading is refused before any AI call", async () => {
    const app = await server({ answers: [answer()] });
    try {
        await app.balance.chargePhotoGrade("user-1", "00000000-0000-4000-8000-0000000000aa");
        for (let index = 0; index < 9; index++) await app.balance.chargePhotoGrade("user-1", `00000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`);
        const refused = await app.post({ photos: { front: jpeg("late"), back: jpeg("back") } });
        assert.equal(refused.status, 402);
        assert.equal(refused.body.code, "NO_SEARCHES_LEFT");
    } finally { app.close(); }
});

test("unlimited accounts grade without spending searches", async () => {
    const app = await server({ answers: [answer()], email: "owner@example.com" });
    try {
        const graded = await app.post({ photos: { front: jpeg("owner"), back: jpeg("back") } });
        assert.equal(graded.body.allowance.unlimited, true);
        assert.equal((await app.balance.photoGradeStatus("user-1")).freeToday, true);
    } finally { app.close(); }
});

test("every grade's photos are saved with the result and an index line; the owner can correct it", async () => {
    const app = await server({ answers: [answer()] });
    try {
        const graded = await app.post({ photos: { front: jpeg("keep"), back: jpeg("keep-back"), closeUps: [jpeg("corner"), jpeg("edge")] } });
        assert.equal(graded.body.savedForTraining, true);
        const folder = path.join(app.directory, "training", graded.body.id);
        assert.deepEqual(fs.readdirSync(folder).sort(), ["01-front.jpg", "02-back.jpg", "03-close-up.jpg", "04-close-up.jpg", "record.json"]);
        assert.equal(fs.readFileSync(path.join(folder, "01-front.jpg"), "utf8"), "photo-keep".padEnd(30, "."));
        const saved = JSON.parse(fs.readFileSync(path.join(folder, "record.json"), "utf8"));
        assert.equal(saved.accountId, "user-1");
        assert.equal(saved.output.conditionAssessment.grade, 7);
        const line = JSON.parse(fs.readFileSync(path.join(app.directory, "training", "index.ndjson"), "utf8").trim());
        assert.deepEqual([line.id, line.psa, line.condition, line.photos], [graded.body.id, 5, "MP", ["front", "back", "close-up", "close-up"]]);

        const correction = { psa: 9, cgc: 9, condition: "NM", note: "Came back a PSA 9" };
        const send = () => app.call(`/${graded.body.id}/correction`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(correction) });
        app.as("someone-else");
        assert.equal((await send()).status, 404);
        app.as("user-1");
        assert.equal((await send()).status, 200);
        assert.equal(JSON.parse(fs.readFileSync(path.join(folder, "record.json"), "utf8")).correction.psa, 9);
        assert.equal(fs.readFileSync(path.join(app.directory, "training", "index.ndjson"), "utf8").trim().split("\n").length, 2);
    } finally { app.close(); }
});

test("the two-face gate runs before spending, and saved answers, photos, names and deletes belong only to the signed-in owner", async () => {
    const note = { kind: "question", said: "Corner nick?", answer: "The corner shows slight whitening.", changedGrade: false };
    const app = await server({ answers: [answer({ noteAnswers: [note, { answer: 42 }] })] });
    const url = new URL("/api/my-grades", app.base).toString();
    const list = async () => (await fetch(url)).json() as Promise<any[]>;
    const change = (path: string, method: string, body: unknown) => fetch(url + path, {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    try {
        const bytes = await sharp({ create: { width: 48, height: 64, channels: 3, background: "navy" } }).jpeg().toBuffer();
        const front = "data:image/jpeg;base64," + bytes.toString("base64");
        assert.equal((await app.post({ photos: { front } })).status, 400);
        assert.equal((await app.post({ photos: { front, back: front } })).status, 400);
        assert.equal(app.calls(), 0);
        const grade = await app.post({ photos: { front, back: jpeg("b"), notes: "  Corner nick? " } });
        assert.equal(grade.body.savedToGrades, true);
        const rows = await list(), id = grade.body.id;
        assert.equal(rows.length, 1);
        assert.deepEqual(rows[0].answers, [note]);
        assert.equal(rows[0].notes, "Corner nick?");
        assert.equal((await fetch(app.base + "/../my-grades/" + id + "/thumbnail")).headers.get("content-type"), "image/jpeg");
        assert.equal((await change("/" + id, "PATCH", { title: "  My card " })).status, 200);
        assert.equal((await change("/" + id, "PATCH", { title: "x".repeat(81) })).status, 400);
        app.as("user-2");
        assert.deepEqual(await list(), []);
        assert.equal((await fetch(url + "/" + id)).status, 404);
        assert.equal((await fetch(url + "/" + id + "/thumbnail")).status, 404);
        assert.equal((await change("/" + id, "PATCH", { title: "taken" })).status, 404);
        await change("", "DELETE", { ids: [id] });
        app.as("user-1");
        assert.equal((await list())[0].title, "My card");
        assert.equal((await change("", "DELETE", { ids: [id] })).status, 200);
        assert.equal((await fetch(url + "/" + id)).status, 404);
        assert.deepEqual(await list(), []);
    } finally { app.close(); }
});

test("one grade fits its own limit even with the most photos and a full note", () => {
    const roles = ["front", "back", ...Array(MAX_PHOTOS - 2).fill("close-up")] as ("front" | "back" | "close-up")[];
    const capture = roles.map(() => ({ kind: "corner-bottom-right" as const, warnings: [] }));
    const body = userPhotoGradeBody({ images: roles.map((_, index) => jpeg(String(index))), prompt: photoPrompt(roles, "x".repeat(MAX_NOTES_LENGTH), capture),
        instructions: PHOTO_GRADE_INSTRUCTIONS, schema: PHOTO_GRADE_SCHEMA, schemaName: PHOTO_GRADE_SCHEMA_NAME });
    const held = estimateRequestUsd(body, requestTier({}, "grade"));
    assert.ok(held <= STAGE_CEILINGS.grade, `${held} is over ${STAGE_CEILINGS.grade}`);
});

test("the written summary comes from the ratings shown, so it can't disagree with the grade", () => {
    const summary = (findings: unknown[], overrides = {}) => photoGradeResult("id", answer({ conditionAssessment: assessment({ findings, summary: "A lightly played card, about PSA 8.", ...overrides }) }), ["front", "back"]);
    const faces = [{ area: "front", detail: "The front is clean.", photoIndices: [1], severity: "none-visible" }, { area: "back", detail: "The back is clean.", photoIndices: [2], severity: "none-visible" }];
    const worn = summary([...faces, { area: "corners", detail: "Whitening on all four corners.", photoIndices: [2], severity: "moderate" },
        { area: "edges", detail: "Whitening along both long edges.", photoIndices: [2], severity: "moderate" }, { area: "centering", detail: "About 70/30.", photoIndices: [1], severity: "moderate" }], { grade: 8, cgcGrade: 8 });
    assert.equal(worn.condition, "MP");
    assert.equal(worn.summary, "Moderate wear on the corners and edges. No wear seen on the surface. The borders are clearly uneven.");
    const creased = summary([...faces, { area: "back", detail: "A crease crosses the lower left corner.", photoIndices: [2], severity: "major" }]);
    assert.equal(creased.psa, 3);
    assert.match(creased.summary, /^The card has a crease\. Heavy wear on the surface\./);
});

test("wear that slabs below PSA 6 share limits the grade, and a possible crease says what to photograph", () => {
    const clean = (area: string, photo: number) => ({ area, detail: `Clean ${area}.`, photoIndices: [photo], severity: "none-visible" });
    const grade = (edges: string, corners: string, front = "Clean front.") => photoGradeResult("id", answer({ conditionAssessment: assessment({ grade: 8, cgcGrade: 8, findings: [{ ...clean("front", 1), detail: front }, clean("back", 2), clean("surface", 1),
        { area: "edges", detail: "White nicks at the back top edge.", photoIndices: [2], severity: edges }, { area: "corners", detail: "White tips on the back.", photoIndices: [2], severity: corners }] }) }), ["front", "back"]);
    assert.equal(grade("minor", "trace").psa, 8);
    assert.deepEqual([grade("minor", "minor").psa, grade("minor", "minor").cgc], [6, 6.5]);
    const repeated = grade("moderate", "none-visible");
    assert.deepEqual([repeated.psa, repeated.cgc, repeated.condition], [4, 4.5, "MP"]);
    const unsure = grade("minor", "trace", "A pale line crosses the text, which may be a crease.");
    assert.equal(unsure.psa, null);
    assert.match(unsure.summary, /could be a crease/);
});

test("a listing's photos are put in the grader's order, front and back first", async () => {
    let sent: { images: string[]; roles: string[] } | undefined;
    const grade = async (photos: { images: string[]; roles: string[] }) => { sent = photos; return { output: answer(), reused: false, receipt: null }; };
    const result = await gradeListingPhotos(["a", "b", "c", "d"], { front: 3, back: 1, grade });
    assert.deepEqual(sent, { images: ["c", "a", "b", "d"], roles: ["front", "back", "close-up", "close-up"], notes: null });
    assert.deepEqual([result.status, result.psa, result.reused], ["graded", 5, false]);
    await assert.rejects(gradeListingPhotos(["a"], { grade }), PhotoGradeInputError);
});

test("one area holds the grade back only when its wear is the worst and more than a tiny flaw", () => {
    const areas = (...severities: (AreaSeverity | null)[]) => severities.map((severity, i) => ({ area: (["corners", "edges", "surface", "centering"] as const)[i]!, severity, notes: [] }));
    assert.equal(limitingArea(areas("trace", "minor", "none-visible", "trace")), "edges");
    assert.equal(limitingArea(areas("minor", "major", "moderate", null)), "edges");
    assert.equal(limitingArea(areas("minor", "minor", "none-visible", "trace")), null, "two areas share the worst wear");
    assert.equal(limitingArea(areas("trace", "none-visible", "none-visible", "none-visible")), null, "a tiny flaw");
    assert.equal(limitingArea(areas("unassessable", null, "none-visible", null)), null);
    assert.equal(limitingArea([]), null);
});

const backCorners = ["back-corner-top-left", "back-corner-top-right", "back-corner-bottom-left", "back-corner-bottom-right"];
const hints = (...kinds: string[]) => ["front", "back", ...kinds].map(kind => ({ kind, issues: [] })) as never;
const unusable = (...problems: string[]) => answer({ photoCheck: { usable: false, problems, retakePhoto: 1, advice: "Take the card out of the holder." } });

test("a holder in the way asks for close-ups of the back, and never to take the card out", () => {
    const rule = (output: unknown, capture?: never) => withHolderRule(photoGradeResult("id", output, ["front", "back"]), output, capture);
    const ask = rule(unusable("in-thick-holder"));
    assert.deepEqual([ask.status, ask.retake?.closeUps, ask.retake?.role, ask.psa], ["retake", true, "back", null]);
    assert.match(ask.summary, /^Leave the card in its holder/);
    assert.equal(rule(unusable("in-thick-holder"), hints(...backCorners.slice(1))).retake?.closeUps, true, "three close-ups are not the full set");
    // The same step is never asked for twice, and another problem needs the photo itself again.
    for (const other of [rule(unusable("in-thick-holder"), hints(...backCorners)), rule(unusable("in-thick-holder", "glare"))]) {
        assert.deepEqual([other.status, other.retake?.closeUps, other.retake?.photo], ["retake", undefined, 1]);
        assert.match(other.retake!.advice, /^Leave the card in its holder/);
        assert.equal(other.summary, other.retake!.advice);
    }
    const glare = photoGradeResult("id", retakeAnswer(), ["front", "back"]), graded = photoGradeResult("id", answer(), ["front", "back"]);
    assert.equal(withHolderRule(glare, retakeAnswer()), glare, "other retakes keep the grader's own advice");
    assert.equal(withHolderRule(graded, answer()), graded);
});

test("close-ups of the back carry their own guide, each corner needs its own photo, and other prompts stay the same", () => {
    const parse = (closeUps: string[]) => parsePhotos({ front: jpeg("f"), back: jpeg("b"), closeUps, capture: hints(...backCorners) });
    const parsed = parse(["1", "2", "3", "4"].map(jpeg)), prompt = photoPrompt(parsed.roles, null, parsed.capture);
    assert.match(prompt, /holderGuide/);
    assert.doesNotMatch(prompt, /lampGuide/);
    assert.doesNotMatch(photoPrompt(["front", "back"], null, hints()), /holderGuide/);
    assert.throws(() => parse(["1", "2", "3", "3"].map(jpeg)), /separate close-up of each corner/);
    assert.throws(() => parse(["1", "2", "3", "b"].map(jpeg)), /separate close-up of each corner/);
});

test("the full set of back close-ups can show the back's corners and edges for a high grade", () => {
    const findings = ["front", "back", "surface", "corners", "edges"].flatMap(area => [1, 2].filter(photo => !(area === "front" && photo === 2) && !(area === "back" && photo === 1))
        .map(photo => ({ area, severity: "none-visible", detail: `Clean ${area} in photo ${photo}.`,
            photoIndices: photo === 2 && (area === "corners" || area === "edges") ? [3, 4, 5, 6] : [photo] })));
    const output = answer({ conditionAssessment: assessment({ findings, grade: 9, cgcGrade: 9, condition: "mint" }) });
    const roles = ["front", "back", "close-up", "close-up", "close-up", "close-up"] as never;
    assert.equal(photoGradeResult("id", output, roles, hints(...backCorners)).status, "graded");
    assert.notEqual(photoGradeResult("id", output, roles).status, "graded", "unnamed close-ups still can't stand in for the back");
});
