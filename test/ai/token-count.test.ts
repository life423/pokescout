import test from "node:test";
import assert from "node:assert/strict";
import { countInputTokens } from "../../server/ai/token-count.ts";
import { reserveRawRequestUsd } from "../../server/ai/spending.ts";

const wire = { model: "gpt-6-luna", service_tier: "default", store: false, max_output_tokens: 9000,
    instructions: "Inspect the photo", reasoning: { effort: "low" }, metadata: { app_step: "test" },
    input: [{ role: "user", content: [{ type: "input_image", image_url: "data:image/jpeg;base64,AA==", detail: "high" }] }],
    text: { format: { type: "json_schema", name: "test", strict: true, schema: { type: "object" } } } };

test("the free token counter receives the same input, instructions, schema and model", async () => {
    let sent: any;
    const count = await countInputTokens(wire, "fixture-key", undefined, async (url, init) => {
        assert.equal(url, "https://api.openai.com/v1/responses/input_tokens");
        sent = JSON.parse(String(init?.body));
        return Response.json({ object: "response.input_tokens", input_tokens: 5000 });
    });
    assert.equal(count, 5000);
    assert.deepEqual(sent, { model: wire.model, input: wire.input, instructions: wire.instructions, text: wire.text, reasoning: wire.reasoning });
    assert.ok(reserveRawRequestUsd(wire, count) < reserveRawRequestUsd(wire));
    assert.ok(reserveRawRequestUsd(wire, count) >= (5000 + 4096) * 0.25 / 1_000_000);
});

test("unknown request fields, failed counters and invalid counts fall back without a partial count", async () => {
    let called = false;
    assert.equal(await countInputTokens({ ...wire, tools: [{ type: "web_search" }] }, "fixture", undefined, async () => {
        called = true; return Response.json({ object: "response.input_tokens", input_tokens: 1 });
    }), null);
    assert.equal(called, false);
    for (const response of [new Response("error", { status: 503 }), Response.json({ object: "response.input_tokens", input_tokens: -1 }),
        Response.json({ object: "wrong", input_tokens: 1 })]) {
        assert.equal(await countInputTokens(wire, "fixture", undefined, async () => response), null);
    }
    assert.equal(reserveRawRequestUsd(wire, -1), reserveRawRequestUsd(wire));
});
