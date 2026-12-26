import assert from "node:assert/strict";
import test from "node:test";
import { chances, likelyWorth, limitOf } from "../../server/search/likely-worth.ts";

test("each condition gets a chance, they add up to one, and a better grade is worth more", () => {
    for (const modern of [false, true]) {
        let last = 0;
        for (let grade = 1; grade <= 10; grade++) {
            const each = chances(grade, null), worth = likelyWorth(grade, null, modern);
            assert.ok(Math.abs(each.reduce((sum, chance) => sum + chance, 0) - 1) < 1e-9);
            assert.ok(each.every(chance => chance >= 0) && worth > last && worth <= 1);
            last = worth;
        }
    }
});

test("the seller's word takes the chances above it and leaves the ones below as they were", () => {
    const open = chances(8, null), held = chances(8, "lightly-played");
    assert.equal(held[0], 0);
    assert.ok(Math.abs(held[1]! - open[0]! - open[1]!) < 1e-9);
    assert.deepEqual(held.slice(2), open.slice(2));
});

test("the seller's word counts only where it holds the copy below its photos", () => {
    const row = (condition: string, grade: number) => ({ condition, grade }) as Parameters<typeof limitOf>[0]["conditionAssessment"];
    assert.equal(limitOf({ conditionAssessment: row("lightly-played", 6), photoAssessment: row("near-mint", 8) }), "lightly-played");
    assert.equal(limitOf({ conditionAssessment: row("near-mint", 8), photoAssessment: row("near-mint", 8) }), null);
    assert.equal(limitOf({ conditionAssessment: row("near-mint", 8) }), null);
});
