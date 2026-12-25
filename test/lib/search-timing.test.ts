import assert from "node:assert/strict";
import test from "node:test";
import { costsBooked, eventTiming, recordSpend, recordStep, settleBeside, startSearchTiming, timeStep } from "../../server/lib/search-timing.ts";
import type { SearchRunEvent } from "../../shared/search-pipeline.ts";

const events = [
    { type: "batch" }, { type: "phase", phase: "reviewing", total: 10 }, { type: "reviewed" },
    { type: "phase", phase: "assessing", total: 4 }, { type: "phase", phase: "reviewing", total: 2 },
    { type: "phase", phase: "comparing", total: 2 },
    { type: "outcome", outcome: { status: "complete", evaluation: { recommendations: [{}] } } },
] as unknown as SearchRunEvent[];

test("milestones and phases are clock time, and a repeated phase adds up", () => {
    assert.deepEqual(eventTiming(events, [100, 110, 400, 1000, 1500, 2000, 2600], 2700), {
        firstListingsMs: 100, firstCheckMs: 400, firstPickMs: 2600,
        phases: { reviewing: 890 + 500, assessing: 500, comparing: 700 } });
});

test("a search that ends early keeps the milestones it reached", () => {
    assert.deepEqual(eventTiming(events.slice(0, 2), [100, 110], 610),
        { firstListingsMs: 100, firstCheckMs: null, firstPickMs: null, phases: { reviewing: 500 } });
    assert.deepEqual(eventTiming([], [], 5), { firstListingsMs: null, firstCheckMs: null, firstPickMs: null, phases: {} });
});

test("steps are kept per search and stop counting when it ends", async () => {
    const one = startSearchTiming("one"), two = startSearchTiming("two");
    for (const ms of [30, 10, 20]) recordStep("one", "provider", ms);
    recordStep("two", "reserve", 7);
    recordStep(undefined, "provider", 99); recordStep("unknown", "provider", 99); recordStep("one", "provider", NaN);
    await assert.rejects(timeStep("two", "photos", async () => { throw new Error("no photo"); }));
    const first = one([], []);
    recordStep("one", "provider", 500);
    assert.deepEqual(first.timing.steps, { provider: { count: 3, p50: 20, p95: 30, total: 60 } });
    assert.deepEqual(Object.keys(two([], []).timing.steps), ["reserve", "photos"]);
    assert.ok(first.timing.totalMs >= 0 && first.timing.cpuMs >= 0);
});

test("a search goes on while a cost is booked, and counts it before it reports", async () => {
    const finish = startSearchTiming("booking"), saved = Promise.withResolvers<void>();
    const booking = (searchId: string) => saved.promise.then(() => recordSpend(searchId, "Grade card photo", "a", 0.016));
    await settleBeside("booking", booking("booking"));
    let elsewhere = false, booked = false;
    const other = settleBeside("not timed", booking("not timed")).then(() => { elsewhere = true; });
    const all = costsBooked("booking").then(() => { booked = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([elsewhere, booked], [false, false], "a call outside a timed search waits for its own booking");
    saved.resolve();
    await Promise.all([other, all]);
    assert.equal(finish([], []).spend?.byCall["Grade card photo"]?.usd, 0.016);
    await costsBooked("booking");
});

test("restarting a search under the same ID keeps the new run's steps", () => {
    const old = startSearchTiming("same"), next = startSearchTiming("same");
    old([], []);
    recordStep("same", "review", 5);
    assert.equal(next([], []).timing.steps.review?.count, 1);
});

test("spending is split by call and by copy, and an unsettled charge adds nothing", () => {
    const finish = startSearchTiming("paid");
    recordSpend("paid", "Confirm listing identity", "a", 0.0003);
    recordSpend("paid", "Review listing condition", "a", 0.0012);
    recordSpend("paid", "Confirm listing identity", "b", 0.0003);
    recordSpend("paid", "Compare card offers", undefined, 0.002);
    recordSpend("paid", "Confirm listing identity", "c", null);
    const { spend } = finish([], []);
    assert.deepEqual(spend.byCall, { "Confirm listing identity": { calls: 2, usd: 0.0006 },
        "Review listing condition": { calls: 1, usd: 0.0012 }, "Compare card offers": { calls: 1, usd: 0.002 } });
    assert.deepEqual([...spend.byListing], [["a", 0.0015], ["b", 0.0003]]);
});
