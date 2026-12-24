import assert from "node:assert/strict";
import test from "node:test";
import { sellerCeiling, sellerConditionClass, withinSellerCeiling, withoutConditionSpecifics, withoutConditionWording } from "../shared/condition-wording.ts";

test("condition words leave the title, card identity stays", () => {
    assert.equal(withoutConditionWording("Charizard ex 199/165 151 NM/M Pack Fresh"), "Charizard ex 199/165 151");
    assert.equal(withoutConditionWording("Alakazam 1/102 Base Set Holo 80 HP LP"), "Alakazam 1/102 Base Set Holo 80 HP");
    assert.equal(withoutConditionWording("Lugia 9/111 Neo Genesis PSA 10 GEM MINT"), "Lugia 9/111 Neo Genesis PSA 10");
    assert.equal(withoutConditionWording("Umbreon VMAX 215/203 Near Mint+ Great Condition"), "Umbreon VMAX 215/203");
    assert.equal(withoutConditionWording("Blastoise 2/102 Heavily Played (HP), Damaged"), "Blastoise 2/102 (),");
});

test("condition item specifics are dropped, others stay", () => {
    assert.deepEqual(withoutConditionSpecifics({ "Card Condition": "Near mint or better", Set: "Base Set", "Condition Description": "Clean" }), { Set: "Base Set" });
});

test("seller labels map to display classes only", () => {
    assert.equal(sellerConditionClass("Near mint or better"), "near-mint");
    assert.equal(sellerConditionClass("Mint"), "mint");
    assert.equal(sellerConditionClass("Lightly played (Excellent)"), "lightly-played");
    assert.equal(sellerConditionClass("Heavily played (Poor)"), "heavily-played");
    assert.equal(sellerConditionClass(null), null);
});

test("only a plain Heavily played or Damaged sets a ceiling", () => {
    for (const [title, label, ceiling] of [["Pichu 12/111 HP", null, "heavily-played"], ["Pichu 12/111", "Heavily played (Poor)", "heavily-played"], ["Pichu 12/111 LP", "Heavily played (Poor)", "heavily-played"],
        ["Pichu 12/111 Damaged", "Ungraded", "damaged"], ["Pichu 12/111 DMG", null, "damaged"], ["Pichu 12/111 HP/DMG", null, "heavily-played"],
        ["Pichu 12/111 MP/HP", null, null], ["Pichu LP/DMG", null, null], ["Pichu 30 HP", null, null], ["Pichu 12/111 not damaged", null, null], ["Pichu, damaged case", null, null],
        ["Pichu 12/111 MP", "Moderately played (Very good)", null], ["Pichu 12/111 Holo", "Near mint or better", null], ["Pichu 12/111 HP, not NM", null, "heavily-played"]] as const)
        assert.equal(sellerCeiling(title, label), ceiling, `${title} | ${label}`);
});

test("the seller's ceiling lowers a grade, never raises one, and applies once", () => {
    const grade = (condition: "near-mint" | "heavily-played" | "damaged" | null, psa: number | null) => ({ condition, grade: psa, cgcGrade: psa && psa + 0.5, summary: "Clean corners." });
    const lowered = withinSellerCeiling(grade("near-mint", 7), "Pichu HP");
    assert.deepEqual(lowered, { condition: "heavily-played", grade: 4, cgcGrade: 4.5, summary: "Clean corners. The seller calls it heavily played, so it isn’t shown as better than that." });
    assert.equal(withinSellerCeiling(lowered, "Pichu HP"), lowered);
    assert.deepEqual([withinSellerCeiling(grade("near-mint", 7), "Pichu Damaged")].map(row => [row.condition, row.grade, row.cgcGrade]), [["damaged", 3, 3]]);
    for (const [assessment, title] of [[grade("damaged", 2), "Pichu HP"], [grade("heavily-played", 3), "Pichu NM"], [grade("near-mint", 7), "Pichu LP"], [grade(null, null), "Pichu HP"]] as const)
        assert.equal(withinSellerCeiling(assessment, title), assessment, title);
});
