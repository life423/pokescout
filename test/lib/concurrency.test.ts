import { test } from "node:test";
import assert from "node:assert/strict";
import { createLimiter, createRoom } from "../../server/lib/concurrency.ts";

test("100 concurrent jobs make progress without admitting a 101st, and failures release slots", async () => {
    const limit = createLimiter(100); let active = 0, peak = 0, started = 0;
    let release!: () => void; const gate = new Promise<void>(resolve => release = resolve);
    const jobs = Array.from({ length: 205 }, (_, index) => limit(async () => {
        started++; active++; peak = Math.max(peak, active);
        try { await gate; if (index === 0) throw new Error("expected failure"); }
        finally { active--; }
    }));
    assert.equal(started, 100); assert.equal(active, 100);
    release(); const results = await Promise.allSettled(jobs);
    assert.equal(started, 205); assert.equal(peak, 100); assert.equal(active, 0);
    assert.equal(results.filter(result => result.status === "rejected").length, 1);
});

test("live work takes the next shared slot ahead of queued historical reviews; equal priorities stay FIFO", async () => {
    const limit = createLimiter(1), order: string[] = [];
    let release!: () => void; const gate = new Promise<void>(resolve => release = resolve);
    const first = limit(() => gate);
    const historical = limit(async () => { order.push("historical"); }, -1);
    const live = limit(async () => { order.push("live"); });
    const liveAgain = limit(async () => { order.push("live-again"); });
    release(); await Promise.all([first, historical, live, liveAgain]);
    assert.deepEqual(order, ["live", "live-again", "historical"]);
});

test("jobs of different sizes share a room in order, and a failure or an oversized job never blocks it", async () => {
    const hold = createRoom(10), order: string[] = [];
    let used = 0, peak = 0;
    const gates = new Map<string, () => void>();
    const job = (name: string, units: number) => hold(units, async () => {
        order.push(name); used += Math.min(units, 10); peak = Math.max(peak, used);
        try { await new Promise<void>(resolve => gates.set(name, resolve)); if (name === "a") throw new Error("expected failure"); }
        finally { used -= Math.min(units, 10); }
    });
    const settled = Promise.allSettled([job("a", 6), job("b", 4), job("large", 40), job("small", 1)]);
    await new Promise(setImmediate);
    assert.deepEqual(order, ["a", "b"], "a small job does not pass the large one waiting");
    for (const name of ["a", "b", "large", "small"]) { gates.get(name)!(); await new Promise(setImmediate); }
    const results = await settled;
    assert.deepEqual(order, ["a", "b", "large", "small"]);
    assert.deepEqual(results.map(result => result.status), ["rejected", "fulfilled", "fulfilled", "fulfilled"]);
    assert.equal(peak, 10);
});
