import assert from "node:assert/strict";
import test from "node:test";
import { createAiConcurrency } from "../../server/ai/concurrency.ts";

test("AI admission is bounded, FIFO, and releases failed or cancelled work", async () => {
    const run = createAiConcurrency(2), order: number[] = [], releases: (() => void)[] = [];
    let active = 0, peak = 0;
    const work = (id: number) => run(async () => {
        active++; peak = Math.max(peak, active); order.push(id);
        await new Promise<void>(resolve => releases.push(resolve));
        active--; if (id === 2) throw new Error("test failure"); return id;
    });
    const first = work(1), second = work(2); second.catch(() => {});
    const cancelled = new AbortController();
    const third = run(async () => { order.push(3); }, cancelled.signal); third.catch(() => {});
    const fourth = work(4);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(order, [1, 2]); cancelled.abort();
    await assert.rejects(third, { name: "AbortError" });
    releases.shift()!(); await first;
    await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(order, [1, 2, 4]);
    releases.shift()!(); await assert.rejects(second, /test failure/);
    releases.shift()!(); assert.equal(await fourth, 4); assert.equal(peak, 2);
    assert.equal(await run(async () => 5), 5);
});
