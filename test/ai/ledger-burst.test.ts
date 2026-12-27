import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import fs from "node:fs/promises";
import { createAiSpendingGuard, reserveRawRequestUsd, requestTier } from "../../server/ai/spending.ts";

const body = { model: "gpt-6-luna", service_tier: "default", max_output_tokens: 1000 };
const receipt = { service_tier: "default", usage: { input_tokens: 1000, output_tokens: 100 } };
const context = () => ({ searchId: randomUUID(), rawSearch: true });

test("22 concurrent photo workers share durable writes while every hold survives restart exactly once", async t => {
    const directory = path.join(isolatedDataDir, randomUUID());
    const open = () => createAiSpendingGuard({ directory, holdWaitMs: 0 });
    const guard = open(), ctx = context();
    await guard.configure({ paused: false, perSearchCapUsd: 3 });
    const file = path.join(directory, "ai-spending-v2.json");
    let writes = 0;
    const rename = fs.rename;
    t.mock.method(fs, "rename", async (src, dest) => {
        await rename(src, dest);
        if (dest === file) writes++;
    });
    const tickets = await Promise.all(Array.from({ length: 22 }, async () => {
        const ticket = await guard.reserve(body, ctx, "review", undefined, 1000);
        const saved = JSON.parse(await fs.readFile(file, "utf8")).searches[ctx.searchId];
        assert.ok(saved.rawSearch && saved.open[ticket.attemptId] > 0);
        return ticket;
    }));
    assert.equal((await open().summary(ctx.searchId)).unsettledAttempts, 22);
    await Promise.all([...tickets, ...tickets].map(ticket => guard.settle(ticket, receipt)));
    const state = await open().summary(ctx.searchId);
    assert.equal(state.heldUsd, 0);
    assert.equal(state.attempts, 22);
    assert.equal(state.settledUsd, 0.0066);
    assert.ok(writes < 22, `A burst of 22 checks took ${writes} separate durable replacements`);
});

test("a hold is returned as soon as it is saved, while the next one still waits for the lock to clear", async t => {
    const directory = path.join(isolatedDataDir, randomUUID());
    const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 }), ctx = context();
    await guard.configure({ paused: false, perSearchCapUsd: 3 });
    const file = path.join(directory, "ai-spending-v2.json"), unlink = fs.unlink;
    let clear = () => {};
    const cleared = new Promise<void>(resolve => { clear = resolve; });
    t.mock.method(fs, "unlink", async (target: Parameters<typeof unlink>[0]) => {
        if (target === `${file}.lock`) await cleared;
        await unlink(target);
    });
    const first = await guard.reserve(body, ctx, "review", undefined, 1000);
    assert.ok(JSON.parse(await fs.readFile(file, "utf8")).searches[ctx.searchId].open[first.attemptId] > 0);
    let second = false;
    const next = guard.reserve(body, ctx, "review", undefined, 1000).then(() => { second = true; });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(second, false);
    clear();
    await next;
    assert.equal((await guard.summary(ctx.searchId)).unsettledAttempts, 2);
});

test("[critical:sharedholds] two searches compete for the same last daily hold", async t => {
    const directory = path.join(isolatedDataDir, randomUUID());
    const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
    const ctx = context(), other = context();
    const big = { ...body, max_output_tokens: 85_000 };
    const amount = reserveRawRequestUsd(big, 1000, "standard");
    const prior = { ...process.env };
    t.after(() => {
        for (const key of ["POKESCOUT_SPENDING_EXEMPT_EMAILS", "POKESCOUT_DAILY_AI_USD", "POKESCOUT_AI_TIER"])
            if (prior[key] === undefined) delete process.env[key]; else process.env[key] = prior[key];
    });
    process.env.POKESCOUT_SPENDING_EXEMPT_EMAILS = "owner";
    process.env.POKESCOUT_DAILY_AI_USD = String(amount);
    process.env.POKESCOUT_AI_TIER = "standard";
    await guard.configure({ paused: false, perSearchCapUsd: 3 });
    const requests = Array.from({ length: 22 }, (_, i) => guard.reserve(big, i % 2 ? other : ctx, "review", undefined, 1000));
    const results = await Promise.allSettled(requests);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    assert.equal(results.filter(r => r.status === "rejected" && r.reason.code === "AI_BUDGET").length, 21);
    assert.equal((await guard.summary(ctx.searchId)).attempts, 1);
    assert.equal((await guard.summary(other.searchId)).attempts, 0);
    assert.equal((await guard.sharedDailyBudget()).committedUsd, amount);
});

test("a failed ledger replacement releases no authorizations and leaves prior holds intact", async t => {
    const directory = path.join(isolatedDataDir, randomUUID());
    const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
    const ctx = context();
    await guard.configure({ paused: false, perSearchCapUsd: 3 });
    const before = await guard.reserve(body, ctx, "review", undefined, 1000);
    const rename = fs.rename;
    const failure = t.mock.method(fs, "rename", async (src, dest) => {
        if (dest === path.join(directory, "ai-spending-v2.json")) throw new Error("storage unavailable");
        await rename(src, dest);
    });
    const results = await Promise.allSettled([guard.settle(before, receipt),
        ...Array.from({ length: 22 }, () => guard.reserve(body, ctx, "review", undefined, 1000))]);
    assert.ok(results.every(r => r.status === "rejected" && r.reason.message === "storage unavailable"));
    failure.mock.restore();
    const reopened = createAiSpendingGuard({ directory });
    const state = await reopened.summary(ctx.searchId);
    assert.equal(state.attempts, 1);
    assert.equal(state.unsettledAttempts, 1);
    await reopened.settle(before, receipt);
    assert.equal((await reopened.summary(ctx.searchId)).unsettledAttempts, 0);
});

test("a pause between queued requests and an excessive receipt both block subsequent spending", async () => {
    const guard = createAiSpendingGuard({ directory: path.join(isolatedDataDir, randomUUID()), holdWaitMs: 0 });
    const ctx = context();
    const reserve = () => guard.reserve(body, ctx, "review", undefined, 1000);
    const configure = (paused: boolean) => guard.configure({ paused, perSearchCapUsd: 3 });
    await configure(false);
    const [ticket] = await Promise.all([reserve(), configure(true), assert.rejects(reserve(), { code: "AI_PAUSED" })]);
    await configure(false);
    await Promise.all([guard.settle(ticket, { ...receipt, usage: { input_tokens: 1000, output_tokens: 100000 } }),
        assert.rejects(reserve(), { code: "AI_PAUSED" })]);
    assert.equal((await guard.status()).paused, true);
    assert.equal((await guard.summary(ctx.searchId)).attempts, 1);
});

test("a raw photo look uses the standard rate, without changing Flex or unrelated tasks", t => {
    const prior = process.env.POKESCOUT_AI_TIER;
    t.after(() => {
        if (prior === undefined) delete process.env.POKESCOUT_AI_TIER;
        else process.env.POKESCOUT_AI_TIER = prior;
    });
    process.env.POKESCOUT_AI_TIER = "fast";
    assert.equal(requestTier(context(), "best-deal"), "standard");
    assert.equal(requestTier({ ...context(), learning: true }, "best-deal"), "standard");
    assert.equal(requestTier({}, "best-deal"), "fast");
    assert.equal(requestTier({}, "grade"), "standard");
    process.env.POKESCOUT_AI_TIER = "flex";
    assert.equal(requestTier(context(), "best-deal"), "flex");
});

test("learning photo checks leave the last photo looks room inside the same 25 cents", async () => {
    const directory = path.join(isolatedDataDir, randomUUID());
    const open = () => createAiSpendingGuard({ directory, holdWaitMs: 0 });
    const guard = open(), ctx = { ...context(), learning: true };
    await guard.configure({ paused: false, perSearchCapUsd: 3 });
    // Simulate a large photo run by holding about 19 cents. A restart must
    // preserve both the outstanding cost and the learning scope.
    await guard.reserve({ ...body, max_output_tokens: 380_000 }, ctx, "review", undefined, 1000);
    const after = open(), resumed = { searchId: ctx.searchId, rawSearch: true };
    const next = { ...body, max_output_tokens: 100_000 };
    for (const stage of ["review", "verify"] as const) {
        await assert.rejects(after.reserve(next, resumed, stage, undefined, 1000), { code: "AI_BUDGET" });
    }
    // A last look still fits.
    const compare = { ...body, input: "x".repeat(80_000), max_output_tokens: 4000 };
    await after.reserve(compare, resumed, "best-deal");
    const summary = await after.summary(ctx.searchId);
    assert.equal(summary.attempts, 2);
    assert.ok(summary.committedUsd > 0.20 && summary.committedUsd <= 0.25);
    assert.equal(summary.capUsd, 0.25);
});

test("an auction search that spent 9 cents on photo checks still has room for a stronger grade, inside its 25 cents", async () => {
    const guard = createAiSpendingGuard({ directory: path.join(isolatedDataDir, randomUUID()), holdWaitMs: 0 }), auction = { ...context(), rawSearch: true };
    await guard.configure({ paused: false, perSearchCapUsd: null });
    const checks = { ...body, max_output_tokens: 178_000 }, strong = { ...body, max_output_tokens: 226_000 };
    await guard.reserve(checks, auction, "review", undefined, 1000);
    await assert.rejects(guard.reserve(strong, auction, "verify", undefined, 1000), { code: "AI_BUDGET" });
    await guard.reserve(strong, auction, "best-deal", undefined, 1000);
    const { committedUsd, capUsd } = await guard.summary(auction.searchId);
    assert.ok(committedUsd > 0.20 && committedUsd <= 0.235, String(committedUsd));
    assert.equal(capUsd, 0.25);
});

test("an ungraded Find search may use a dollar, keeps twenty cents for the photos of its last copies, and lends that limit to nothing else", async () => {
    const directory = path.join(isolatedDataDir, randomUUID());
    const open = () => createAiSpendingGuard({ directory, holdWaitMs: 0 });
    const guard = open(), find = { ...context(), buyNow: true };
    await guard.configure({ paused: false, perSearchCapUsd: null });
    const chunk = { ...body, max_output_tokens: 180_000 };
    const results = await Promise.allSettled(Array.from({ length: 14 }, () => guard.reserve(chunk, find, "review", undefined, 1000)));
    assert.ok(results.some(r => r.status === "rejected" && r.reason.code === "AI_BUDGET"), "photo checks still stop");
    const checked = await guard.summary(find.searchId);
    assert.ok(checked.committedUsd > 0.60 && checked.committedUsd <= 0.80, String(checked.committedUsd));
    // The looks at the copies about to be shown may use nearly all of it.
    const lastLook = { ...body, max_output_tokens: 200_000 };
    await assert.rejects(guard.reserve(lastLook, find, "verify", undefined, 1000), { code: "AI_BUDGET" });
    await guard.reserve(lastLook, find, "best-deal", undefined, 1000);
    await guard.reserve(lastLook, find, "best-deal", undefined, 1000);
    await assert.rejects(guard.reserve(lastLook, find, "best-deal", undefined, 1000), { code: "AI_BUDGET" });
    const looked = await guard.summary(find.searchId);
    assert.ok(looked.committedUsd <= 0.985, String(looked.committedUsd));
    // A restarted app and later work without the flag keep this search's own limit.
    await open().reserve({ ...body, max_output_tokens: 4000 }, { searchId: find.searchId, rawSearch: true }, "chat");
    const after = await open().summary(find.searchId);
    assert.equal(after.capUsd, 1);
    assert.ok(after.committedUsd <= 1);
    // Auctions, flips (no flag) and learning runs stay at 25 cents.
    for (const other of [context(), { ...context(), learning: true }, { ...context(), learning: true, buyNow: true }]) {
        await guard.reserve(body, other, "review", undefined, 1000);
        assert.equal((await guard.summary(other.searchId)).capUsd, 0.25);
        await assert.rejects(guard.reserve({ ...body, max_output_tokens: 500_000 }, other, "review", undefined, 1000), { code: "AI_BUDGET" });
    }
});

test("learning searches share one 25 cent OpenAI ceiling across concurrent checks, selection and restart", async () => {
    const directory = path.join(isolatedDataDir, randomUUID());
    const open = () => createAiSpendingGuard({ directory, holdWaitMs: 0 });
    const guard = open(), ctx = { ...context(), learning: true };
    await guard.configure({ paused: false, perSearchCapUsd: 3 });
    const big = { ...body, max_output_tokens: 270_000 };
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => guard.reserve(big, ctx, "review", undefined, 1000)));
    const state = await open().summary(ctx.searchId);
    assert.equal(state.capUsd, 0.25);
    assert.ok(state.committedUsd > 0 && state.committedUsd <= 0.25);
    assert.ok(results.some(r => r.status === "rejected"));
    await assert.rejects(open().reserve(big, { searchId: ctx.searchId }, "compare", undefined, 1000), { code: "AI_BUDGET" });
    const ordinary = context();
    await guard.reserve(body, ordinary, "review", undefined, 1000);
    assert.equal((await guard.summary(ordinary.searchId)).capUsd, 0.25);
});
