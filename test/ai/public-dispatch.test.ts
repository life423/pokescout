import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSqlAiDispatch } from "../../server/ai/sql-dispatch.ts";
import type { TaskClaim, TaskResult, TaskState } from "../../server/storage/tasks.ts";

function deferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>(accept => { resolve = accept; });
    return { promise, resolve };
}

function taskRepository() {
    const records = new Map<string, TaskResult & { owner: string; inputHash: string; type: string }>();
    let claims = 0;
    const secondClaim = deferred<void>();
    const snapshot = (value: TaskResult): TaskResult => ({ state: value.state, result: value.result, leaseUntil: value.leaseUntil });
    const owned = (key: string, owner: string) => {
        const row = records.get(key);
        assert.ok(row, "The shared task must exist");
        assert.equal(row.owner, owner, "Accepted output must settle under its original claim owner");
        return row;
    };
    return {
        records, secondClaim,
        repository: {
            async claimTask(claim: TaskClaim) {
                claims++;
                if (claims === 2) secondClaim.resolve();
                const old = records.get(claim.key);
                if (old) {
                    assert.equal(old.inputHash, claim.inputHash);
                    assert.equal(old.type, claim.type);
                    return { ...snapshot(old), claimed: false };
                }
                const row = { state: "RUNNING" as TaskState, result: null, owner: claim.ownerId, inputHash: claim.inputHash,
                    type: claim.type, leaseUntil: new Date(Date.now() + (claim.leaseMs ?? 120_000)).toISOString() };
                records.set(claim.key, row);
                return { ...snapshot(row), claimed: true };
            },
            async readTask(key: string) { const row = records.get(key); return row ? snapshot(row) : null; },
            async markTaskDispatched(key: string, owner: string) { const row = owned(key, owner); assert.equal(row.state, "RUNNING"); row.state = "DISPATCHED"; },
            async completeTask(key: string, owner: string, result: unknown) { const row = owned(key, owner); row.state = "COMPLETED"; row.result = result; },
            async markTaskUnknown(key: string, owner: string) { const row = owned(key, owner); if (row.state === "DISPATCHED") row.state = "UNKNOWN"; },
            async deferRateLimitedTask(key: string, owner: string, _delayMs: number) { owned(key, owner).state = "PENDING"; },
            async releaseTask(key: string, owner: string) { const row = owned(key, owner); if (row.state === "RUNNING") row.state = "PENDING"; },
        },
    };
}

const body = { model: "fixture", input: "Public listing evidence only", metadata: { app_step: "Review listing condition" } };
const completedReply = () => new Response(JSON.stringify({ status: "completed", id: "fixture-response", usage: { input_tokens: 12, output_tokens: 4 },
    output: [{ content: [{ type: "output_text", text: "{}" }] }] }), { status: 200, headers: { "content-type": "application/json" } });
async function removeTestDirectory(directory: string) {
    const target = path.resolve(directory);
    assert.equal(path.dirname(target), path.resolve(os.tmpdir()));
    assert.match(path.basename(target), /^pokescout-(?:public-dispatch|public-cancel|private-dispatch)-/);
    await fs.rm(target, { recursive: true, force: true });
}

test("independent public dispatchers share one generation and one usage settlement", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pokescout-public-dispatch-"));
    const store = taskRepository(), started = deferred<void>(), finish = deferred<void>();
    const jobs: Promise<Response>[] = [];
    let reservations = 0, sends = 0, settlements = 0;
    const options = { enabled: () => true, repository: async () => store.repository, recoveryDirectory: directory,
        scope: () => "public-listing-analysis:v1", pollMs: 1, waitMs: 3000 };
    const firstDispatcher = createSqlAiDispatch(options), secondDispatcher = createSqlAiDispatch(options);
    const send = async (beforeSend: () => Promise<void>) => {
        reservations++; await beforeSend(); sends++; started.resolve(); await finish.promise; return completedReply();
    };
    const observe = async () => { settlements++; };
    try {
        const first = firstDispatcher(body, send, undefined, observe);
        jobs.push(first);
        await started.promise;
        const second = secondDispatcher(body, send, undefined, observe);
        jobs.push(second);
        await store.secondClaim.promise;
        assert.equal(store.records.size, 1);
        finish.resolve();
        const replies = await Promise.all([first, second]);
        assert.equal(reservations, 1); assert.equal(sends, 1); assert.equal(settlements, 1);
        assert.equal(replies[1].headers.get("x-pokemon-flipper-reused"), "true");
        assert.deepEqual(await replies[0].json(), await replies[1].json());
        assert.equal([...store.records.values()][0].state, "COMPLETED");
        const replay = await createSqlAiDispatch(options)(body, send, undefined, observe);
        assert.equal(replay.headers.get("x-pokemon-flipper-reused"), "true");
        assert.equal(reservations, 1); assert.equal(sends, 1); assert.equal(settlements, 1);
    } finally { finish.resolve(); await Promise.allSettled(jobs); await removeTestDirectory(directory); }
});

test("a cancelled public waiter cannot cancel or repurchase another owner's accepted work", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pokescout-public-cancel-"));
    const store = taskRepository(), started = deferred<void>(), finish = deferred<void>();
    const jobs: Promise<Response>[] = [];
    const cancelled = new AbortController();
    let sends = 0, settlements = 0;
    const options = { enabled: () => true, repository: async () => store.repository, recoveryDirectory: directory,
        scope: () => "public-listing-analysis:v1", pollMs: 1, waitMs: 3000 };
    const send = async (beforeSend: () => Promise<void>) => { await beforeSend(); sends++; started.resolve(); await finish.promise; return completedReply(); };
    try {
        const producer = createSqlAiDispatch(options)(body, send, undefined, async () => { settlements++; });
        jobs.push(producer);
        await started.promise;
        const waiting = createSqlAiDispatch(options)(body, send, cancelled.signal);
        jobs.push(waiting);
        const rejected = assert.rejects(waiting, { name: "AbortError" });
        await store.secondClaim.promise;
        cancelled.abort(); await rejected;
        assert.equal([...store.records.values()][0].state, "DISPATCHED");
        finish.resolve(); await producer;
        const replay = await createSqlAiDispatch(options)(body, send);
        assert.equal(replay.headers.get("x-pokemon-flipper-reused"), "true");
        assert.equal(sends, 1); assert.equal(settlements, 1);
        assert.equal([...store.records.values()][0].state, "COMPLETED");
    } finally { cancelled.abort(); finish.resolve(); await Promise.allSettled(jobs); await removeTestDirectory(directory); }
});

test("private dispatch scopes remain distinct even when their request bytes match", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pokescout-private-dispatch-"));
    const store = taskRepository(); let sends = 0;
    const options = { enabled: () => true, repository: async () => store.repository, recoveryDirectory: directory };
    const send = async (beforeSend: () => Promise<void>) => { await beforeSend(); sends++; return completedReply(); };
    try {
        await createSqlAiDispatch({ ...options, scope: () => "ownerA" })(body, send);
        await createSqlAiDispatch({ ...options, scope: () => "ownerB" })(body, send);
        assert.equal(sends, 2);
        assert.equal(store.records.size, 2);
        assert.ok([...store.records.values()].every(row => row.state === "COMPLETED"));
    } finally { await removeTestDirectory(directory); }
});

test("transport throw keeps dispatched evidence unknown and prevents a duplicate send", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pokescout-public-dispatch-"));
    const store = taskRepository(), failure = new Error("offline transport");
    const options = { enabled: () => true, repository: async () => store.repository, recoveryDirectory: directory };
    let sends = 0;
    const send = async (beforeSend: () => Promise<void>) => {
        await beforeSend();
        sends++;
        throw failure;
    };
    try {
        await assert.rejects(createSqlAiDispatch(options)(body, send), e => e === failure);
        assert.deepEqual([...store.records.values()].map(row => row.state), ["UNKNOWN"]);
        await assert.rejects(createSqlAiDispatch(options)(body, send), /unresolved outcome/);
        assert.equal(sends, 1);
    } finally { await removeTestDirectory(directory); }
});
