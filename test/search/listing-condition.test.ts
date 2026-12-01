import assert from "node:assert/strict";
import test from "node:test";
import type { ConditionAssessment } from "../../shared/listing-review.ts";
import { CONDITION_SCHEMA, DUAL_GRADE_CONDITION_SCHEMA, findingsCeiling, validConditionShape, validDualGradeConditionShape, validateConditionAssessment } from "../../server/search/listing-condition.ts";

const assessment = (): ConditionAssessment & { cgcGrade: number | null } => ({
    condition: "near-mint", grade: 8, cgcGrade: 8.5, summary: "Very light edge wear; clear front and back with intact gloss.", confidence: "high",
    coverage: { front: true, back: true, surface: true }, findings: [
        { area: "front", detail: "Front is fully visible with intact printed details.", photoIndices: [1], severity: "none-visible" },
        { area: "back", detail: "Back has one small edge touch.", photoIndices: [2], severity: "minor" },
        { area: "surface", detail: "Angled views show intact gloss and no visible scratches.", photoIndices: [3, 4], severity: "none-visible" },
        { area: "corners", detail: "Corners retain their points.", photoIndices: [1, 2], severity: "none-visible" },
        { area: "edges", detail: "One very light edge touch is visible.", photoIndices: [2], severity: "minor" },
        { area: "centering", detail: "Borders are visually well centered on both sides.", photoIndices: [1, 2], severity: "none-visible" },
    ],
});

test("legacy condition schema and evidence remain readable without an invented CGC estimate", () => {
    const { cgcGrade: _unused, ...legacy } = assessment();
    assert.deepEqual(CONDITION_SCHEMA.required, ["condition", "grade", "summary", "confidence", "coverage", "findings"]);
    assert.equal(Object.hasOwn(CONDITION_SCHEMA.properties, "cgcGrade"), false);
    assert.equal(validConditionShape(legacy, 4), true);
    assert.equal(validDualGradeConditionShape(legacy, 4), false);
    assert.deepEqual(validateConditionAssessment(legacy, 4), legacy);
    assert.equal(Object.hasOwn(validateConditionAssessment(legacy, 4), "cgcGrade"), false);
});

test("one assessment preserves distinct PSA and CGC estimates and the original photo citations", () => {
    const result = validateConditionAssessment(assessment(), 4);
    assert.equal(validDualGradeConditionShape(result, 4), true);
    assert.equal(result.grade, 8);
    assert.equal(result.cgcGrade, 8.5);
    assert.deepEqual(result.findings, assessment().findings);
    assert.ok(DUAL_GRADE_CONDITION_SCHEMA.required.includes("cgcGrade"));
});

test("CGC estimates accept current half-point steps, while this product's canonical PSA estimate stays integer", () => {
    for (let grade = 1; grade <= 10; grade += 0.5) {
        assert.equal(validDualGradeConditionShape({ ...assessment(), cgcGrade: grade }, 4), true);
        assert.ok(DUAL_GRADE_CONDITION_SCHEMA.properties.cgcGrade.enum.includes(grade));
    }
    for (const cgcGrade of [0, 0.5, 10.5, 8.25, Number.NaN, Number.POSITIVE_INFINITY, "8.5", undefined]) {
        assert.equal(validDualGradeConditionShape({ ...assessment(), cgcGrade }, 4), false);
    }
    assert.equal(validDualGradeConditionShape({ ...assessment(), grade: 8.5 }, 4), false);
    assert.equal(validDualGradeConditionShape({ ...assessment(), cgcGrade: null }, 4), true);
    assert.equal(validDualGradeConditionShape({ ...assessment(), extra: true }, 4), false);
});

test("ordinary front/back photos retain low-confidence estimates despite surface glare", () => {
    const input = { ...assessment(), confidence: "low" as const, coverage: { front: true, back: true, surface: false },
        findings: assessment().findings.filter(item => item.area !== "surface").concat({ area: "surface", severity: "unassessable", photoIndices: [1], detail: "Holo glare obscures fine scratches." }) };
    const result = validateConditionAssessment(input, 2);
    assert.equal(result.condition, "near-mint"); assert.equal(result.grade, 8); assert.equal(result.cgcGrade, 8.5);
    assert.equal(result.confidence, "low"); assert.equal(result.coverage.surface, false);
    assert.deepEqual(result.findings, input.findings);
});

test("coverage flags do not impose extra photographic requirements or change grades", () => {
    for (const area of ["front", "back", "surface"] as const) {
        const result = validateConditionAssessment({ ...assessment(), coverage: { ...assessment().coverage, [area]: false } }, 4);
        assert.equal(result.grade, 8); assert.equal(result.cgcGrade, 8.5);
    }
    for (const issue of ["stock-photo", "multiple-cards"]) {
        const result = validateConditionAssessment(assessment(), 4, [issue]);
        assert.equal(result.grade, null); assert.equal(result.condition, null);
    }
    const unavailable = validateConditionAssessment({ ...assessment(), findings: [], condition: null, grade: null, cgcGrade: null }, 2);
    assert.equal(unavailable.grade, null);
    assert.equal(validDualGradeConditionShape({ ...assessment(), findings: [{ ...assessment().findings[0]!, photoIndices: [5] }] }, 4), false);
});

test("a missing company estimate never receives the other company's number", () => {
    const noCgc = validateConditionAssessment({ ...assessment(), cgcGrade: null }, 4);
    assert.equal(noCgc.grade, 8);
    assert.equal(noCgc.cgcGrade, null);
    const noPsa = validateConditionAssessment({ ...assessment(), grade: null }, 4);
    assert.equal(noPsa.grade, null);
    assert.equal(noPsa.cgcGrade, 8.5);
});

test("an assessment that could not see the corners or edges shows no grade", () => {
    const holder = assessment();
    holder.findings = holder.findings.map(item => ["corners", "edges"].includes(item.area)
        ? { ...item, detail: "The screwdown holder hides this area.", severity: "unassessable" as const } : item);
    const result = validateConditionAssessment(holder, 4);
    assert.equal(result.condition, null); assert.equal(result.grade, null); assert.equal(result.cgcGrade, null);
    assert.equal(result.confidence, "low");
    assert.equal(result.findings.length, holder.findings.length, "findings and summary are kept");
    const oneVisible = assessment();
    oneVisible.findings = oneVisible.findings.map(item => item.area === "corners" ? { ...item, severity: "unassessable" as const } : item);
    assert.equal(validateConditionAssessment(oneVisible, 4).grade, 8, "visible edges still support a grade");
});

test("two photos or fewer of a card the assessment describes in a thick holder show no grade", () => {
    const twoPhotos = () => { const value = assessment(); value.findings = value.findings.map(item => ({ ...item, photoIndices: [1, 2] })); return value; };
    const screwdown = { ...twoPhotos(), summary: "Raw card in a screwdown holder; glare limits detail." };
    assert.equal(validateConditionAssessment(screwdown, 2).grade, null);
    assert.equal(validateConditionAssessment(screwdown, 4).grade, 8, "more photos can still support a grade");
    const toploader = { ...twoPhotos(), summary: "Raw card in a top loader with light edge wear." };
    assert.equal(validateConditionAssessment(toploader, 2).grade, 8, "a thin top loader is not a thick holder");
});

test("an area that was not photographed can be reported unassessable without a photo citation", () => {
    const noBack = assessment();
    noBack.findings = noBack.findings.map(item => item.area === "back"
        ? { ...item, detail: "Back is not shown, so it cannot be assessed.", photoIndices: [], severity: "unassessable" as const } : item);
    assert.equal(validConditionShape(noBack, 4), true);
    const uncitedWear = assessment();
    uncitedWear.findings = uncitedWear.findings.map(item => item.area === "back" ? { ...item, photoIndices: [] } : item);
    assert.equal(validConditionShape(uncitedWear, 4), false, "observed wear must still cite its photo");
});

test("the grade can never be higher than the assessment's own area findings allow", () => {
    const finding = (area: string, severity: string) => ({ area, severity, detail: `${area} ${severity}`, photoIndices: [1] }) as ConditionAssessment["findings"][number];
    const lugia = [finding("corners", "minor"), finding("edges", "minor"), finding("surface", "none-visible"), finding("centering", "minor")];
    assert.equal(findingsCeiling(lugia), 7, "slight wear on corners and edges is not an 8");
    assert.equal(findingsCeiling([finding("corners", "minor"), finding("edges", "none-visible")]), 8);
    assert.equal(findingsCeiling([finding("corners", "moderate"), finding("edges", "minor")]), 6);
    assert.equal(findingsCeiling([finding("corners", "moderate"), finding("edges", "moderate")]), 5);
    assert.equal(findingsCeiling([finding("back", "major")]), 4);
    assert.equal(findingsCeiling([finding("corners", "none-visible"), finding("centering", "moderate")]), 7);
    assert.equal(findingsCeiling([finding("corners", "unassessable"), finding("edges", "none-visible")]), 10);
    const reading = { ...assessment(), condition: "near-mint", grade: 8, cgcGrade: 8.5, findings: lugia } as ConditionAssessment;
    const capped = validateConditionAssessment(reading, 4);
    assert.deepEqual([capped.condition, capped.grade, capped.cgcGrade], ["near-mint", 7, 7.5]);
    const generous = validateConditionAssessment({ ...reading, condition: "mint", grade: 10, cgcGrade: 10,
        findings: [finding("corners", "moderate"), finding("edges", "none-visible"), finding("surface", "none-visible")] } as ConditionAssessment, 4);
    assert.deepEqual([generous.condition, generous.grade, generous.cgcGrade], ["lightly-played", 6, 6.5], "the label follows the capped grade");
    const strict = validateConditionAssessment({ ...reading, condition: "lightly-played", grade: 6, cgcGrade: 6 } as ConditionAssessment, 4);
    assert.deepEqual([strict.condition, strict.grade, strict.cgcGrade], ["lightly-played", 6, 6], "a grade below the ceiling is never raised");
});
