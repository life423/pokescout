import assert from "node:assert/strict";
import test from "node:test";
import { betterShares, copyChances } from "../../server/search/copy-chances.ts";

type Finding = Parameters<typeof copyChances>[0]["findings"][number];
const mark = (area: Finding["area"], detail: string, severity: Finding["severity"]): Finding => ({ area, detail, severity, photoIndices: [1] });
const near = (actual: number[], expected: number[]) => actual.forEach((chance, index) => assert.ok(Math.abs(chance - expected[index]!) < 0.005, `${actual.map(value => value.toFixed(3))}`));

test("a better grade, a CGC number that leans up and less wear each make near mint likelier", () => {
    const nearMint = (grade: number, findings: Finding[] = [], cgcGrade = grade) => {
        const each = copyChances({ grade, cgcGrade, findings });
        assert.ok(Math.abs(each.reduce((sum, chance) => sum + chance, 0) - 1) < 1e-9 && each.every(chance => chance >= 0));
        return each[0]!;
    };
    for (let grade = 5; grade <= 9; grade++) assert.ok(nearMint(grade) > nearMint(grade - 1), `${grade}`);
    // Two blind readers found 5 of 52 loose grade 4s near mint. The version before this one said 18%.
    assert.ok(nearMint(4, [mark("edges", "Whitening on the back edges.", "moderate"), mark("corners", "Worn back corners.", "minor")]) < 0.1);
    assert.ok(nearMint(8, [], 8.5) > nearMint(8));
    const wear = ["trace", "minor", "moderate", "major"] as const;
    for (const area of ["edges", "corners"] as const) for (const side of ["front", "back"]) {
        const chances = wear.map(severity => nearMint(8, [mark(area, `Wear on the ${side}.`, severity)]));
        assert.deepEqual([...chances].sort((a, b) => b - a), chances, `${side} ${area}`);
        assert.ok(chances[0]! < nearMint(8));
    }
});

test("only the worst mark in a place counts, and one that names no side counts on both", () => {
    const back = mark("edges", "Whitening on the back edges.", "moderate"), light = mark("edges", "A tiny fleck on a back edge.", "trace");
    assert.deepEqual(copyChances({ grade: 7, findings: [back, light] }), copyChances({ grade: 7, findings: [back] }));
    assert.deepEqual(copyChances({ grade: 7, findings: [mark("edges", "Whitening.", "minor")] }),
        copyChances({ grade: 7, findings: [mark("edges", "Front.", "minor"), mark("edges", "Back.", "minor")] }));
    assert.deepEqual(copyChances({ grade: 7, findings: [mark("surface", "Scratches.", "major")] }), copyChances({ grade: 7, findings: [] }), "scratches count through the grade");
});

test("a low grade with no wear written down on its back is not taken for a clean one", () => {
    assert.deepEqual(copyChances({ grade: 4, findings: [] }), copyChances({ grade: 4, findings: [mark("back", "Scuffs.", "moderate")] }));
    assert.notDeepEqual(copyChances({ grade: 5, findings: [] }), copyChances({ grade: 5, findings: [mark("back", "Scuffs.", "moderate")] }));
});

test("the learned numbers stay as they were tested", () => {
    near(copyChances({ grade: 8, cgcGrade: 8.5, findings: [mark("corners", "A tiny touch at a back corner.", "trace")] }), [0.888, 0.028, 0.059, 0.014, 0.010]);
    near(copyChances({ grade: 4, cgcGrade: 4, findings: [mark("edges", "Whitening along the back edges.", "moderate"), mark("corners", "Worn front corners.", "minor")] }), [0.109, 0.510, 0.282, 0.070, 0.030]);
});

test("the refits are sure about a clean card and not about which side of a line a 6 is on", () => {
    assert.ok(betterShares({ grade: 9, cgcGrade: 9.5, findings: [] })[0]! > 0.95);
    const six = betterShares({ grade: 6, cgcGrade: 6.5, findings: [mark("edges", "Whitening along the back edges.", "moderate"), mark("corners", "Worn front corners.", "minor")] })[0]!;
    assert.ok(six > 0.05 && six < 0.95, `${six}`);
});
