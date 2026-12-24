import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { dailyPool } from "../../server/ai/daily-pool.ts";
import { randomUUID } from "node:crypto";
import { createAiSpendingGuard } from "../../server/ai/spending.ts";
import { dailyAiLimit } from "../../server/accounts/provider-budget.ts";
import type { Allocate } from "../../server/db/ai-budget.ts";

const limit = dailyAiLimit() * 1e9;

const chunk = 250_000_000;
const body = { model: "gpt-6-luna", service_tier: "default", max_output_tokens: 2000 };
const cold = () => path.join(isolatedDataDir, randomUUID());
async function setup(allocate: Allocate, now = Date.now, directory = cold()) {
    const guard = createAiSpendingGuard({ directory, now, allocate, holdWaitMs: 0 });
    await guard.configure({ paused: false, perSearchCapUsd: null });
    const reserve = (signal?: AbortSignal) =>
        guard.reserve(body, { searchId: randomUUID(), rawSearch: true }, "review", signal);
    return { guard, reserve };
}
function gate() {
    let done!: () => void;
    const wait = new Promise<void>(resolve => { done = resolve; });
    return { wait, done };
}

test("a cold script retries only the zero-need read, then reuses a funded allocation", async () => {
    const calls: number[] = [];
    const { reserve } = await setup(async (_, need, cap) => {
        calls.push(need);
        assert.equal(cap, limit);
        if (calls.length === 1) throw Error("cold");
        return need ? { allocated: chunk, granted: chunk } : { allocated: 0, granted: 0 };
    });
    await reserve();
    await reserve();
    assert.deepEqual(calls.map(n => n > 0), [false, false, true]);
});

test("a failed preflight is bounded, with zero grants, attempts or dispatches", async () => {
    const calls: number[] = [];
    const { guard, reserve } = await setup(async (_, need) => {
        calls.push(need);
        throw Error("offline");
    });
    let sent = 0;
    await assert.rejects(reserve().then(() => sent++), { code: "AI_ACCOUNTING" });
    assert.deepEqual(calls, [0, 0]);
    assert.equal(sent, 0);
    assert.equal((await guard.summary()).attempts, 0);
});

test("a lost reply after the allocation commits keeps the hold and never repeats the grant", async () => {
    let allocated = 0, grants = 0;
    const { guard, reserve } = await setup(async (_, need) => {
        if (!need) return { allocated, granted: 0 };
        grants++;
        allocated += chunk;
        throw Error("reply lost");
    });
    await assert.rejects(reserve(), { code: "AI_ACCOUNTING" });
    assert.equal(grants, 1);
    assert.equal((await guard.summary()).attempts, 0);
    assert.equal((await guard.sharedDailyBudget()).committedUsd, 0.25);
});

test("parallel cold waits share one read, each caller can still stop before any grant", async () => {
    const started = gate(), release = gate();
    let reads = 0, grants = 0;
    const { guard, reserve } = await setup(async (_, need) => {
        if (need) { grants++; return { allocated: chunk, granted: chunk }; }
        reads++; started.done(); await release.wait;
        return { allocated: 0, granted: 0 };
    });
    const abort = new AbortController();
    const stopped = assert.rejects(reserve(abort.signal), { name: "AbortError" });
    const rest = Array.from({ length: 21 }, () => reserve());
    await started.wait;
    abort.abort();
    release.done();
    await stopped;
    const results = await Promise.all(rest);
    assert.equal(reads, 1);
    assert.equal(grants, 1);
    assert.equal(results.length, 21);
    assert.equal((await guard.summary()).attempts, 21);
});

test("while a cold read waits the spending lock is free, a new pause stops the grant", async () => {
    const started = gate(), release = gate();
    let grants = 0;
    const { guard, reserve } = await setup(async (_, need) => {
        if (need) { grants++; return { allocated: chunk, granted: chunk }; }
        started.done(); await release.wait;
        return { allocated: 0, granted: 0 };
    });
    const refused = assert.rejects(reserve(), { code: "AI_PAUSED" });
    await started.wait;
    try { await guard.configure({ paused: true, perSearchCapUsd: null }); }
    finally { release.done(); }
    await refused;
    assert.equal(grants, 0);
});

test("midnight during the preflight cannot carry readiness into another Central day", async () => {
    let at = Date.parse("2026-12-02T05:59:59Z");
    const calls: number[] = [];
    const { reserve } = await setup(async (_, need) => {
        calls.push(need);
        at += 2000;
        return { allocated: 0, granted: 0 };
    }, () => at);
    await assert.rejects(reserve(), { code: "AI_ACCOUNTING" });
    assert.deepEqual(calls, [0]);
});

test("admission reads fresh totals each time and a recent check already warms a new grant", async () => {
    const calls: number[] = [];
    const { guard, reserve } = await setup(async (_, need) => {
        calls.push(need);
        return need ? { granted: chunk, allocated: 3 * chunk } : { granted: 0, allocated: calls.length * chunk };
    });
    assert.equal((await guard.sharedDailyBudget()).committedUsd, 0.25);
    assert.equal((await guard.sharedDailyBudget()).committedUsd, 0.50);
    await reserve();
    assert.deepEqual(calls.map(n => n > 0), [false, false, true]);
});

test("a never-answering preflight stops with no grant or paid attempt after two five-second deadlines", { timeout: 18_000 }, async () => {
    const calls: number[] = [];
    const { guard, reserve } = await setup(async (_, need) => {
        calls.push(need);
        return new Promise<never>(() => {});
    });
    await assert.rejects(reserve(), { code: "AI_ACCOUNTING" });
    assert.deepEqual(calls, [0, 0]);
    assert.equal((await guard.summary()).attempts, 0);
});

test("a timed-out positive allocation blocks a second grant while unresolved, late success never funds us", { timeout: 12_000 }, async () => {
    const release = gate();
    let grants = 0;
    const { guard, reserve } = await setup(async (_, need) => {
        if (!need) return { allocated: grants * chunk, granted: 0 };
        grants++;
        await release.wait;
        return { allocated: grants * chunk, granted: chunk };
    });
    try {
        await assert.rejects(reserve(), { code: "AI_ACCOUNTING" });
        await assert.rejects(guard.sharedDailyBudget(), { code: "AI_ACCOUNTING" });
        await assert.rejects(reserve(), { code: "AI_ACCOUNTING" });
        assert.equal(grants, 1);
    } finally { release.done(); }
    assert.equal((await guard.sharedDailyBudget()).committedUsd, 0.25);
    assert.equal((await guard.summary()).attempts, 0);
});

test("an admission racing a new grant cannot subtract the new balance from an older read", async () => {
    const started = gate(), release = gate();
    let reads = 0;
    const { guard, reserve } = await setup(async (_, need) => {
        if (need) return { allocated: limit, granted: chunk };
        reads++;
        if (reads === 2) { started.done(); await release.wait; }
        return { allocated: reads >= 3 ? limit : 0, granted: 0 };
    });
    await guard.sharedDailyBudget();
    const admission = guard.sharedDailyBudget();
    await started.wait;
    try { await reserve(); } finally { release.done(); }
    assert.ok((await admission).committedUsd >= 29.75);
    assert.equal(reads, 3);
});

test("admission waits for an ordinary pending grant instead of reporting an outage", async () => {
    const release = gate();
    let reads = 0;
    const pool = dailyPool(async (_, need) => {
        if (!need) { reads++; return { allocated: chunk, granted: 0 }; }
        await release.wait;
        return { allocated: chunk, granted: chunk };
    });
    const held = pool.hold("2026-12-22", {}, 0.02);
    const admission = pool.committed("2026-12-22");
    release.done();
    const [ok, committed] = await Promise.all([held, admission]);
    assert.ok(ok);
    assert.equal(committed, 0.02);
    assert.equal(reads, 1);
});

test("admission snapshots the unspent balance in the same revision as its total", async () => {
    const day = "2026-12-22";
    let allocated = 0;
    const pool = dailyPool(async (_, need) => {
        if (need) allocated += chunk;
        return { allocated, granted: need ? chunk : 0 };
    });
    const before = pool.committed(day);
    // Let the read finish, then fund a hold before the admission promise resolves.
    for (let i = 0; i < 3; i++) await Promise.resolve();
    const held = pool.hold(day, {}, 0.02);
    assert.ok(await held);
    assert.ok([0, 0.02].includes(await before));
    assert.equal(await pool.committed(day), 0.02);
    assert.equal(allocated, chunk);
});

test("an overlapping read that returns before the grant waits and retries only the read", async () => {
    const day = "2026-12-22", release = gate();
    const calls: number[] = [];
    let allocated = 0;
    const pool = dailyPool(async (_, need) => {
        calls.push(need);
        if (need) { await release.wait; allocated += chunk; }
        return { allocated, granted: need ? chunk : 0 };
    });
    const admission = pool.committed(day);
    const held = pool.hold(day, {}, 0.02);
    setImmediate(release.done);
    assert.deepEqual(await Promise.all([admission, held]), [0.02, true]);
    assert.deepEqual(calls, [0, 20_000_000, 0]);
});

test("stored credit needs no extra probe after idle, a cold refill gets a new probe", async () => {
    let at = Date.parse("2026-12-01T20:00:00Z"), allocated = 0;
    const calls: number[] = [];
    const { guard, reserve } = await setup(async (_, need) => {
        calls.push(need);
        const grant = need ? (allocated ? chunk : need * 2) : 0;
        allocated += grant;
        return { allocated, granted: grant };
    }, () => at);
    await reserve();
    at += 65_000;
    await reserve();
    assert.equal(calls.length, 2);
    await reserve();
    assert.deepEqual(calls.map(n => n > 0), [false, true, false, true]);
    assert.equal((await guard.summary()).attempts, 3);
});

test("a slow cold connection can recover through a second read, with exactly one grant", { timeout: 13_000 }, async () => {
    const calls: number[] = [];
    const release = gate();
    const { guard, reserve } = await setup(async (_, need) => {
        calls.push(need);
        if (calls.length === 1) await release.wait;
        return need ? { allocated: chunk, granted: chunk } : { allocated: 0, granted: 0 };
    });
    try { await reserve(); } finally { release.done(); }
    assert.deepEqual(calls.map(n => n > 0), [false, false, true]);
    assert.equal((await guard.summary()).attempts, 1);
});

test("two isolated guards cannot spend beyond the same last 25 cents across 120 requests", async () => {
    let allocated = limit - chunk;
    const allocate: Allocate = async (_, need, cap) => {
        const grant = need && allocated + need <= cap ? Math.min(chunk, cap - allocated) : 0;
        allocated += grant;
        return { granted: grant, allocated };
    };
    const a = await setup(allocate), b = await setup(allocate);
    const attempts = await Promise.allSettled(Array.from({ length: 120 }, (_, i) => (i % 2 ? a : b).reserve()));
    const accepted = attempts.filter(r => r.status === "fulfilled");
    assert.ok(accepted.length > 0 && accepted.length < 120);
    assert.equal(allocated, limit);
    assert.ok(attempts.every(r => r.status === "fulfilled" || r.reason.code === "AI_BUDGET"));
    const summaries = await Promise.all([a.guard.summary(), b.guard.summary()]);
    assert.equal(summaries[0].attempts + summaries[1].attempts, accepted.length);
    assert.ok(summaries[0].heldUsd + summaries[1].heldUsd <= 0.25);
});
