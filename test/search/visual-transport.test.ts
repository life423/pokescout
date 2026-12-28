import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Transport tests have a private cache and mocked network/accounting even when
// invoked directly instead of through the repository's isolated test runner.
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pokemon-photo-transport-"));
process.env.POKEMON_FLIPPER_DATA_DIR = directory;
process.env.POKEMON_FLIPPER_STORAGE = "file";
process.env.OPENAI_TEXT_MODEL = "gpt-5.4-mini";
process.env.OPENAI_API_KEY = "offline-photo-transport-fixture";
const { runVisualStructured, runTextStructured, NOT_SENT_RECEIPT } = await import("../../server/ai/text.ts");
const { aiSpending, reportedUsd, estimateRequestUsd } = await import("../../server/ai/spending.ts");
const { drainSharedWork } = await import("../../server/lib/shared-work.ts");
const { getAiDispatchSignal } = await import("../../server/ai/usage-context.ts");
after(async () => { await drainSharedWork(); await fs.rm(directory, { recursive: true, force: true }); });

const image = "data:image/jpeg;base64,/9j/4AAAAAA=";
const base = { prompt: "Listing title: Mewtwo 10/102", instructions: "Read visible evidence only.", schemaName: "photo_test",
    schema: { type: "object", additionalProperties: false, properties: { seen: { type: "boolean" } }, required: ["seen"] } };
const reply = (text = '{"seen":true}') => new Response(JSON.stringify({ status: "completed", model: "gpt-5.4-mini", service_tier: "default",
    output: [{ type: "message", content: [{ type: "output_text", text }] }], usage: { input_tokens: 100, output_tokens: 20 } }), { headers: { "content-type": "application/json" } });
const reserve = { ledgerId: "offline", searchId: "offline", attemptId: "offline" };

test("catalog edition checks count their image before reserving the preparation budget", async t => {
    const calls: string[] = [];
    t.mock.method(aiSpending, "reserve", async (_body, _context, stage, _signal, tokens) => {
        assert.equal(stage, "prepare");
        assert.equal(tokens, 1200);
        return reserve;
    });
    t.mock.method(aiSpending, "settle", async () => {});
    t.mock.method(globalThis, "fetch", async url => {
        calls.push(String(url));
        return String(url).endsWith("/input_tokens")
            ? Response.json({ object: "response.input_tokens", input_tokens: 1200 }) : reply();
    });
    await runVisualStructured({ ...base, schemaName: "catalog_photo_edition_v3", images: [image] });
    await drainSharedWork();
    const usageDir = path.join(directory, "ai-usage");
    const rows = (await Promise.all((await fs.readdir(usageDir)).map(name => fs.readFile(path.join(usageDir, name), "utf8")))).join("");
    const receipt = rows.trim().split("\n").map(line => JSON.parse(line)).find(row => row.inputTokensPreflight === 1200);
    for (const field of ["slotMs", "countElapsedMs", "reserveMs", "responseMs", "settlementMs"]) assert.ok(receipt[field] >= 0, field);
    assert.ok(Math.abs(receipt.elapsedMs - receipt.responseMs - receipt.settlementMs) <= 1);
    assert.ok(!rows.includes(image) && !rows.includes(base.prompt) && !rows.includes("offline-photo-transport-fixture"));
    assert.deepEqual(calls, ["https://api.openai.com/v1/responses/input_tokens", "https://api.openai.com/v1/responses"]);
});

/** Photo requests first ask OpenAI's free counter for their size. These tests are about the paid call that follows. */
const paidCalls = (t: TestContext, answer: (url: any, options: any) => Promise<Response>) => t.mock.method(globalThis, "fetch",
    async (url: any, options: any) => String(url).endsWith("/input_tokens") ? Response.json({ object: "response.input_tokens", input_tokens: 1200 }) : answer(url, options));

test("every photo call reserves its counted size, not the model's whole context", async t => {
    const counts: unknown[] = [];
    t.mock.method(aiSpending, "reserve", async (_body, _context, stage, _signal, tokens) => { counts.push([stage, tokens]); return reserve; });
    t.mock.method(aiSpending, "settle", async () => {});
    paidCalls(t, async () => reply());
    await runVisualStructured({ ...base, prompt: "graded label count fixture", images: [image] }, undefined, "Check listing photo");
    await runTextStructured({ ...base, prompt: "text needs no count" });
    assert.deepEqual(counts, [["review", 1200], ["prepare", null]]);
});

test("photo transport reserves exact inline payload, settles and reuses identical bytes", async t => {
    const sent: any[] = [], reserved: any[] = [];
    let settlements = 0;
    t.mock.method(aiSpending, "reserve", async body => { reserved.push(body); return reserve; });
    t.mock.method(aiSpending, "settle", async () => { settlements++; });
    paidCalls(t, async (url, options) => {
        assert.equal(url, "https://api.openai.com/v1/responses");
        assert.equal(options.redirect, "error");
        sent.push(JSON.parse(options.body)); return reply();
    });
    const request = { ...base, images: [image] };
    assert.deepEqual(await runVisualStructured(request), { seen: true });
    assert.deepEqual(await runVisualStructured(request), { seen: true });
    assert.equal(sent.length, 1); assert.equal(settlements, 1);
    // Sent at the half-price flex tier; reserved and cached under the normal body.
    assert.equal(sent[0].service_tier, "flex");
    assert.deepEqual({ ...sent[0], service_tier: "default" }, reserved[0]);
    assert.equal(sent[0].max_output_tokens, 1600);
    assert.equal(sent[0].metadata.app_step, "Review listing photos");
    assert.equal(sent[0].store, false); assert.equal(sent[0].tools, undefined);
    assert.deepEqual(sent[0].input[0].content[1], { type: "input_image", image_url: image, detail: "high" });
    await runVisualStructured({ ...request, images: ["data:image/jpeg;base64,/9j/4AAAAAE="] });
    assert.equal(sent.length, 2, "changed photo bytes require distinct evidence");
});

test("text transport retains the original request body and cache identity", async t => {
    let calls = 0;
    t.mock.method(aiSpending, "reserve", async () => reserve);
    t.mock.method(aiSpending, "settle", async () => {});
    paidCalls(t, async (_url, options) => {
        calls++;
        assert.deepEqual(JSON.parse(options.body), {
            model: "gpt-5.4-mini", service_tier: "default", prompt_cache_key: "pokescout:Interpret card search", store: false, max_output_tokens: 900, reasoning: { effort: "none" },
            metadata: { app_step: "Interpret card search" }, instructions: base.instructions,
            input: [{ role: "user", content: [{ type: "input_text", text: base.prompt }] }],
            text: { format: { type: "json_schema", name: base.schemaName, strict: true, schema: base.schema } },
        });
        return reply();
    });
    await runTextStructured(base); await runTextStructured(base);
    assert.equal(calls, 1, "photo and text cache namespaces must not collide");
});

test("the request reading and the graded photo check go straight to the standard tier", async t => {
    const tiers: string[] = [];
    const reservations = t.mock.method(aiSpending, "reserve", async () => reserve);
    t.mock.method(aiSpending, "settle", async () => {});
    paidCalls(t, async (_url, options) => { tiers.push(JSON.parse(options.body).service_tier); return reply(); });
    await runTextStructured({ ...base, prompt: "standard tier fixture" });
    await runVisualStructured({ ...base, prompt: "graded photo fixture", images: [image] }, undefined, "Check listing photo");
    assert.deepEqual(tiers, ["default", "default"]);
    // Photo checks run once per listing, so they spend against the review ceiling, not the $0.01 one for preparing.
    assert.deepEqual(reservations.mock.calls.map(call => call.arguments[2]), ["prepare", "review"]);
});

test("busy flex tier falls back once to the normal tier with the original body", async t => {
    const tiers: string[] = [];
    const reservations = t.mock.method(aiSpending, "reserve", async () => reserve);
    t.mock.method(aiSpending, "settle", async () => {});
    paidCalls(t, async (_url, options) => {
        const body = JSON.parse(options.body); tiers.push(body.service_tier);
        return body.service_tier === "flex" ? new Response(JSON.stringify({ error: { type: "rate_limit_exceeded" } }), { status: 429 }) : reply();
    });
    assert.deepEqual(await runVisualStructured({ ...base, prompt: "Listing title: Mew 8/102", images: [image] }), { seen: true });
    assert.deepEqual(tiers, ["flex", "default"]);
    assert.equal(reservations.mock.callCount(), 2);
});

test("a confirmed unbilled Flex capacity refusal uses one reservation for the standard fallback", async t => {
    const reservations = t.mock.method(aiSpending, "reserve", async () => reserve);
    const settlements = t.mock.method(aiSpending, "settle", async () => {});
    const calls: string[] = [];
    paidCalls(t, async (_url, options) => {
        const tier = JSON.parse(options.body).service_tier;
        calls.push(tier);
        return tier === "flex" ? Response.json({ error: { code: "resource_unavailable" } }, { status: 429 }) : reply();
    });
    await runVisualStructured({ ...base, prompt: "capacity fixture", images: [image] });
    assert.deepEqual(calls, ["flex", "default"]);
    assert.equal(reservations.mock.callCount(), 1);
    assert.equal(settlements.mock.callCount(), 1);
});

test("fast mode sends every call once at the priority tier and holds and prices it at double", async t => {
    const tiers: string[] = [];
    process.env.POKESCOUT_AI_TIER = "fast";
    t.after(() => { process.env.POKESCOUT_AI_TIER = "flex"; });
    const reservations = t.mock.method(aiSpending, "reserve", async () => reserve);
    t.mock.method(aiSpending, "settle", async () => {});
    paidCalls(t, async (_url, options) => { tiers.push(JSON.parse(options.body).service_tier); return reply(); });
    await runVisualStructured({ ...base, prompt: "fast tier fixture", images: [image] }, undefined, "Review listing condition");
    assert.deepEqual(tiers, ["priority"]);
    assert.equal(reservations.mock.callCount(), 1);
    const body = { model: "gpt-6-luna", max_output_tokens: 100, input: "x" };
    const fast = estimateRequestUsd(body);
    process.env.POKESCOUT_AI_TIER = "flex";
    assert.equal(fast, estimateRequestUsd(body) * 2);
    const usage = { input_tokens: 100_000, output_tokens: 0 };
    assert.equal(reportedUsd("gpt-6-luna", { usage, service_tier: "priority" }), 0.02);
    assert.equal(reportedUsd("gpt-6-luna", { usage, service_tier: "fast" }), 0.02);
    assert.equal(reportedUsd("gpt-6-luna", { usage, service_tier: "default" }), 0.01);
    assert.equal(reportedUsd("gpt-6-luna", { usage, service_tier: "batch" }), 0.005, "overnight Batch answers are booked at half the standard price");
});

test("flex answers are priced at half the standard rate", () => {
    const usage = { input_tokens: 1_000_000, output_tokens: 0 };
    assert.equal(reportedUsd("gpt-5.4-mini", { usage }), 0.75);
    assert.equal(reportedUsd("gpt-5.4-mini", { usage, service_tier: "flex" }), 0.375);
});

test("photo transport rejects mutable, empty, excessive and oversized input before accounting", async t => {
    let calls = 0;
    t.mock.method(aiSpending, "reserve", async () => { calls++; return reserve; });
    paidCalls(t, async () => { throw new Error("must not call"); });
    for (const images of [[], ["https://i.ebayimg.com/test.jpg"], [image, image, image, image], ["data:image/svg+xml;base64,AAAA"],
        [`data:image/jpeg;base64,${Buffer.alloc(4 * 1024 * 1024 + 1).toString("base64")}`]])
        await assert.rejects(runVisualStructured({ ...base, images }), /bounded inline/);
    assert.equal(calls, 0);
});

test("a malformed paid photo answer is retained rather than purchased again", async t => {
    let calls = 0;
    t.mock.method(aiSpending, "reserve", async () => reserve);
    t.mock.method(aiSpending, "settle", async () => {});
    paidCalls(t, async () => { calls++; return reply("incomplete JSON"); });
    const request = { ...base, prompt: "malformed fixture", images: [image] };
    await assert.rejects(runVisualStructured(request), /incomplete JSON/);
    assert.equal(await runVisualStructured(request), null);
    assert.equal(calls, 1);
});

test("browser cancellation does not stop accepted photo-response settlement and caching", async t => {
    let accept!: (response: Response) => void, announce!: () => void;
    const started = new Promise<void>(resolve => { announce = resolve; });
    let calls = 0, settlements = 0;
    t.mock.method(aiSpending, "reserve", async () => reserve);
    t.mock.method(aiSpending, "settle", async () => { assert.equal(getAiDispatchSignal(), undefined); settlements++; });
    paidCalls(t, async () => { calls++; announce(); return new Promise<Response>(resolve => { accept = resolve; }); });
    const controller = new AbortController();
    const request = { ...base, prompt: "cancellation fixture", images: [image] };
    const pending = runVisualStructured(request, controller.signal);
    await started; controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    accept(reply());
    assert.equal((await drainSharedWork()).complete, true);
    assert.equal(settlements, 1);
    assert.deepEqual(await runVisualStructured(request), { seen: true });
    assert.equal(calls, 1);
});

for (const mode of ["throw", "abort", "fallback", "capacity", "retry denied", "booking failure"]) {
    test("dispatch settlement once per possibly billed attempt: " + mode, async t => {
        const failure = mode === "abort" ? new DOMException("aborted", "AbortError") : new Error("offline");
        const booked: unknown[] = [];
        let attempts = 0, sends = 0;
        t.mock.method(aiSpending, "reserve", async () => {
            if (++attempts === 2 && mode === "retry denied") throw failure;
            return { ...reserve, attemptId: String(attempts) };
        });
        t.mock.method(aiSpending, "settle", async (ticket, receipt) => {
            booked.push([ticket.attemptId, receipt, getAiDispatchSignal()]);
            if (mode === "booking failure") throw Error("storage");
        });
        paidCalls(t, async () => {
            if (++sends === 1) {
                if (mode === "capacity") return Response.json({ error: { code: "resource_unavailable" } }, { status: 429 });
                if (mode === "fallback" || mode === "retry denied") throw new DOMException("timeout", "TimeoutError");
            }
            throw failure;
        });
        await assert.rejects(runVisualStructured({ ...base, prompt: "offline settlement " + mode, images: [image] }), e => e === failure);
        // Check outside the mock: a storage failure is deliberately caught by dispatch.
        assert.deepEqual(booked, (mode === "fallback" ? ["1", "2"] : ["1"]).map(id => [id, null, undefined]));
        assert.equal(sends, mode === "fallback" || mode === "capacity" ? 2 : 1);
    });
}

for (const confirmed of [true, false]) {
    test("abort before fallback after " + (confirmed ? "confirmed capacity refusal" : "ambiguous 429"), async t => {
        const controller = new AbortController();
        const bookings: unknown[] = [], tiers: string[] = [];
        const reservations = t.mock.method(aiSpending, "reserve", async () => reserve);
        t.mock.method(aiSpending, "settle", async (ticket, receipt) => {
            bookings.push([ticket.attemptId, receipt, !!getAiDispatchSignal()]);
        });
        paidCalls(t, async (_url, options) => {
            tiers.push(JSON.parse(options.body).service_tier);
            controller.abort();
            return Response.json({ error: { code: "resource_unavailable" }, ...(!confirmed && { id: "possibly-billed" }) }, { status: 429 });
        });
        await assert.rejects(runVisualStructured({ ...base, prompt: "offline 429 abort " + confirmed, images: [image] }, controller.signal), { name: "AbortError" });
        await drainSharedWork();
        assert.deepEqual(tiers, ["flex"]);
        assert.equal(reservations.mock.callCount(), 1);
        assert.deepEqual(bookings, [[reserve.attemptId, confirmed ? NOT_SENT_RECEIPT : null, false]]);
    });
}

for (const duringRetry of [false, true]) {
    test("abort during " + (duringRetry ? "fallback reservation" : "Flex wait"), async t => {
        const controller = new AbortController();
        const booked: unknown[] = [];
        let attempts = 0, sends = 0;
        t.mock.method(aiSpending, "reserve", async () => {
            if (++attempts === 2) controller.abort();
            return { ...reserve, attemptId: String(attempts) };
        });
        t.mock.method(aiSpending, "settle", async (ticket, receipt) => {
            booked.push([ticket.attemptId, receipt?.usage?.input_tokens ?? null, !!getAiDispatchSignal()]);
        });
        paidCalls(t, async () => {
            sends++;
            if (!duringRetry) controller.abort();
            throw new DOMException("timeout", "TimeoutError");
        });
        await assert.rejects(runVisualStructured({ ...base, prompt: "offline abort " + duringRetry, images: [image] }, controller.signal), { name: "AbortError" });
        await drainSharedWork();
        assert.equal(sends, 1);
        assert.deepEqual(booked, duringRetry ? [["1", null, false], ["2", 0, false]] : [["1", null, false]]);
    });
}
