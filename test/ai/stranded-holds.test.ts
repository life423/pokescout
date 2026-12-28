import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createAiSpendingGuard, reserveRawRequestUsd } from "../../server/ai/spending.ts";
import { NOT_SENT_RECEIPT } from "../../server/ai/text.ts";
import type { Allocate, Release } from "../../server/db/ai-budget.ts";

const chunk = 250_000_000;
const body = { model: "gpt-6-luna", service_tier: "default", max_output_tokens: 2000 };
const held = Math.round(reserveRawRequestUsd(body) * 1e9);
const root = path.resolve(import.meta.dirname, "../..");
const source = (file: string) => fs.readFile(path.join(root, file), "utf8").then(text => text.replace(/\r\n/g, "\n"));

/** The day's shared row, changed the way server/db/ai-budget.ts changes it. */
function sharedDay(cap = 30e9) {
    const day = { allocated: 0 };
    const allocate: Allocate = async (_day, need) => {
        const remaining = cap - day.allocated;
        const granted = need > 0 && need <= remaining ? need >= chunk ? need : Math.min(chunk, remaining) : 0;
        day.allocated += granted;
        return { allocated: day.allocated, granted };
    };
    const release: Release = async (_day, amount) => {
        assert.ok(amount > 0 && amount <= day.allocated);
        day.allocated -= amount;
    };
    return { day, allocate, release };
}
async function program(cap?: number) {
    const shared = sharedDay(cap);
    const guard = createAiSpendingGuard({ directory: path.join(isolatedDataDir, randomUUID()), holdWaitMs: 0, allocate: shared.allocate, release: shared.release });
    await guard.configure({ paused: false, perSearchCapUsd: null });
    return { ...shared, guard, reserve: () => guard.reserve(body, { searchId: randomUUID(), rawSearch: true }, "review") };
}

test("a request that never left gives its whole hold back to the day", async () => {
    const { day, guard, reserve } = await program();
    const call = await reserve();
    assert.equal(day.allocated, chunk);
    assert.equal(await guard.settle(call, NOT_SENT_RECEIPT), 0);
    await guard.returnUnused();
    assert.equal(day.allocated, 0);
    assert.equal((await guard.summary()).heldUsd, 0);
});

test("a request that may have left still keeps its whole hold", async () => {
    const { day, guard, reserve } = await program();
    await guard.settle(await reserve(), null);
    await guard.returnUnused();
    assert.equal(day.allocated, held);
});

test("handing back early at shutdown never frees a hold that is still out, and a late call gets a fresh grant", async () => {
    const { day, guard, reserve } = await program();
    const open = await reserve();
    await guard.returnUnused();
    assert.equal(day.allocated, held, "only the open call's hold stays counted");
    const late = await reserve();
    assert.equal(day.allocated, held + chunk);
    await guard.settle(late, NOT_SENT_RECEIPT);
    await guard.returnUnused();
    assert.equal(day.allocated, held, "the second hand-back returns what the late call didn't use");
    await guard.settle(open, null);
    await guard.returnUnused();
    assert.equal(day.allocated, held);
});

test("a hold given back as unsent can't be spent twice past the limit", async () => {
    // Room for exactly one hold: one call at a time, never two.
    const { day, guard, reserve } = await program(held);
    const first = await reserve();
    await assert.rejects(reserve());
    await guard.settle(first, NOT_SENT_RECEIPT);
    await guard.returnUnused();
    const second = await reserve();
    assert.ok(second);
    assert.ok(day.allocated <= held);
});

test("the live call path marks a hold unsent only before the request reaches fetch", async () => {
    const text = await source("server/ai/text.ts");
    const start = text.indexOf("async function runStructured("), end = text.indexOf("\n}\n", start);
    const run = text.slice(start, end);
    const reserved = run.indexOf("reservation = unsent = await aiSpending.reserve(");
    const handed = run.indexOf("=> (unsent = null, fetch(");
    assert.ok(reserved > 0 && handed > reserved, "fetch clears the unsent mark in the same expression that sends");
    const catchAt = run.indexOf("await settleUnsent(unsent)");
    assert.ok(catchAt > handed && run.includes("if (ticket && ticket === unsent) await settleUnsent(unsent)"), "only the still-unsent ticket can be returned");
    assert.equal(run.split("settleUnsent(").length - 1, 1);
});

test("a stopping site hands back spare money before it waits, and again after a drain that runs out of time", async () => {
    const app = await source("server/app.ts");
    const stop = app.slice(app.indexOf("async function stopServer("));
    const first = stop.indexOf("void handBack();"), wait = stop.indexOf("const answersBy");
    assert.ok(first > 0 && first < wait, "Azure can end the container before the waits finish");
    assert.ok(stop.indexOf("void handBack();", wait) > wait);
    const timedOut = stop.indexOf("if (!complete) {");
    assert.ok(timedOut > 0 && stop.indexOf("handBack()", timedOut) < stop.indexOf("server.closeAllConnections()"));
});

test("the live search script hands its spare money back before it ends", async () => {
    const script = await source("scripts/live-search.ts");
    assert.ok(script.indexOf("await aiSpending.returnUnused();") > script.indexOf("await report();"));
});

test("handing back two or three times at once returns the same money only once", async () => {
    const { day, allocate } = sharedDay(), returns: number[] = [];
    const release: Release = async (_day, amount) => { returns.push(amount); day.allocated -= amount; };
    const guard = createAiSpendingGuard({ directory: path.join(isolatedDataDir, randomUUID()), holdWaitMs: 0, allocate, release });
    await guard.configure({ paused: false, perSearchCapUsd: null });
    await guard.settle(await guard.reserve(body, { searchId: randomUUID(), rawSearch: true }, "review"), NOT_SENT_RECEIPT);
    await Promise.all([guard.returnUnused(), guard.returnUnused(), guard.returnUnused()]);
    await guard.returnUnused();
    assert.deepEqual(returns, [chunk]);
    assert.equal(day.allocated, 0);
});

test("a search still draining after the early hand-back must claim again from the shared total to spend", async () => {
    const { day, guard, reserve } = await program(chunk);
    await guard.settle(await reserve(), NOT_SENT_RECEIPT);
    await guard.returnUnused();
    assert.equal(day.allocated, 0);
    // Another program takes the whole day's room. The draining search now has nothing of its own to spend.
    day.allocated = chunk;
    await assert.rejects(reserve());
    day.allocated = 0;
    await reserve();
    assert.equal(day.allocated, chunk, "the new hold came from a fresh shared grant");
});

test("an unsent bounded request has a reported zero rather than an estimate", async () => {
    const { chargeBasis } = await import("../../server/ai/spending.ts");
    assert.equal(chargeBasis(body.model, NOT_SENT_RECEIPT, true), "reported");
});
