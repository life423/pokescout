import assert from "node:assert/strict";
import test from "node:test";
import { applySellerConditionCeiling, sellerConditionClass, sellerDeclaredCeiling, withoutConditionSpecifics, withoutConditionWording } from "../shared/condition-wording.ts";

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

test("seller HP and Damaged declarations cap a Find grade and never raise one", () => {
    const lp = { condition: "lightly-played" as const, grade: 6, cgcGrade: 6.5 };
    const hp = { condition: "heavily-played" as const, grade: 3, cgcGrade: 3.5 };
    const mp = { condition: "moderately-played" as const, grade: 5, cgcGrade: 5 };
    assert.equal(sellerDeclaredCeiling("Pichu 12/111 Neo Genesis Holo", "Heavily played (Poor)"), "heavily-played");
    assert.equal(sellerDeclaredCeiling("Pichu 12/111 Damaged", "Ungraded"), "damaged");
    assert.equal(sellerDeclaredCeiling("Pichu 30 HP", "Lightly played (Excellent)"), null);
    assert.deepEqual(applySellerConditionCeiling(lp, "Pichu 12/111", "Heavily played (Poor)"),
        { condition: "heavily-played", grade: 4, cgcGrade: 4.5 });
    assert.deepEqual(applySellerConditionCeiling(lp, "Pichu 12/111", "Damaged"),
        { condition: "damaged", grade: 3, cgcGrade: 3 });
    assert.deepEqual(applySellerConditionCeiling(hp, "Pichu 12/111", "Heavily played (Poor)"), hp);
    assert.deepEqual(applySellerConditionCeiling(mp, "Pichu 12/111", "Near mint or better"), mp);
    assert.deepEqual(applySellerConditionCeiling(mp, "Pichu 12/111", "Lightly played (Excellent)"), mp);
    assert.deepEqual(applySellerConditionCeiling(lp, "Pichu 12/111", "Near mint or better"), lp);
});
