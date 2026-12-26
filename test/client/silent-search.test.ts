import assert from "node:assert/strict";
import test from "node:test";
import { streamSearchRun } from "../../client/src/components/find/search-run.ts";

// Kept apart from tests with real connections: those need a real clock.
test("a connection that goes silent without closing is given up, and the finished search is picked up again", async t => {
    const id = "9d3a2c1d-0e9f-4a8b-8c7d-6e5f4a3b2c1d", none = () => {}, bodies: any[] = [];
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    Object.assign(globalThis, { document: { hidden: false } });
    t.after(() => { delete (globalThis as any).document; });
    const hangs = (init: RequestInit, start?: string) => new ReadableStream<Uint8Array>({ start(controller) {
        if (start) controller.enqueue(new TextEncoder().encode(start));
        init.signal!.addEventListener("abort", () => controller.error(new Error("aborted")));
    } });
    t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        const headers = { "X-Search-Id": id };
        // The first line opens and goes quiet. The next request is never answered. Then a restarting server says to wait.
        if (bodies.length === 1) return Promise.resolve(new Response(hangs(init, "\n"), { headers }));
        if (bodies.length === 2) return new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
        if (bodies.length === 3) return Promise.resolve(new Response("{}", { status: 503 }));
        return Promise.resolve(new Response(JSON.stringify({ type: "outcome", outcome: { status: "complete" } }) + "\n", { headers }));
    });
    const search = streamSearchRun("run", {}, { batch: none, phase: none, started: none, reviewed: none, resolved: none, preview: none, sales: none, skipped: none }, new AbortController().signal);
    const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
    await settle(); t.mock.timers.tick(44_000); await settle();
    assert.equal(bodies.length, 1, "a short silence is normal");
    for (let i = 0; i < 6; i++) { t.mock.timers.tick(25_000); await settle(); }
    const result = await search;
    assert.equal(result.kind === "outcome" && result.outcome.status, "complete");
    assert.deepEqual(bodies, [{}, ...Array(3).fill({ searchId: id, follow: true })], "watching again never starts more checks");
});
