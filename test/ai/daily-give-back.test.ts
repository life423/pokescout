import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createAiSpendingGuard, reserveRawRequestUsd } from "../../server/ai/spending.ts";
import type { Allocate, Release } from "../../server/db/ai-budget.ts";

const chunk = 250_000_000;
const body = { model: "gpt-6-luna", service_tier: "default", max_output_tokens: 2000 };
const held = Math.round(reserveRawRequestUsd(body) * 1e9);
// 1,000 output tokens at the standard rate: $0.0005.
const receipt = { service_tier: "default", usage: { input_tokens: 0, output_tokens: 1000 } }, paid = 500_000;

/** The day's shared row, changed the way server/db/ai-budget.ts changes it. */
function sharedDay(cap = 30e9) {
    const day = { allocated: 0, highest: 0, returns: [] as number[] };
    const allocate: Allocate = async (_day, need) => {
        await sleep(Math.random() * 2);
        const remaining = cap - day.allocated;
        const granted = need > 0 && need <= remaining ? need >= chunk ? need : Math.min(chunk, remaining) : 0;
        day.allocated += granted;
        day.highest = Math.max(day.highest, day.allocated);
        return { allocated: day.allocated, granted };
    };
    const release: Release = async (_day, amount) => {
        await sleep(Math.random() * 2);
        assert.ok(amount > 0 && amount <= day.allocated);
        day.allocated -= amount;
        day.returns.push(amount);
    };
    return { day, allocate, release };
}
async function program(options: NonNullable<Parameters<typeof createAiSpendingGuard>[0]>) {
    const guard = createAiSpendingGuard({ directory: path.join(isolatedDataDir, randomUUID()), holdWaitMs: 0, ...options });
    await guard.configure({ paused: false, perSearchCapUsd: null });
    return { guard, reserve: () => guard.reserve(body, { searchId: randomUUID(), rawSearch: true }, "review") };
}

test("a clean stop returns only what no call used, once", async () => {
    const { day, allocate, release } = sharedDay();
    const { guard, reserve } = await program({ allocate, release });
    const calls = [await reserve(), await reserve(), await reserve()];
    assert.equal(day.allocated, chunk);
    await guard.settle(calls[0]!, receipt); // paid
    await guard.settle(calls[1]!, null); // no usable receipt: it may have been billed in full
    // calls[2] is still open, so it may be billed too.
    await guard.returnUnused();
    await guard.returnUnused();
    assert.equal(day.allocated, paid + 2 * held);
    assert.equal(day.returns.length, 1);
    // The open call settles late. Only the part it didn't use comes back.
    await guard.settle(calls[2]!, receipt);
    await guard.returnUnused();
    assert.equal(day.allocated, 2 * paid + held);
    await reserve();
    assert.equal(day.allocated, 2 * paid + held + chunk, "a later call needs a new grant");
});

test("a crash returns nothing", async () => {
    const { day, allocate, release } = sharedDay();
    const { guard, reserve } = await program({ allocate, release });
    await guard.settle(await reserve(), receipt);
    await program({ allocate, release }).then(next => next.guard.returnUnused());
    assert.equal(day.allocated, chunk);
});

test("a return whose reply is lost is never repeated, and that money can't be used here either", async t => {
    t.mock.method(console, "error", () => {});
    const { day, allocate, release } = sharedDay();
    let sent = 0;
    const { guard, reserve } = await program({ allocate, release: async (...args) => { sent++; await release(...args); throw Error("connection lost"); } });
    await guard.settle(await reserve(), receipt);
    await guard.returnUnused();
    await guard.returnUnused();
    assert.equal(sent, 1);
    await reserve();
    assert.equal(day.allocated, paid + chunk);
});

test("a program that stops making calls returns its spare money by itself", async () => {
    const { day, allocate, release } = sharedDay();
    const { guard, reserve } = await program({ allocate, release, idleMs: 20 });
    await guard.settle(await reserve(), receipt);
    await sleep(80);
    assert.equal(day.allocated, paid);
});

test("money a pending grant is sized to add to isn't returned from under it", async () => {
    const { day, allocate, release } = sharedDay();
    let slow = false;
    const { guard, reserve } = await program({ release, idleMs: 5, allocate: async (...args) => { if (slow && args[1]) await sleep(40); return allocate(...args); } });
    await guard.settle(await reserve(), receipt);
    slow = true;
    // Larger than the balance left, so it waits for a top-up while the idle timer fires.
    const large = { ...body, max_output_tokens: 600_000 }, bound = Math.round(reserveRawRequestUsd(large) * 1e9);
    assert.ok(bound > chunk);
    await guard.reserve(large, { searchId: randomUUID() }, undefined);
    await sleep(80);
    assert.ok(day.allocated >= paid + bound, "the open call stays fully covered");
});

test("many programs at once never pass the limit or lose count of money that was, or may have been, spent", async () => {
    const cap = 2e9, { day, allocate, release } = sharedDay(cap);
    let committed = 0, refused = 0, served = 0;
    await Promise.all(Array.from({ length: 10 }, async (_, index) => {
        for (let run = 0; run < 3; run++) {
            const { guard, reserve } = await program({ allocate, release, idleMs: 3 });
            await Promise.all(Array.from({ length: 12 }, async () => {
                await sleep(Math.random() * 15);
                const call = await reserve().catch(error => { assert.equal(error.code, "AI_BUDGET"); refused++; return null; });
                if (!call) return;
                served++;
                committed += held;
                assert.ok(day.allocated >= committed, "every open or paid call is inside the shared total");
                await sleep(Math.random() * 10);
                const answered = Math.random() < 0.8;
                // Counted down before settling: the total may never fall below what is left.
                if (answered) committed -= held - paid;
                await guard.settle(call, answered ? receipt : null);
                assert.ok(day.allocated >= committed);
            }));
            if ((index + run) % 4) await guard.returnUnused(); // the rest crash
        }
    }));
    assert.ok(day.highest <= cap);
    assert.ok(day.allocated >= committed);
    assert.ok(served > 100 && day.returns.length > 10, JSON.stringify({ served, refused, returns: day.returns.length }));
});
