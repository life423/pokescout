import assert from "node:assert/strict";
import test from "node:test";
import { planImport } from "../../scripts/training-plan.ts";

const front = { source: "pair-export", card: "0001", side: "front", hash: "a".repeat(64) };
const back = { ...front, side: "back", hash: "b".repeat(64) };
test("an isolated training import keeps both sides together and skips an identical retry", () => {
    const rows = [back, front];
    assert.deepEqual(planImport(rows, []), rows);
    assert.deepEqual(planImport(rows, rows), []);
    assert.deepEqual(planImport(rows, [front]), [back]);
    assert.deepEqual(planImport([{ ...back, source: "single-export" }], []), [{ ...back, source: "single-export" }]);
});
test("reject incomplete pairs, silent relabels, unrelated sources and conflicting image reuse", () => {
    assert.throws(() => planImport([front], []));
    assert.throws(() => planImport([front, back], [{ ...back, hash: "c".repeat(64) }]));
    assert.throws(() => planImport([{ ...front, source: "seller" }], []));
    assert.throws(() => planImport([front, { ...back, hash: front.hash }], []));
    assert.throws(() => planImport([front, { ...back, card: "../private" }], []));
});
