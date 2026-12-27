import assert from "node:assert/strict";
import test from "node:test";
import { limited, limitOf } from "../../server/search/likely-worth.ts";

test("the seller's word takes the chances above it and leaves the ones below as they were", () => {
    const open = [0.6, 0.2, 0.1, 0.06, 0.04], held = limited(open, "lightly-played");
    assert.equal(held[0], 0);
    assert.ok(Math.abs(held[1]! - open[0]! - open[1]!) < 1e-9);
    assert.deepEqual(held.slice(2), open.slice(2));
});

test("the seller's word counts only where it holds the copy below its photos", () => {
    const row = (condition: string) => ({ condition }) as Parameters<typeof limitOf>[0]["conditionAssessment"];
    assert.equal(limitOf({ conditionAssessment: row("lightly-played"), photoAssessment: row("near-mint") }), "lightly-played");
    assert.equal(limitOf({ conditionAssessment: row("near-mint"), photoAssessment: row("near-mint") }), null);
    assert.equal(limitOf({ conditionAssessment: row("near-mint") }), null);
});
