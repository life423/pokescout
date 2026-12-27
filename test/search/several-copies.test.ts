import assert from "node:assert/strict";
import test from "node:test";
import { withinSeveralCopies } from "../../shared/condition-wording.ts";

const seen = { condition: "mint" as const, grade: 9, cgcGrade: 9.5, summary: "Clean." };
const held = (copies: number | undefined, title: string, label?: string) => withinSeveralCopies(seen, copies, title, label).condition;

test("a photo of one copy doesn't prove the condition of several for sale", () => {
    assert.equal(held(4, "Alakazam 1/110 Holo"), "near-mint");
    for (const [title, label] of [["Alakazam LP", undefined], ["Alakazam", "Lightly played (Excellent)"], ["Alakazam NM/LP", undefined]] as const)
        assert.equal(held(2, title, label), "lightly-played", title);
    assert.equal(held(3, "Alakazam NM, not LP"), "near-mint");
    for (const copies of [undefined, 0, 1]) assert.equal(held(copies, "Alakazam LP"), "mint");
});
