import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createAiSpendingGuard, reserveRawRequestUsd } from "../../server/ai/spending.ts";
import { dailyAiLimit } from "../../server/accounts/provider-budget.ts";
import type { Allocate } from "../../server/db/ai-budget.ts";

const body = { model: "gpt-6-luna", max_output_tokens: 2000, service_tier: "default" };
const request = (guard: ReturnType<typeof createAiSpendingGuard>) => guard.reserve(body, { searchId: randomUUID(), rawSearch: true }, "review");
const directory = () => path.join(isolatedDataDir, randomUUID());
const enable = (g: ReturnType<typeof createAiSpendingGuard>) => g.configure({ paused: false, perSearchCapUsd: null });
const limit = dailyAiLimit() * 1e9;
const cost = Math.round(reserveRawRequestUsd(body) * 1e9);

test("two independent ledgers race for one last global hold, with no restart or double-settlement credit", async () => {
    let allocated = limit - cost;
    const allocate: Allocate = async (_day, need) => {
        const granted = allocated + need <= limit ? need : 0;
        allocated += granted;
        return { allocated, granted };
    };
    const dirs = [directory(), directory()];
    const open = (i: number) => createAiSpendingGuard({ directory: dirs[i], allocate, holdWaitMs: 0 });
    const guards = [open(0), open(1)];
    await Promise.all(guards.map(enable));
    const results = await Promise.allSettled(guards.map(request));
    const winner = results.findIndex(r => r.status === "fulfilled");
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    assert.equal(results.filter(r => r.status === "rejected" && r.reason.code === "AI_BUDGET").length, 1);
    assert.equal((await open(winner).sharedDailyBudget()).committedUsd, limit / 1e9);
    await assert.rejects(request(open(winner)), { code: "AI_BUDGET" });
    const receipt = results[winner]!;
    assert.ok(receipt.status === "fulfilled");
    const g = guards[winner]!;
    const free = { service_tier: "default", usage: { input_tokens: 0, output_tokens: 0 } };
    await g.settle(receipt.value, free);
    await g.settle(receipt.value, free);
    await request(g);
    await assert.rejects(request(g), { code: "AI_BUDGET" });
    assert.equal(allocated, limit);
});

test("unavailable or invalid shared accounting never grants a paid hold", async () => {
    for (const allocate of [async () => { throw Error("offline"); }, async () => ({ granted: 1, allocated: 0 })]) {
        const guard = createAiSpendingGuard({ directory: directory(), allocate });
        await enable(guard);
        await assert.rejects(request(guard), { code: "AI_ACCOUNTING" });
        assert.equal((await guard.summary()).attempts, 0);
    }
});

test("small holds reuse only this process's allocation until Central midnight", async () => {
    let at = Date.parse("2026-12-02T05:59Z");
    const days: string[] = [];
    const allocate: Allocate = async (day, need) => {
        if (!need) return { allocated: 0, granted: 0 };
        days.push(day); return { allocated: 250000000, granted: 250000000 };
    };
    const guard = createAiSpendingGuard({ directory: directory(), now: () => at, allocate });
    await enable(guard);
    const holds = await Promise.all(Array.from({ length: 12 }, () => request(guard)));
    at += 60000;
    await guard.settle(holds[0]!, null);
    await request(guard);
    assert.deepEqual(days, ["2026-12-01", "2026-12-02"]);
});

test("all features draw from the same pool even with legacy limits off and an exempt email configured", async t => {
    const before = { ...process.env };
    t.after(() => {
        for (const k of ["POKESCOUT_AI_LIMITS", "POKESCOUT_SPENDING_EXEMPT_EMAILS", "POKESCOUT_DAILY_AI_USD"])
            if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k];
    });
    process.env.POKESCOUT_AI_LIMITS = "off";
    process.env.POKESCOUT_SPENDING_EXEMPT_EMAILS = "owner";
    process.env.POKESCOUT_DAILY_AI_USD = "200";
    let attempts = 0;
    const allocate: Allocate = async (_day, need, cap) => {
        assert.equal(cap, limit);
        if (!need) return { allocated: limit, granted: 0 };
        assert.ok(need > 0);
        attempts++;
        return { allocated: limit, granted: 0 };
    };
    const guard = createAiSpendingGuard({ directory: directory(), allocate, holdWaitMs: 0 });
    await enable(guard);
    for (const stage of ["prepare", "review", "verify", "compare", "chat", "grade", "value", "titles", undefined] as const)
        await assert.rejects(guard.reserve(body, { searchId: randomUUID() }, stage), { code: "AI_BUDGET" });
    assert.equal(attempts, 9);
    assert.equal((await guard.summary()).attempts, 0);
});

test("an unknown receipt and a restart cannot release a global reservation", async () => {
    let allocated = limit - cost;
    const allocate: Allocate = async (_day, need) => {
        const granted = allocated + need <= limit ? need : 0;
        allocated += granted;
        return { allocated, granted };
    };
    const dir = directory();
    const open = () => createAiSpendingGuard({ directory: dir, allocate, holdWaitMs: 0 });
    const first = open();
    await enable(first);
    await first.settle(await request(first), null);
    await assert.rejects(request(first), { code: "AI_BUDGET" });
    await assert.rejects(request(open()), { code: "AI_BUDGET" });
});
