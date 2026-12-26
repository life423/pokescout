import assert from "node:assert/strict";
import test from "node:test";
import { withinSeveralCopies } from "../../shared/condition-wording.ts";

const seen = { condition: "mint" as const, grade: 9, cgcGrade: 9.5, summary: "Clean." };
const held = (copies: number | undefined, title: string, label?: string, grade = 9) => {
    const { condition, grade: psa, cgcGrade } = withinSeveralCopies({ ...seen, grade }, copies, title, label);
    return [condition, psa, cgcGrade];
};

test("a photo of one copy doesn't prove the grade of several for sale", () => {
    assert.deepEqual(held(4, "Alakazam 1/110 Holo"), ["near-mint", 7, 7.5]);
    for (const [title, label] of [["Alakazam LP", undefined], ["Alakazam", "Lightly played (Excellent)"], ["Alakazam NM/LP", undefined]] as const)
        assert.deepEqual(held(2, title, label), ["lightly-played", 6, 6.5], title);
    assert.deepEqual(held(3, "Alakazam NM, not LP"), ["near-mint", 7, 7.5]);
    for (const copies of [undefined, 0, 1]) assert.deepEqual(held(copies, "Alakazam LP"), ["mint", 9, 9.5]);
    assert.deepEqual(held(4, "Alakazam LP", undefined, 5), ["mint", 5, 9.5], "never raised or changed below the limit");
});
