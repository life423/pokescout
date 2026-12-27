import assert from "node:assert/strict";
import test from "node:test";
import { copyChances } from "../../server/search/copy-chances.ts";

type Finding = Parameters<typeof copyChances>[0]["findings"][number];
const mark = (area: Finding["area"], detail: string, severity: Finding["severity"]): Finding => ({ area, detail, severity, photoIndices: [1] });
const near = (actual: number[], expected: number[]) => actual.forEach((chance, index) => assert.ok(Math.abs(chance - expected[index]!) < 0.005, `${actual.map(value => value.toFixed(3))}`));

const WORDS = ["damaged", "moderately-played", "lightly-played", "near-mint", "mint"] as const;

test("a better word from the grader and less wear each make near mint likelier", () => {
    const nearMint = (condition: typeof WORDS[number], findings: Finding[] = []) => {
        const each = copyChances({ condition, findings });
        assert.ok(Math.abs(each.reduce((sum, chance) => sum + chance, 0) - 1) < 1e-9 && each.every(chance => chance >= 0));
        return each[0]!;
    };
    WORDS.slice(1).forEach((word, index) => assert.ok(nearMint(word) > nearMint(WORDS[index]!), word));
    const wear = ["trace", "minor", "moderate", "major"] as const;
    for (const area of ["edges", "corners"] as const) for (const side of ["front", "back"]) {
        const chances = wear.map(severity => nearMint("near-mint", [mark(area, `Wear on the ${side}.`, severity)]));
        assert.deepEqual([...chances].sort((a, b) => b - a), chances, `${side} ${area}`);
        assert.ok(chances[0]! < nearMint("near-mint"));
    }
});

test("only the worst mark in a place counts, and one that names no side counts on both", () => {
    const chances = (...findings: Finding[]) => copyChances({ condition: "lightly-played", findings });
    const back = mark("edges", "Whitening on the back edges.", "moderate"), light = mark("edges", "A tiny fleck on a back edge.", "trace");
    assert.deepEqual(chances(back, light), chances(back));
    assert.deepEqual(chances(mark("edges", "Whitening.", "minor")), chances(mark("edges", "Front.", "minor"), mark("edges", "Back.", "minor")));
    assert.deepEqual(chances(mark("surface", "Scratches.", "major")), chances(), "scratches count through the grader's word");
});

test("too few copies were called heavily played to say what else one could be", () => {
    assert.deepEqual(copyChances({ condition: "heavily-played", findings: [mark("edges", "Back edges.", "major")] }), [0, 0, 0, 1, 0]);
});

test("the learned numbers stay as they were tested", () => {
    near(copyChances({ condition: "near-mint", findings: [mark("corners", "A tiny touch at a back corner.", "trace")] }), [0.870, 0.078, 0.030, 0.013, 0.009]);
    near(copyChances({ condition: "moderately-played", findings: [mark("edges", "Whitening along the back edges.", "moderate"), mark("corners", "Worn front corners.", "minor")] }), [0.128, 0.556, 0.244, 0.049, 0.023]);
});
