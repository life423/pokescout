import assert from "node:assert/strict";
import test from "node:test";
import { searchBatches } from "../../client/src/search-stream.ts";

test("streamed discovery preserves pages across split JSON chunks and marks interrupted coverage", async () => {
    const data = { searchId: "test-search", candidates: [], searched: 200 };
    const text = JSON.stringify({ type: "batch", data }) + "\n";
    const stream = new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(text.slice(0, 17)));
        controller.enqueue(new TextEncoder().encode(text.slice(17))); controller.close();
    } });
    const rows = [];
    for await (const batch of searchBatches(new Response(stream, { headers: { "content-type": "application/x-ndjson" } }), new AbortController().signal)) rows.push(batch);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.searched, 200);
    assert.equal(rows[1]!.partialReason, "stream-ended-early");
});

test("completed stream retains final coverage and refuses a cross-search response", async () => {
    const data = { searchId: "search-a", candidates: [], searched: 200 };
    const response = (id: string) => new Response([
        JSON.stringify({ type: "batch", data }), JSON.stringify({ type: "complete", data: { ...data, searchId: id, searched: 400 } }), "",
    ].join("\n"), { headers: { "content-type": "application/x-ndjson" } });
    const rows = [];
    for await (const batch of searchBatches(response("search-a"), new AbortController().signal)) rows.push(batch);
    assert.equal(rows.at(-1)!.searched, 400); assert.equal(rows.at(-1)!.partialReason, undefined);
    await assert.rejects(async () => { for await (const _ of searchBatches(response("search-b"), new AbortController().signal)) { /* consume */ } }, /changed searches/);
});


test("explicit stream failures preserve the server reason without blaming allowance", async () => {
    for (const reason of ["ebay-page-failed", "ebay-budget", "timeout", "storage", "unknown"]) {
        const data = { searchId: "search-a", candidates: [], searched: 78 };
        const response = new Response([JSON.stringify({ type: "batch", data }), JSON.stringify({ type: "error", reason, error: "Stopped" }), ""].join("\n"), { headers: { "content-type": "application/x-ndjson" } });
        const rows = [];
        for await (const batch of searchBatches(response, new AbortController().signal)) rows.push(batch);
        assert.equal(rows.at(-1)!.partialReason, reason);
        assert.equal(rows.at(-1)!.searched, 78);
    }
});
