import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createAiSpendingGuard } from "../../server/ai/spending.ts";
import { ownBudget } from "../../scripts/grade-eval/own-budget.ts";

const folder = () => mkdtempSync(path.join(os.tmpdir(), "own-budget-"));
const USD = 1e9;

test("the test budget stops at $31 in total, whatever the day, and takes back what wasn't used", async () => {
    const file = path.join(folder(), "total.json"), budget = ownBudget(file);
    assert.deepEqual(await budget.allocate("2026-12-23", 0.1 * USD), { allocated: 0.25 * USD, granted: 0.25 * USD });
    await budget.release("2026-12-23", 0.2 * USD);
    assert.equal((await budget.allocate("2026-12-24", 0)).allocated, 0.05 * USD);
    await budget.allocate("2026-12-24", 30.9 * USD);
    assert.deepEqual(await budget.allocate("2026-12-25", 0.1 * USD), { allocated: 30.95 * USD, granted: 0 });
    // Never more than is left, even when the usual share would be bigger.
    assert.deepEqual(await budget.allocate("2026-12-25", 0.05 * USD), { allocated: 31 * USD, granted: 0.05 * USD });
    writeFileSync(file, '{"allocated":"0"}');
    await assert.rejects(budget.allocate("2026-12-25", 1), /damaged/);
});

test("the spending guard charges a grade to the test budget at its real cost", async () => {
    const directory = folder(), file = path.join(directory, "total.json");
    writeFileSync(path.join(directory, "ai-spending.json"), JSON.stringify({ paused: false, perSearchCapUsd: null }));
    const guard = createAiSpendingGuard({ directory, ...ownBudget(file) });
    const context = { searchId: "11111111-1111-4111-8111-111111111111" };
    const held = await guard.reserve({ model: "gpt-6-luna", service_tier: "default", max_output_tokens: 1000, input: "hello" }, context, "grade", undefined, 20);
    await guard.settle(held, { service_tier: "default", usage: { input_tokens: 20, output_tokens: 100, total_tokens: 120 } });
    const { committedUsd } = await guard.summary(context.searchId);
    assert.ok(committedUsd > 0 && committedUsd < 0.001);
    await guard.returnUnused();
    const { allocated } = await ownBudget(file).allocate("", 0);
    assert.ok(allocated > 0 && allocated < 0.001 * USD, String(allocated));
});
