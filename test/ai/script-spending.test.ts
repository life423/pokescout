import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createAiSpendingGuard } from "../../server/ai/spending.ts";
import { bothBudgets, createScriptRun } from "../../server/ai/script-spending.ts";
import { allocateDaily, releaseDaily, type Allocate, type Release } from "../../server/db/ai-budget.ts";
import { ownBudget } from "../../scripts/grade-eval/own-budget.ts";

// The shared daily total as the database keeps it (dbo.ai_daily_budget): one row per Central day,
// grants of at least 25 cents unless less is left, never past the cap the caller passes.
const UNITS = 1e9, SHARE = 0.25 * UNITS;
function sharedRow() {
    const days = new Map<string, number>();
    let failing = 0;
    const allocate: Allocate = async (day, need, cap) => {
        if (failing > 0) { failing--; throw Error("Shared spending database unavailable"); }
        const used = days.get(day) ?? 0;
        if (need <= 0) return { allocated: used, granted: 0 };
        const remaining = cap - used;
        const granted = need <= remaining ? (need >= SHARE ? need : Math.min(SHARE, remaining)) : 0;
        days.set(day, used + granted);
        return { allocated: used + granted, granted };
    };
    const release: Release = async (day, amount) => {
        const used = days.get(day) ?? 0;
        if (amount > 0 && used >= amount) days.set(day, used - amount);
    };
    return { allocate, release, days, fail(times: number) { failing = times; }, usd: (day: string) => (days.get(day) ?? 0) / UNITS };
}

// Central noon on Dec 26, 2026, and the edges of that Central day.
const centralNoon = Date.parse("2026-12-26T18:00:00Z");
const clock = (start = centralNoon) => { let at = start; return { now: () => at, set(iso: string) { at = Date.parse(iso); } }; };

const folder = () => path.join(isolatedDataDir, randomUUID());
async function guardFor(shared: { allocate: Allocate; release: Release }, now = () => centralNoon, directory = folder()) {
    const guard = createAiSpendingGuard({ directory, now, allocate: shared.allocate, release: shared.release, holdWaitMs: 0 });
    await guard.configure({ paused: false, perSearchCapUsd: null });
    return guard;
}

// A small sol call with no photos: held at about 1.1 cents, reported at about 0.4 cents.
const body = { model: "gpt-6.2-sol", service_tier: "default", max_output_tokens: 1000, input: "Grade this card." };
const receipt = { service_tier: "default", usage: { input_tokens: 1500, output_tokens: 100, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } } };
const reported = (1500 * 2 + 100 * 10) / 1e6;

function withDailyLimit<T>(usd: string, run: () => Promise<T>) {
    const before = process.env.POKESCOUT_DAILY_AI_USD;
    process.env.POKESCOUT_DAILY_AI_USD = usd;
    return run().finally(() => {
        if (before === undefined) delete process.env.POKESCOUT_DAILY_AI_USD; else process.env.POKESCOUT_DAILY_AI_USD = before;
    });
}

test("a script's calls count toward the same daily total as the app's, and stop when the app has used it", () => withDailyLimit("0.5", async () => {
    const shared = sharedRow();
    const app = await guardFor(shared), script = createScriptRun({ guard: await guardFor(shared) });
    // The app's searches take the first quarter of a 50-cent day, the script's first call the second.
    const held = await app.reserve(body, { searchId: randomUUID() });
    let sent = 0;
    const result = await script.call(body, async wire => { sent++; assert.equal(wire, body); return receipt; });
    assert.equal(result, receipt);
    assert.equal(shared.usd("2026-12-26"), 0.5);
    // Nothing left for a third grant: the script is refused before anything is sent.
    await app.settle(held, receipt);
    await assert.rejects(script.call(body, async () => { sent++; return receipt; }, { countedInputTokens: 250_000 }), { code: "AI_BUDGET" });
    assert.equal(sent, 1);
}));

test("parallel script calls never get more than the shared total allows", () => withDailyLimit("0.5", async () => {
    const shared = sharedRow();
    // The app already holds most of the day.
    const appRun = createScriptRun({ guard: await guardFor(shared) });
    await appRun.call(body, async () => receipt);
    const runs = await Promise.all([1, 2, 3].map(async () => createScriptRun({ guard: await guardFor(shared) })));
    let sent = 0;
    const outcomes = await Promise.allSettled(Array.from({ length: 30 }, (_, i) =>
        runs[i % runs.length]!.call(body, async () => { sent++; return receipt; }, { countedInputTokens: 20_000 })));
    const refused = outcomes.filter(outcome => outcome.status === "rejected");
    assert.ok(refused.length > 0, "some calls must be refused");
    // Refused for want of money, or because another grant in the same process was still on its way: never sent either way.
    for (const outcome of refused) assert.match((outcome as PromiseRejectedResult).reason.code, /^AI_(BUDGET|ACCOUNTING)$/);
    assert.equal(sent, outcomes.length - refused.length);
    assert.ok(sent >= 1);
    assert.ok(shared.usd("2026-12-26") <= 0.5, String(shared.usd("2026-12-26")));
}));

test("the daily total starts over at Central midnight, not at OpenAI's UTC midnight (6 PM Central)", () => withDailyLimit("0.25", async () => {
    const shared = sharedRow(), time = clock();
    // The app used the whole 25-cent day before noon Central.
    shared.days.set("2026-12-26", 0.25 * UNITS);
    // Each try is a new script process, so it has no money left over from an earlier grant.
    const spend = async () => createScriptRun({ guard: await guardFor(shared, time.now) }).call(body, async () => receipt);
    await assert.rejects(spend(), { code: "AI_BUDGET" });
    // 6:30 PM Central is already Dec 27 in UTC, where OpenAI's billing day starts. The app's day does not.
    time.set("2026-12-27T00:30:00Z");
    await assert.rejects(spend(), { code: "AI_BUDGET" });
    time.set("2026-12-27T05:59:00Z"); // 11:59 PM Central
    await assert.rejects(spend(), { code: "AI_BUDGET" });
    time.set("2026-12-27T06:01:00Z"); // 12:01 AM Central, Dec 27
    await spend();
    assert.equal(shared.usd("2026-12-26"), 0.25);
    assert.equal(shared.usd("2026-12-27"), 0.25);
}));

test("an unavailable shared total refuses without sending, and the next call works once it is back", async () => {
    const shared = sharedRow();
    const run = createScriptRun({ guard: await guardFor(shared) });
    let sent = 0;
    shared.fail(10);
    await assert.rejects(run.call(body, async () => { sent++; return receipt; }), { code: "AI_ACCOUNTING" });
    assert.equal(sent, 0);
    shared.fail(0);
    await run.call(body, async () => { sent++; return receipt; });
    assert.equal(sent, 1);
});

test("a call that fails after it was sent keeps its whole hold as the cost", async () => {
    const shared = sharedRow(), directory = folder();
    const guard = await guardFor(shared, () => centralNoon, directory);
    const run = createScriptRun({ guard });
    await assert.rejects(run.call(body, async () => { throw Error("timed out") }), /timed out/);
    const after = await guard.summary(run.runId);
    assert.equal(after.heldUsd, 0);
    assert.ok(after.settledUsd > reported, "an unknown outcome is booked at its hold, not at a guess");
    // A good receipt books OpenAI's reported cost.
    await run.call(body, async () => receipt);
    assert.ok(Math.abs((await guard.summary(run.runId)).settledUsd - after.settledUsd - reported) < 1e-9);
});

test("with no shared spending database set up, scripts and the app send no paid calls", async () => {
    // The real database allocator, as a checkout without POKESCOUT_SQL_SERVER would use it.
    const guard = await guardFor({ allocate: allocateDaily, release: releaseDaily });
    const run = createScriptRun({ guard });
    let sent = 0;
    await assert.rejects(run.call(body, async () => { sent++; return receipt; }), (error: any) => {
        assert.equal(error.code, "AI_ACCOUNTING");
        assert.match(String(error.cause?.message), /Shared spending database unavailable/);
        return true;
    });
    await assert.rejects(guard.reserve(body, { searchId: randomUUID(), rawSearch: true }, "review"), { code: "AI_ACCOUNTING" });
    assert.equal(sent, 0);
});

test("a scoring run with its own budget also draws from the shared daily total, and needs room in both", () => withDailyLimit("0.5", async () => {
    const shared = sharedRow(), budgetFile = path.join(folder(), "total.json");
    fs.mkdirSync(path.dirname(budgetFile), { recursive: true });
    const own = ownBudget(budgetFile);
    const run = createScriptRun({ guard: await guardFor(bothBudgets(own, shared)) });
    await run.call(body, async () => receipt);
    assert.equal(shared.usd("2026-12-26"), 0.25);
    assert.equal((await own.allocate("", 0)).allocated, 0.25 * UNITS);
    // The shared day is full: the scoring run's own grant is handed back and nothing is sent.
    await shared.allocate("2026-12-26", 0.25 * UNITS, 0.5 * UNITS);
    let sent = 0;
    await assert.rejects(run.call(body, async () => { sent++; return receipt; }, { countedInputTokens: 250_000 }), { code: "AI_BUDGET" });
    assert.equal(sent, 0);
    assert.equal((await own.allocate("", 0)).allocated, 0.25 * UNITS);
    // An unavailable shared total refuses too, and gives the scoring run's grant back.
    shared.fail(10);
    const fresh = createScriptRun({ guard: await guardFor(bothBudgets(own, shared)) });
    await assert.rejects(fresh.call(body, async () => { sent++; return receipt; }), { code: "AI_ACCOUNTING" });
    assert.equal(sent, 0);
    assert.equal((await own.allocate("", 0)).allocated, 0.25 * UNITS);
}));

test("every script that calls OpenAI directly goes through the spending guard", () => {
    const root = path.resolve(import.meta.dirname, "..", "..");
    const scripts: string[] = [];
    const walk = (directory: string) => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) walk(file);
            else if (/\.(m?[jt]s)$/.test(entry.name)) scripts.push(file);
        }
    };
    walk(path.join(root, "scripts"));
    const unguarded = scripts.filter(file => {
        const text = fs.readFileSync(file, "utf8");
        return /api\.openai\.com\/v1\/(responses|batches|chat|files)/.test(text) &&
            !/\b(createScriptRun|aiSpending|reserveBatchItem|createAiSpendingGuard)\b/.test(text);
    });
    assert.deepEqual(unguarded.map(file => path.relative(root, file)), []);
});
