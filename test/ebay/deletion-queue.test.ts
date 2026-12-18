import "../fixtures/isolated-data.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { deletionQueue, pollDeletions } from "../../server/ebay/deletion-queue.ts";
import { notice } from "../../server/ebay/deletion-notice.ts";

const body = notice("private-event", { username: "private-user", eiasToken: "private-token", userId: "private-id" });
const msg = { messageId: "a", popReceipt: "r", messageText: JSON.stringify(body) };

test("queue honors processing order and retries interrupted or duplicate delivery", async () => {
    assert.doesNotMatch(msg.messageText, /private/);
    const calls: string[] = [];
    const queue = {
        async receiveMessages() { return { receivedMessageItems: [msg] }; },
        async deleteMessage(id: string, receipt: string) { calls.push("ack " + id + receipt); },
    };
    let stored = false;
    const store = {
        async acceptNotice(input: typeof body) {
            assert.deepEqual(input, body);
            calls.push("persist");
            if (stored) return false;
            return stored = true;
        },
        async sweep() {
            calls.push("cleanup");
            if (calls.length === 2) throw new Error("interrupted");
            return { removed: 1 };
        },
    };
    await assert.rejects(pollDeletions(queue, store), /interrupted/);
    assert.deepEqual(calls, ["persist", "cleanup"]);
    assert.deepEqual(await pollDeletions(queue, store), { processed: 1, removed: 1 });
    assert.deepEqual(calls, ["persist", "cleanup", "persist", "cleanup", "ack ar"]);
});

test("invalid messages stay queued without blocking cleanup of a valid neighbor", async () => {
    const ack: string[] = [];
    const queue = {
        async receiveMessages() { return { receivedMessageItems: [msg, { ...msg, messageId: "b", messageText: "{}" }] }; },
        async deleteMessage(id: string) { ack.push(id); },
    };
    await assert.rejects(pollDeletions(queue, { acceptNotice: async () => true, sweep: async () => ({ removed: 1 }) }), /retained/);
    assert.deepEqual(ack, ["a"]);
    assert.throws(() => deletionQueue("https://example.org/ebay-deletions"));
    assert.throws(() => deletionQueue("https://test.queue.core.windows.net/ebay-deletions?sig=x"));
});
