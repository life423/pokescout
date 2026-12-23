import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { sellerPrivacy } from "../../server/ebay/seller-privacy.ts";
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

test("missing observation SQL leaves deletion pending across restart until both stores succeed", async t => {
    const previous = process.env.POKESCOUT_SQL_SERVER;
    delete process.env.POKESCOUT_SQL_SERVER;
    t.after(() => {
        if (previous !== undefined) process.env.POKESCOUT_SQL_SERVER = previous;
    });
    const directory = await fs.mkdtemp(path.join(isolatedDataDir, "retry-"));
    const file = path.join(directory, "a".repeat(40) + ".json");
    const journal = async () => JSON.parse(await fs.readFile(path.join(directory, ".ebay-deletions"), "utf8"));
    const keep = { username: "other" };
    const target = { username: "PRIVATE-USER" };
    const remaining = notice("other-event", keep).identifiers[0]!;
    const observations = new Set([body.identifiers[0]!, remaining]);
    await fs.writeFile(file, JSON.stringify({ savedAt: new Date().toISOString(), data: [{ seller: target }, { seller: keep }] }));
    const acknowledgments: string[] = [];
    const queue = {
        async receiveMessages() { return { receivedMessageItems: [msg] }; },
        async deleteMessage(id: string) {
            assert.deepEqual([...observations], [remaining]);
            assert.equal((await journal())[0].pending, false);
            acknowledgments.push(id);
        },
    };
    await assert.rejects(pollDeletions(queue, sellerPrivacy(directory)), /database unavailable/i);
    assert.deepEqual(acknowledgments, []);
    assert.equal((await journal())[0].pending, true);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")).data, [{ seller: null }, { seller: keep }]);

    const restarted = sellerPrivacy(directory, Date.now, async (keys: string[]) => {
        assert.deepEqual(keys, body.identifiers);
        for (const key of keys) observations.delete(key);
    });
    const stale = { seller: target };
    await restarted.redactLive(stale);
    assert.equal(stale.seller, null);
    await pollDeletions(queue, restarted);
    assert.deepEqual(acknowledgments, ["a"]);
    assert.equal((await restarted.sweep()).processed, 0);
});

test("an unreadable seller copy prevents acknowledgment until repaired", async t => {
    const directory = await fs.mkdtemp(path.join(isolatedDataDir, "corrupt-"));
    const file = path.join(directory, "b".repeat(40) + ".json");
    await fs.writeFile(file, '{"seller":');
    t.mock.method(console, "error", () => {});
    let ack = 0;
    const queue = {
        async receiveMessages() { return { receivedMessageItems: [msg] }; },
        async deleteMessage() { ack++; },
    };
    const store = sellerPrivacy(directory, Date.now, async () => {});
    await assert.rejects(pollDeletions(queue, store), /incomplete/);
    assert.equal(ack, 0);
    await fs.writeFile(file, JSON.stringify({ savedAt: new Date().toISOString(), data: { seller: { username: "private-user" } } }));
    assert.equal((await pollDeletions(queue, store)).removed, 1);
    assert.equal(ack, 1);
});

test("a legacy completed receipt without SQL confirmation is retried once on startup", async () => {
    const directory = await fs.mkdtemp(path.join(isolatedDataDir, "legacy-"));
    const journal = path.join(directory, ".ebay-deletions");
    await fs.writeFile(journal, JSON.stringify([{ ...body, received: Date.now(), pending: false }]));
    const attempts: string[][] = [];
    const restart = () => sellerPrivacy(directory, Date.now, async keys => { attempts.push(keys); });
    assert.equal((await restart().sweep()).processed, 1);
    assert.equal((await restart().sweep()).processed, 0);
    assert.deepEqual(attempts, [body.identifiers]);
});
