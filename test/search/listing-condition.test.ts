import assert from "node:assert/strict";
import test from "node:test";
import type { ConditionAssessment } from "../../shared/listing-review.ts";
import { CONDITION_SCHEMA, DUAL_GRADE_CONDITION_SCHEMA, conditionFromFindings, findingsCeiling, observedCrease, validConditionShape, validDualGradeConditionShape, validateConditionAssessment } from "../../server/search/listing-condition.ts";
import { normalizeSavedCondition } from "../../server/search/review-context.ts";
import { matchesRawCondition, rawConditionFilters } from "../../shared/card-search.ts";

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

test("[critical:photoCrease] explicit photographed card creases cap both estimates regardless of severity", () => {
    for (const severity of ["minor", "moderate", "major"] as const) {
        const findings = assessment().findings.map(item => item.area === "back"
            ? { ...item, severity, detail: "A crease crosses the back of the card." } : item);
        const result = validateConditionAssessment({ ...assessment(), grade: 9, cgcGrade: 9.5, findings }, 4);
        assert.deepEqual([result.condition, result.grade, result.cgcGrade], ["damaged", 3, 3], severity);
    }
    for (const detail of ["No crease is visible", "Possible crease", "A crease on the sleeve", "Unclear if creased",
        "A crease cannot be confirmed", "The holder is creased", "Crease-free", "A scratch, not a crease"]) {
        assert.notEqual(findingsCeiling([{ area: "back", severity: "minor", detail, photoIndices: [2] }]), 3, detail);
    }
});

test("border marks distinguish a specific unresolved fold from ordinary wear and confirmed card damage", () => {
    const read = (detail: string, summary = "Edge chipping. No definite crease is visible.") => {
        const source = assessment();
        return validateConditionAssessment({ ...source, summary, findings: source.findings.map(f => f.area === "front"
            ? { ...f, severity: "minor", photoIndices: [1, 3], detail } : f) }, 4);
    };
    for (const detail of ["Possible crease near the lower border.", "A horizontal line may indicate a crease.",
        "A crease-like mark on the right edge.", "The line appears to be a crease.", "A line crosses the card. Is it a crease?",
        "A short horizontal line may be glare or a crease.", "A fold cannot be ruled out near the right edge.",
        "Cannot tell if the line is a crease on the card or on the sleeve.",
        "Possible creasing near the border.", "A fold is possible at this spot.", "No creases, possible bend on the back.",
        "A faint crease or reflection across the border.", "Crease?", "Could the mark be a fold?",
        "A faint reflection or crease across the border.", "It could be the sleeve or a crease in the card.",
        "Glare or a faint crease.", "A crease or faint glare.", "A print line or a slight fold in the card.",
        "A crease is possible near the lower edge.", "The line looks like a crease.", "Possible bends or folds.",
        "A line crosses the front. Cannot determine whether it is a crease or reflection."]) {
        const result = read(detail);
        assert.deepEqual([result.grade, result.cgcGrade, result.condition], [null, null, null], detail);
        assert.equal(result.confidence, "low");
    }
    assert.equal(read("A line crosses the right border.", "Cannot exclude a fold at this spot.").grade, null);
    for (const detail of ["A short horizontal crease crosses the right front border, no dents.",
        "A clear crease across the card. The holder is intact.", "A crease crosses the back, no scratches or bends."]) {
        const result = read(detail);
        assert.deepEqual([result.grade, result.cgcGrade, result.condition], [3, 3, "damaged"], detail);
    }
    for (const detail of ["No definite crease is visible.", "A scratch, not a crease.", "A visible print line. No fold.",
        "A crease in the sleeve.", "A possible crease on the holder.", "The reflection moves with the sleeve.",
        "A small scratch, no dents or creases.", "No creases, bends or folds.", "A crease-free front.",
        "A line may be glare, not a crease.", "The sleeve has a crease. The card is intact.",
        "Possible dust with no evidence of a crease.", "The scratch is not a card crease.",
        "No creasing.", "Possible creasing in the sleeve."]) {
        const result = read(detail);
        assert.ok(result.grade && result.grade > 3, detail);
        assert.notEqual(result.condition, "damaged", detail);
    }
});

test("negated wear lists do not hide independent damage in the same description", () => {
    const read = (detail: string) => {
        const source = assessment();
        source.findings[0] = { ...source.findings[0], severity:"minor", detail };
        return validateConditionAssessment(source,4,[],"search");
    };
    for (const detail of ["No definite scratch or crease.", "No clear deep scratch or crease is visible.",
        "No obvious stains, scratches or bends.", "Without a distinct scratch or fold.",
        "No crease on the front and no bend on the back.", "A scratch, not a crease.",
        "No scratches, creases and bends.", "No crease or dent visible.", "No crease and no pressure marks.",
        "No scratches, clear creases, or dents were found.",
        "No concerns, no crease visible at the lower edge.", "No definite scratch or crease is visible.",
        "No scratches, clear bends or folds.",
        "No clearly discernible scratch or crease.", "No other obvious major scratch or crease.",
        "No clear severe scratch or bend.", "The surface appears intact without an observed crease or scratch.",
        "A possible crease in the sleeve.", "The sleeve has a crease, not the card.",
        "The shipping box is creased.", "No crease above the evolution box.",
        "Looks like glare. No identifiable scratch or bend."]) {
        assert.ok(read(detail).grade! > 3,detail);
    }
    for (const detail of ["No crease on the front and a possible crease on the back.",
        "No scratch or crease, but a possible fold at the edge.", "No creases, cannot rule out a bend.",
        "Vertical line on the back of the card in a sleeve, cannot rule out a crease.",
        "A faint line crosses the back of the card in the holder; unable to tell whether it is a crease in the sleeve.",
        "A possible crease on the card in the sleeve.", "A scratch or crease near the lower right.",
        "A crease or glare on the back, no crease on the front.", "A crease is not confirmed."]) {
        const a = read(detail);
        assert.deepEqual([a.grade,a.cgcGrade,a.condition],[null,null,null],detail);
    }
    for (const detail of ["A crease crosses the lower right corner, not visible from the front.",
        "A crease runs through the lower border and may reach the text box.",
        "Small crease at top right corner without colour loss.",
        "No crease on front, but a visible crease on back.", "No scratches and a crease crosses the back.",
        "No scratches, a visible crease crosses the back.", "No scuffs, one confirmed bend.",
        "No scratches or marks, a noticeable dent on the lower edge.",
        "No scratches, a clear crease on the back.",
        "No concerns, crease visible at the lower edge.", "No concerns and a crease at the corner.",
        "No concerns, crease is visible on the back.",
        "No scratches, clear crease crosses the back.", "No scratches, crease runs across the front.",
        "No scratches, a crease on the back.",
        "No definite scratch or crease on front. A crease crosses the back.",
        "A clear crease on the card in a sleeve.",
        "A short crease starts at the top edge above the evolution box and breaks the finish of the yellow border.",
        "A crease crosses the attack box.", "A diagonal crease crosses the lower-right retreat bar and V rule box."]) {
        const a = read(detail);
        assert.deepEqual([a.grade,a.cgcGrade,a.condition],[3,3,"damaged"],detail);
    }
});

test("[critical:photoCrease] Bellossom: an unresolved bend in a cited line is neither an ordinary grade nor proven damage", () => {
    const read = (detail: string) => {
        const source = assessment();
        return validateConditionAssessment({ ...source, grade: 5, cgcGrade: 5.5, condition: "moderately-played",
            summary: "Visible back wear includes a pale line. No definite crease is established.",
            findings: source.findings.map(f => f.area === "back" ? { ...f, detail, severity: "moderate" } : f) }, 4);
    };
    const line = "Back visible; a pale line crosses the lower-right area toward the bottom edge. ";
    for (const text of ["It may be a surface mark or bend; no certain crease identified.", "A fold cannot be ruled out.",
        "Possible crease near the bottom border."]) {
        const result = read(line + text);
        assert.deepEqual([result.condition, result.grade, result.cgcGrade], [null, null, null], text);
    }
    assert.equal(read(line + "An angled view confirms a scratch, not a crease.").grade, 5);
    assert.equal(read(line + "It may be glare. No bend is visible.").grade, 5);
    assert.equal(read(line + "A crease runs across the card.").grade, 3);
});

test("[critical:photoCrease] Dark Hypno and Nidoqueen crossing lines require a clear explanation or a confirmed defect", () => {
    const read = (detail: string, summary = "Back has minor whitening.") => {
        const source = assessment();
        return validateConditionAssessment({ ...source, summary, findings: source.findings.map(f => f.area === "front"
            ? { ...f, detail, severity: "moderate" } : f) }, 4);
    };
    const hypno = "Front is visible; several narrow line-like marks cross the upper yellow border and header area.";
    const pichu = "Holo surface has numerous visible scratches or scuff-like lines across the artwork.";
    for (const text of [hypno, pichu, "Several pale lines crossing the artwork.", "Multiple linear marks run across the front border."]) {
        const result = read(text);
        assert.deepEqual([result.condition, result.grade, result.cgcGrade, result.confidence], [null, null, null, "low"], text);
    }
    for (const text of ["No lines cross the artwork.", "Fine scratches cross the artwork.", "Print lines cross the artwork.",
        "Several pale lines crossing the artwork move with the sleeve reflection in the second photo.",
        "The sleeve has several lines across the upper border."]) assert.ok(read(text).grade, text);
    assert.ok(read(hypno, "The lines are print lines confirmed in the second view.").grade);
    assert.equal(read(hypno + " A crease crosses the front border.").grade, 3);
});

test("Magneton 198781309643: a line across the front and a reverse mark need resolution before recommending", () => {
    const original = assessment();
    const read = (back: string) => validateConditionAssessment({ ...original, confidence: "medium",
        summary: "Holder reflections obscure some surface detail. No definite crease is visible.",
        findings: original.findings.map(item => item.area === "front" ? { ...item, severity: "minor",
            detail: "A bright diagonal line crosses the lower artwork and appears consistent with holder glare, not a definite card crease." }
            : item.area === "back" ? { ...item, detail: back } : item) }, 4);
    const suspect = read("A pale scuff-like mark appears near the right edge, though the holder may contribute to the reflection.");
    assert.equal(suspect.confidence, "low");
    assert.equal(suspect.grade, null, "ambiguous damage is not a confirmed crease or an ordinary grade");
    assert.equal(read("No matching line or mark is visible on the back.").confidence, "medium");
});

test("[critical:structural] structural damage, obscured surfaces and inconsistent summaries are handled separately", () => {
    const original = assessment();
    const check = (detail: string) => validateConditionAssessment({ ...original, findings: original.findings.map(item =>
        item.area === "surface" ? { ...item, detail, severity: "minor" } : item) }, 4);
    for (const detail of ["Crease visible through the sleeve", "A bend across the corner", "Dent on back", "A pressure mark",
        "Visible indentation", "Card is folded", "A wrinkle across the front"]) {
        const value = check(detail);
        assert.deepEqual([value.condition, value.grade, value.cgcGrade], ["damaged", 3, 3], detail);
    }
    for (const detail of ["Sleeve is creased", "No visible bends", "Possible dent", "Toploader has a wrinkle", "A fold in the sleeve",
        "A reflection, not a pressure mark", "A bend cannot be confirmed", "Light glare at top, surface fully visible"])
        assert.notEqual(check(detail).grade, 3, detail);
    assert.equal(check("Extensive whitening along both edges and paper loss").grade, 4);
    assert.equal(check("Glare prevents judging scratches").confidence, "low");
    assert.equal(check("Minor glare, details visible").confidence, "high");
    const conflict = { ...original, summary: "A deep crease runs across the artwork." };
    const result = validateConditionAssessment(conflict, 4);
    assert.deepEqual([result.grade, result.cgcGrade, result.condition], [null, null, null]);
    const saved = normalizeSavedCondition({ name: "Nidoking", grader: "raw", condition: "any" }, {
        photos: [1, 2, 3, 4].map(index => ({ index, url: "fixture" })), eligibleForComparison: true,
        conditionAssessment: conflict } as Parameters<typeof normalizeSavedCondition>[1]);
    assert.equal(saved.eligibleForComparison, false);
    assert.equal(validateConditionAssessment({ ...original, summary: "No crease or dent visible." }, 4).grade, 8);
});

test("[critical:mint] mint requires positive coverage of both faces, surface, corners and edges, and is near mint without it", () => {
    const clean = assessment().findings.map(item => ({ ...item, severity: "none-visible" as const, detail: "Clear view with no visible wear." }));
    const input = { ...assessment(), condition: "mint", grade: 9, cgcGrade: 9, findings: clean };
    assert.equal(validateConditionAssessment(input, 4).condition, "mint");
    for (const area of ["front", "back", "surface", "edges", "corners"]) {
        const incomplete = validateConditionAssessment({ ...input, findings: clean.filter(item => item.area !== area) }, 4);
        assert.equal(incomplete.condition, "near-mint", area);
    }
    assert.equal(validateConditionAssessment({ ...input, findings: [] }, 4).condition, null);
    assert.equal(validateConditionAssessment({ ...input, coverage: { ...input.coverage, surface: false } }, 4).condition, "near-mint");
    assert.equal(validateConditionAssessment({ ...input, condition: "lightly-played" }, 4).condition, "lightly-played");
});

test("[critical:mint] a near mint card stays near mint and a mint one mint, whatever its number", () => {
    const clean = assessment().findings.map(item => ({ ...item, severity: "none-visible" as const, detail: "No visible wear." }));
    for (const grade of [null, 6, 7, 8, 9, 10]) for (const seen of ["near-mint", "mint"] as const) {
        const review = { photos: Array(4), eligibleForComparison: true, conditionAssessment: {
            ...assessment(), condition: seen, grade, cgcGrade: 9, findings: clean,
        } } as any;
        for (const condition of ["mint", "near-mint", "mint-or-near-mint", "exclude-damaged"] as const) {
            const checked = normalizeSavedCondition({ name: "Dragonair", grader: "raw", condition }, review);
            assert.equal(checked.conditionAssessment?.condition, seen);
            assert.equal(checked.eligibleForComparison, condition !== "mint" || seen === "mint");
        }
    }
});

test("[critical:mint] collector filters never fall back to a worse condition, and only Near Mint takes a better one", () => {
    const conditions = ["mint", "near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"] as const;
    for (const filter of conditions) {
        assert.ok(rawConditionFilters.includes(filter));
        for (const [index, condition] of conditions.entries()) {
            assert.equal(matchesRawCondition(filter, { grade: [9, 8, 6, 5, 4, 2][index]!, condition }),
                condition === filter || filter === "near-mint" && condition === "mint");
        }
        assert.equal(matchesRawCondition(filter, null), false);
    }
    assert.equal(matchesRawCondition("mint", { condition: "near-mint", grade: 9 }), false, "the number has no say");
    for (const grade of [null, 3, 8]) for (const condition of conditions) assert.equal(matchesRawCondition(condition, { condition, grade }), true);
});

test("[critical:mint] a minor back defect alone prevents a Mint claim without hiding the supported grade", () => {
    const original = assessment();
    const review = { photos: Array(4), eligibleForComparison: true, conditionAssessment: {
        ...original, grade: 9, cgcGrade: 9, findings: original.findings.filter(f => f.area !== "edges"),
    } } as any;
    const saved = normalizeSavedCondition({ name: "Dragonair", grader: "raw", condition: "mint" }, review);
    assert.deepEqual([saved.conditionAssessment?.grade, saved.conditionAssessment?.condition, saved.eligibleForComparison],
        [8, "near-mint", false]);
});

test("[critical:crease] exclude damaged keeps heavy play but rejects a crease after rechecking the photos", () => {
    const review = { photos: Array(4), eligibleForComparison: true, conditionAssessment: {
        ...assessment(), findings: assessment().findings.map(f => f.area === "edges" ?
            { ...f, severity: "major", detail: "Heavy edge wear." } : f),
    } } as any;
    const criteria = { name: "Dragonair", grader: "raw", condition: "exclude-damaged" } as const;
    assert.equal(normalizeSavedCondition(criteria, review).eligibleForComparison, true);
    review.conditionAssessment.findings[4].detail = "A crease crosses the card.";
    const checked = normalizeSavedCondition(criteria, review);
    assert.equal(checked.conditionAssessment?.condition, "damaged");
    assert.equal(checked.eligibleForComparison, false);
    assert.equal(normalizeSavedCondition({ ...criteria, condition: "any" }, review).eligibleForComparison, true);
});

test("saved raw assessments are rechecked against their findings and selected condition", () => {
    const original = assessment();
    original.condition = "near-mint"; original.grade = 7; original.cgcGrade = 7;
    original.findings = original.findings.map(item => ["corners", "edges", "surface"].includes(item.area) ? { ...item, severity: "minor" as const } : item);
    const review = { photos: Array.from({ length: 4 }, (_, index) => ({ index: index + 1 })), conditionAssessment: original, eligibleForComparison: true } as any;
    const nearMint = normalizeSavedCondition({ name: "Ninetales", grader: "raw", condition: "near-mint" }, review);
    assert.deepEqual([nearMint.conditionAssessment?.condition, nearMint.conditionAssessment?.grade, nearMint.eligibleForComparison], ["near-mint", 6, true], "wear lowers the number, and the condition stays the grader's own");
    const any = normalizeSavedCondition({ name: "Ninetales", grader: "raw", condition: "any" }, review);
    assert.deepEqual([any.conditionAssessment?.condition, any.conditionAssessment?.grade, any.eligibleForComparison], ["near-mint", 6, true]);
    assert.equal(original.grade, 7, "the retained receipt is not rewritten");
});

test("worse centering never allows a higher grade on a clean card", () => {
    const limit = (severity: string) => findingsCeiling(assessment().findings.map(item => item.area === "centering"
        ? { ...item, severity } : { ...item, severity: "none-visible" }) as ConditionAssessment["findings"]);
    assert.deepEqual(["none-visible", "trace", "minor", "moderate", "major"].map(limit), [10, 9, 9, 7, 5]);
});
test("worse centering never raises the grade of a worn card", () => {
    const grades = (["none-visible", "minor", "moderate", "major"] as const).map(severity => {
        const findings = assessment().findings.map(item => item.area === "centering" ? { ...item, severity }
            : item.area === "corners" ? { ...item, severity: "minor" as const } : item);
        return findingsCeiling(findings);
    });
    assert.deepEqual(grades, [7, 6, 6, 5]);
});

test("only a crease or major wear settles the condition, and lighter wear is the grader's own call", () => {
    const finding = (area: "edges" | "surface", detail: string) => ({ area, detail, severity: "minor" as const, photoIndices: [1] });
    const worn = [finding("edges", "Whitening is visible on several edges."), finding("surface", "The holo has visible scratches."),
        { ...finding("edges", "Light whitening runs along both long edges."), severity: "moderate" as const }];
    for (const wear of [...worn.map(item => [item]), worn]) assert.equal(conditionFromFindings(wear), "near-mint");
    for (const condition of ["near-mint", "lightly-played", "moderately-played"] as const) for (const grade of [4, 6, 8])
        assert.equal(validateConditionAssessment({ ...assessment(), condition, grade, cgcGrade: grade, findings: [...assessment().findings, ...worn] }, 4, [], "search").condition, condition, "no wear count and no number moves it");
    assert.equal(conditionFromFindings([{ ...finding("edges", "Chipping along all four edges."), severity: "major" }]), "heavily-played");
    assert.equal(conditionFromFindings([finding("surface", "A crease crosses the corner.")]), "damaged");
    assert.equal(conditionFromFindings([finding("surface", "No holo scratches are visible.")]), "near-mint");
    const clean = { ...assessment(), grade: 6, cgcGrade: 6.5, findings: assessment().findings.map(item => ({ ...item, severity: "none-visible" as const })) };
    assert.equal(validateConditionAssessment(clean, 4).condition, "near-mint", "a PSA-style estimate is not converted into a raw condition label");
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
    assert.equal(findingsCeiling(lugia), 6, "off-centering adds to wear on corners and edges");
    const ninetales = [finding("corners", "minor"), finding("edges", "minor"), finding("surface", "minor"), finding("centering", "minor")];
    assert.equal(findingsCeiling(ninetales), 5, "wear across corners, edges and surface plus off-centering cannot remain a 7");
    assert.equal(findingsCeiling([finding("corners", "minor"), finding("edges", "none-visible")]), 8);
    assert.equal(findingsCeiling([finding("corners", "moderate"), finding("edges", "minor")]), 6);
    assert.equal(findingsCeiling([finding("corners", "moderate"), finding("edges", "moderate")]), 5);
    assert.equal(findingsCeiling([finding("back", "major")]), 4);
    assert.equal(findingsCeiling([{ ...finding("back", "major"), detail: "A crease crosses the top of the back." }]), 3);
    assert.equal(findingsCeiling([{ ...finding("back", "major"), detail: "Heavy surface wear; no crease is visible." }]), 4);
    assert.equal(findingsCeiling([finding("corners", "none-visible"), finding("centering", "moderate")]), 7);
    assert.equal(findingsCeiling([finding("corners", "unassessable"), finding("edges", "none-visible")]), 10);
    const reading = { ...assessment(), condition: "near-mint", grade: 8, cgcGrade: 8.5, findings: lugia } as ConditionAssessment;
    const capped = validateConditionAssessment(reading, 4);
    assert.deepEqual([capped.condition, capped.grade, capped.cgcGrade], ["near-mint", 6, 6.5]);
    const worn = validateConditionAssessment({ ...reading, grade: 7, cgcGrade: 7, findings: ninetales } as ConditionAssessment, 4);
    assert.deepEqual([worn.condition, worn.grade, worn.cgcGrade], ["near-mint", 5, 5.5]);
    const creased = validateConditionAssessment({ ...reading, grade: 7, cgcGrade: 7,
        findings: [{ ...finding("back", "major"), detail: "A crease crosses the top of the back." }] } as ConditionAssessment, 4);
    assert.deepEqual([creased.condition, creased.grade, creased.cgcGrade], ["damaged", 3, 3]);
    const generous = validateConditionAssessment({ ...reading, condition: "mint", grade: 10, cgcGrade: 10,
        findings: [finding("corners", "moderate"), finding("edges", "none-visible"), finding("surface", "none-visible")] } as ConditionAssessment, 4);
    assert.deepEqual([generous.condition, generous.grade, generous.cgcGrade], ["near-mint", 6, 6.5], "wear rules out mint, and nothing more");
    const strict = validateConditionAssessment({ ...reading, condition: "lightly-played", grade: 6, cgcGrade: 6 } as ConditionAssessment, 4);
    assert.deepEqual([strict.condition, strict.grade, strict.cgcGrade], ["lightly-played", 6, 6], "a grade below the ceiling is never raised");
    const mismatch = validateConditionAssessment({ ...reading, condition: "near-mint", grade: 6, cgcGrade: 6.5 } as ConditionAssessment, 4);
    assert.deepEqual([mismatch.condition, mismatch.grade, mismatch.cgcGrade], ["near-mint", 6, 6.5], "the number and the condition may point different ways");
    const split = validateConditionAssessment({ ...reading, condition: "near-mint", grade: 7, cgcGrade: 6.5 } as ConditionAssessment, 4);
    assert.deepEqual([split.condition, split.grade, split.cgcGrade], ["near-mint", 6, 6.5]);
});

test("Ho-oh regression: photographed corner wear, edge whitening and off-centering cannot all support a seven", () => {
    const report = assessment();
    report.grade = 7;
    report.cgcGrade = 7;
    report.findings = [
        { area: "front", detail: "The card front is shown.", severity: "none-visible", photoIndices: [1] },
        { area: "back", detail: "The card back is shown.", severity: "none-visible", photoIndices: [2] },
        { area: "corners", detail: "Slight wear is visible particularly near the lower corners.", severity: "minor", photoIndices: [1, 2] },
        { area: "edges", detail: "Edge whitening is visible most noticeably along the bottom edge.", severity: "minor", photoIndices: [1, 2] },
        { area: "surface", detail: "No clear scratches or dents are discernible.", severity: "none-visible", photoIndices: [1] },
        { area: "centering", detail: "Front borders appear slightly uneven.", severity: "minor", photoIndices: [1] },
    ];
    const result = validateConditionAssessment(report, 2);
    assert.equal(result.grade, 6);
    assert.equal(result.cgcGrade, 6.5);
});

test("Mr. Mime keeps cited wear without advertising a contradictory condition after a cap or cache read", () => {
    const input = assessment();
    input.condition = "moderately-played";
    input.summary = "Heavy chipping along the top edge. These visible defects support a moderately played assessment and limit estimated grades.";
    input.findings.find(item => item.area === "edges")!.severity = "major";
    const saved = validateConditionAssessment(input, 4);
    assert.equal(saved.condition, "heavily-played");
    assert.equal(saved.summary, "Heavy chipping along the top edge.");
    assert.deepEqual(validateConditionAssessment({ ...saved, summary: input.summary }, 4), saved);
    assert.deepEqual(validateConditionAssessment(saved, 4), saved);
    const evidence = "Holo scratching and edge whitening support a moderately played assessment. Back shows wear.";
    assert.equal(validateConditionAssessment({ ...saved, summary: evidence }, 4).summary,
        "Holo scratching and edge whitening. Back shows wear.");
    const consistent = evidence.replace("moderately", "heavily");
    assert.equal(validateConditionAssessment({ ...saved, summary: consistent }, 4).summary, consistent);
});

test("Pinsir retains observations on both sides of a contradictory wear conclusion", () => {
    const input = assessment();
    input.condition = "heavily-played"; input.grade = 4; input.cgcGrade = 4.5;
    for (const [summary, expected] of [
        ["Holo scratching. Overall wear is consistent with a moderately played card; no clear crease is visible.", "Holo scratching. No clear crease is visible."],
        ["Thin sleeve is visible; the photos support a moderately played condition.", "Thin sleeve is visible."],
        ["Seller described a moderately played card. Edge wear is heavy.", "Seller described a moderately played card. Edge wear is heavy."],
    ]) assert.equal(validateConditionAssessment({ ...input, summary }, 4).summary, expected);
});

test("[critical:photoCrease] Hitmonlee line beyond both edges is inconclusive without independent damage", () => {
    const input = assessment();
    const front = input.findings.find(f => f.area === "front")!;
    front.severity = "major";
    front.detail = "Horizontal crease crosses the lower attack area and continues past both card edges into the background.";
    const disputed = validateConditionAssessment(input, 4);
    assert.deepEqual([disputed.condition, disputed.grade, disputed.cgcGrade, disputed.confidence], [null, null, null, "low"]);
    const back = input.findings.find(f => f.area === "back")!;
    back.detail = "A separate crease runs through the back corner.";
    const confirmed = validateConditionAssessment(input, 4);
    assert.deepEqual([confirmed.condition, confirmed.grade, confirmed.cgcGrade], ["damaged", 3, 3]);
});

test("multiple whitened back corners plus nicks on both faces are distributed wear even if called minor", () => {
    const evidence = assessment();
    const corners = evidence.findings.find(f => f.area === "corners")!;
    const edges = evidence.findings.find(f => f.area === "edges")!;
    Object.assign(corners, { severity: "minor", detail: "Slight rounding/whitening at several corners, more evident along back corners.", photoIndices: [2, 3, 4] });
    Object.assign(edges, { severity: "minor", detail: "Light whitening and small nicks along portions of the yellow front edge and blue back edge.", photoIndices: [1, 2] });
    const result = validateConditionAssessment({ ...evidence, grade: 7, cgcGrade: 7.5 }, 4);
    assert.deepEqual([result.grade, result.cgcGrade], [5, 5.5]);
    for (const detail of ["One small nick on the back edge.", "No nicks on the front and back edges.", "Nicks on the sleeve at front and back."]) {
        const unchanged = evidence.findings.map(f => f.area === "edges" ? { ...f, detail } : f);
        assert.ok(findingsCeiling(unchanged) > 5, detail);
    }
});

test("[critical:photoCrease] a crease-like line after a denied scratch still withholds the grade", () => {
    const grade = (detail: string) => {
        const input = assessment();
        Object.assign(input.findings.find(f => f.area === "edges")!, { detail, photoIndices: [1, 2] });
        return validateConditionAssessment(input, 4).grade;
    };
    for (const detail of ["No scratches, crease-like line at the edge.", "No scratches or dents, fold-like mark near the border."])
        assert.equal(grade(detail), null, detail);
    for (const detail of ["No scratches, creases or dents.", "No crease-like lines are visible.",
        "No scratches, crease on either side.", "No stains, crease at any corner."])
        assert.equal(grade(detail), 8, detail);
    assert.equal(grade("No scratches, crease at the lower corner."), 3);
});

test("barely visible flaws lower a grade gently and never add up to visible wear", () => {
    const finding = (area: string, severity: string, detail = `${area} ${severity}`) => ({ area, severity, detail, photoIndices: [1] }) as ConditionAssessment["findings"][number];
    const all = (severity: string) => ["corners", "edges", "surface", "centering"].map(area => finding(area, severity));
    assert.equal(findingsCeiling([finding("corners", "trace"), finding("edges", "none-visible")]), 9);
    assert.equal(findingsCeiling([finding("centering", "trace")]), 9);
    assert.equal(findingsCeiling(all("trace")), 8, "tiny flaws everywhere can still be an 8");
    assert.equal(findingsCeiling(all("minor")), 5, "visible wear everywhere keeps its limit");
    assert.equal(findingsCeiling([finding("corners", "minor"), finding("edges", "trace"), finding("surface", "trace")]), 8, "one visible flaw keeps the same limit beside tiny ones");
    assert.equal(findingsCeiling([finding("surface", "trace", "A hairline holo scratch shows at one angle.")]), 9);
    assert.equal(findingsCeiling([finding("front", "trace", "A tiny crease crosses the corner.")]), 3, "a crease is never tiny");
    const read = (findings: ConditionAssessment["findings"]) => validateConditionAssessment({ ...assessment(), condition: "near-mint", grade: 9, cgcGrade: 9.5,
        findings: [...findings, finding("front", "none-visible"), finding("back", "none-visible")] }, 4);
    assert.deepEqual([read(all("trace")).condition, read(all("trace")).grade, read(all("trace")).cgcGrade], ["near-mint", 8, 8.5]);
});

test("the listing search's own wear scale is unchanged, so saved photo checks still answer", () => {
    assert.deepEqual(CONDITION_SCHEMA.properties.findings.items.properties.severity.enum, ["none-visible", "minor", "moderate", "major", "unassessable"]);
});

test("saying neither face shows a crease is not a crease, and lines across the foil are not folds", () => {
    const finding = (area: string, detail: string, severity = "none-visible", photo = 1) => ({ area, detail, severity, photoIndices: [photo] });
    const read = (front: string, severity = "none-visible", summary = "Clean card.") => validateConditionAssessment({ grade: 8, cgcGrade: 8, condition: "near-mint", confidence: "medium", summary,
        coverage: { front: true, back: true, surface: true }, findings: [finding("front", front, severity), finding("back", "The back is clean.", "none-visible", 2),
            finding("corners", "Sharp corners."), finding("edges", "Clean edges."), finding("surface", "Clean surface.")] }, 2);
    for (const text of ["Neither face shows a crease.", "Neither face shows a clear crease, dent or tear.", "Neither the front nor the back shows a bend.", "None of the photos show a crease.", "The border is even, without a visible split or fold.",
        "A curved line crosses the attack text in one view, but it does not establish a scratch or crease.", "A faint line is not confirmed as a scratch or crease."]) {
        assert.equal(read(text).grade, 8, text);
        assert.equal(read("The front is clean.", "none-visible", text).grade, 8, text);
    }
    for (const text of ["A line crosses the text and may be a crease.", "One photo does not show the corner, and a possible crease crosses the border."])
        assert.equal(read(text, "minor").grade, null, text);
    assert.equal(read("Neither corner is clean and a crease crosses the border.", "major").grade, 3);
    assert.equal(read("Neither face shows glare, and a crease crosses the lower border.", "major").grade, 3);
    assert.equal(typeof read("Fine lines cross the foil pattern at the left of the artwork.", "minor").grade, "number");
    assert.equal(read("Several lines cross the artwork and border.", "minor").grade, null, "lines that may be folds still need another look");
});

test("[critical:photoCrease] every wording of no crease is read as none, and a real crease beside it still counts", () => {
    const finding = (area: string, detail: string, severity = "none-visible", photo = 1) => ({ area, detail, severity, photoIndices: [photo] });
    const read = (surface: string, severity = "trace", summary = "Light edge wear.") => validateConditionAssessment({ grade: 7, cgcGrade: 7.5, condition: "near-mint", confidence: "medium", summary,
        coverage: { front: true, back: true, surface: true }, findings: [finding("front", "The front is clean."), finding("back", "The back is clean.", "none-visible", 2),
            finding("corners", "Sharp corners."), finding("edges", "A small nick on the right edge.", "minor"), finding("surface", surface, severity)] }, 2);
    for (const text of [
        // Abra 43/102, December 26: this 7 became Damaged.
        "A short hairline near the top front edge appears in similar views, but neither shows a definite crease.",
        // The other wordings in 32,826 saved sentences.
        "A diagonal line reaches the upper-left front border, but neither view establishes a crease.",
        "Short pale lines extend inward from the top and bottom borders, but neither is clear enough to confirm a crease.",
        "Thin lines across the front text and near the back's right border are visible from one angle each, but neither establishes a crease.",
        "Faint holo lines and a short line on the back's left border are each seen from one angle; neither establishes a crease.",
        "A tiny spot near the upper-left and a faint line on the ball show at one angle, but neither establishes a dent or crease.",
        "Two fine lines on the right foil border are visible from one angle, but neither clearly shows a break or fold.",
        "Two short pale lines extend inward from the left border, but neither is confirmed as a crease.",
        "The corners look well preserved, and neither photo establishes a crease or definite holo scratching.",
        "Several faint lines appear on the back in one view, but neither face shows a confirmed scratch or crease.",
        "A faint line in the foil is visible from one angle only, with no confirmed scratch or crease.",
        "Neither face shows a convincing scratch, scuff, dent or crease in the supplied lighting.",
        "A horizontal line continues past the card, consistent with an image artifact rather than a card crease.",
        // The same in words not seen yet, and for other bends in the card.
        "A thin line shows in one photo, but it doesn't establish a crease.", "A pale mark that isn’t a dent.", "Neither a crease nor a dent is visible.",
        "None of the views confirms a bend.", "A faint line, but nothing suggests a fold.", "The mark looks like a reflection instead of an indentation.",
        "Neither of the close-ups reveals a wrinkle.", "Neither view shows a dent."]) {
        assert.equal(read(text).grade, 7, text);
        assert.equal(read("The surface is clean.", "none-visible", text).grade, 7, `summary: ${text}`);
    }
    for (const text of [
        "The diagonal crease visibly breaks the finish on the lower back, while neither front view confirms holo scratches.",
        "Apart from the front border crease, neither face shows clear scratching or scuffing.",
        "Apart from where the crease meets the front right edge, neither face shows obvious edge chipping.",
        "A short crease runs inward from the right edge and stops at the card edge rather than continuing into the background.",
        "The crease is visible on both faces and stops at the card edge rather than continuing into the background.",
        "A dent rather than a crease sits below the picture.", "The crease on the back isn't visible from the front.",
        "Neither corner is clean, and the lower left one is creased.", "Neither side has wear beyond the crease.", "Neither photo is sharp, a crease crosses the corner.",
        "The crease visibly breaks the back printing; no separate holo scratches are confirmed.", "The front upper-left corner is creased; the other corners show no obvious major damage.",
        "Neither view shows a scratch, but a crease crosses the lower border."])
        assert.deepEqual([read(text, "major").grade, read(text, "minor").condition], [3, "damaged"], text);
    for (const text of ["Neither view rules out a crease.", "Neither photo shows a scratch, but a possible crease crosses the border."])
        assert.equal(read(text).grade, null, text);
});

test("a denied scratch, chip or whitening is not wear, and damage in the same sentence is", () => {
    const read = (area: string, detail: string) => findingsCeiling([{ area, detail, severity: "minor", photoIndices: [1] }] as never);
    assert.equal(read("surface", "Faint lines on the holo, but neither view shows a holo scratch."), 8);
    assert.equal(read("back", "Neither photo shows paper loss or heavy whitening."), 10);
    assert.equal(read("surface", "Scratches cross the holo, while neither view shows paper loss."), 6);
    assert.equal(read("back", "Large paper loss across the logo, but neither photo shows a definite crease."), 4);
});

test("[critical:photoCrease] a crease that stops at the card's edge is still a crease", () => {
    const crease = (detail: string) => observedCrease({ area: "back", detail, severity: "major", photoIndices: [2] });
    for (const detail of ["A short crease runs inward from the right yellow edge and stops without continuing into the background.",
        "A shallow diagonal crease breaks the back printing from the left edge inward and does not extend into the background.",
        "A long diagonal crease breaks the blue printing at the left border without visibly continuing into the background.",
        "A curved crease crosses the upper-left corner and reaches both borders, with no visible continuation into the background."])
        assert.equal(crease(detail), true, detail);
    for (const detail of ["No crease continuing into the background is visible.", "A pale line does not continue into the background, but it is not confirmed as a crease.",
        "A possible crease near the edge does not continue into the background.", "A hairline ends at the border without continuing into the background."])
        assert.equal(crease(detail), false, detail);
});
