import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import { miss, summarize, type Case, type Outcome } from "../../scripts/grade-eval/score.ts";

const card = (id: string, known: Partial<Case>): Case => ({ id, photos: [], ...known });
const graded = (id: string, raw: number, psa: number): Outcome => ({ id, status: "graded", raw, psa, cgc: psa, condition: "NM", findings: [], summary: "", output: null, costUsd: 0.004, ms: 1000 });

test("a miss is signed, and a grade inside a known range is no miss", () => {
    assert.equal(miss(card("a", { psa: 8 }), 5), -3);
    assert.equal(miss(card("a", { psa: 5 }), 7), 2);
    assert.equal(miss(card("a", { min: 7, max: 9 }), 8), 0);
    assert.equal(miss(card("a", { min: 7, max: 9 }), 5), -2);
});

test("the summary scores the AI and the shown grade apart, and leaves ungraded cards out of the averages", () => {
    const cases = [card("a", { psa: 8 }), card("b", { psa: 5 }), card("c", { psa: 9 })];
    const result = summarize(cases, [graded("a", 7, 5), graded("b", 6, 6), { ...graded("c", 9, 9), status: "retake", psa: null }]);
    assert.equal(result.notGraded, 1);
    assert.deepEqual([result.ai.averageMiss, result.ai.lean], [1, 0]);
    assert.deepEqual([result.shown.averageMiss, result.shown.lean, result.shown.tooLowBy2], [2, -1, 1]);
    assert.equal(result.byGrade["9"]!.graded, 0);
    assert.equal(result.costUsd, 0.012);
});

test("a card with no known grade is averaged apart and never counted as a correct grade", () => {
    const result = summarize([card("a", { psa: 8 }), card("worn", {})], [graded("a", 7, 7), graded("worn", 4, 3)]);
    assert.equal(result.shown.graded, 1);
    assert.equal(result.averageWithoutKnownGrade, 3);
    assert.deepEqual(Object.keys(result.byGrade), ["8"]);
});

test("rescoring reads the saved answer again instead of repeating the saved grade", () => {
    const cases = path.join(isolatedDataDir, "cases.json"), run = path.join(isolatedDataDir, "run.json");
    writeFileSync(cases, JSON.stringify([card("a", { psa: 8, photos: [{ file: "front.jpg", role: "front" }, { file: "back.jpg", role: "back" }] })]));
    // The saved row says 8, but its answer can't be read, so scoring it again must find no grade.
    writeFileSync(run, JSON.stringify({ outcomes: [graded("a", 8, 8)] }));
    const printed = execFileSync(process.execPath, ["--import", "tsx", "scripts/grade-eval.ts", cases, "--rescore", run], { encoding: "utf8" });
    const result = JSON.parse(printed.slice(printed.indexOf("{\n"))) as ReturnType<typeof summarize>;
    assert.equal(result.notGraded, 1);
    assert.equal(result.shown.graded, 0);
    assert.equal(result.costUsd, 0.004);
});
