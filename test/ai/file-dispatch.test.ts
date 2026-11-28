import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createFileTaskRepository, type FileTaskRecord } from "../../server/storage/file-tasks.ts";
import { createSqlAiDispatch } from "../../server/ai/sql-dispatch.ts";

const scope = "public-listing-analysis:v1", body = { model: "fixture", input: "same photographed card" };
const inputHash = createHash("sha256").update(JSON.stringify([scope, body])).digest("hex");
const key = `ai-dispatch:v1:${inputHash}`;
const fileName = `${createHash("sha256").update(key).digest("hex")}.json`;
const completed = { status: "completed", id: "accepted-fixture", output: [{ content: [{ type: "output_text", text: "{}" }] }] };
const savedResponse = { version: 1, requestHash: inputHash, status: 200, headers: [["content-type", "application/json"]], body: JSON.stringify(completed) };
const exportedTask = (state: FileTaskRecord["state"]): FileTaskRecord => ({ version: 1, key, type: "AI_GENERATION", inputHash, state,
    result: state === "COMPLETED" ? savedResponse : null, leaseOwner: "original-worker", leaseUntil: "2020-01-01T00:00:00.000Z",
    createdAt: "2020-01-01T00:00:00.000Z", updatedAt: "2020-01-01T00:00:00.000Z" });
async function fixture(run: (directory: string) => Promise<void>) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pokescout-file-dispatch-"));
    try { await run(directory); }
    finally {
        const target = path.resolve(directory);
        assert.equal(path.dirname(target), path.resolve(os.tmpdir())); assert.match(path.basename(target), /^pokescout-file-dispatch-/);
        await fs.rm(target, { recursive: true, force: true });
    }
}
const options = (directory: string) => ({ repository: async () => createFileTaskRepository(directory),
    recoveryDirectory: path.join(directory, "recovery"), scope: () => scope, pollMs: 1, waitMs: 20 });

test("an exported completed SQL task replays in file storage without provider work or settlement", async () => fixture(async directory => {
    await fs.writeFile(path.join(directory, fileName), JSON.stringify(exportedTask("COMPLETED")));
    const before = await fs.readFile(path.join(directory, fileName), "utf8");
    const response = await createSqlAiDispatch(options(directory))(body, async () => { assert.fail("No provider request"); }, undefined,
        async () => { assert.fail("No duplicate accounting settlement"); });
    assert.equal(response.headers.get("x-pokemon-flipper-reused"), "true"); assert.deepEqual(await response.json(), completed);
    assert.equal(await fs.readFile(path.join(directory, fileName), "utf8"), before);
}));

test("exported unknown and dispatched attempts keep their holds despite expired leases", async () => fixture(async directory => {
    for (const state of ["UNKNOWN", "DISPATCHED", "FAILED", "CANCELLED"] as const) {
        const record = exportedTask(state);
        await fs.writeFile(path.join(directory, fileName), JSON.stringify(record));
        const repo = createFileTaskRepository(directory);
        assert.equal((await repo.claimTask({ key, type: "AI_GENERATION", inputHash, ownerId: "replacement" })).claimed, false);
        await assert.rejects(createSqlAiDispatch(options(directory))(body, async () => { assert.fail("Unresolved work must not be repurchased"); }), { code: "AI_EVIDENCE_HELD" });
        assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, fileName), "utf8")), record);
    }
}));

test("independent file dispatchers share one generation and replay it after restart", async () => fixture(async directory => {
    let release!: () => void, started!: () => void;
    const start = new Promise<void>(resolve => { started = resolve; }), finish = new Promise<void>(resolve => { release = resolve; });
    let sends = 0, settles = 0;
    // Use the production polling interval: 1ms synthetic readers can starve
    // Windows atomic replacement by repeatedly holding a file handle open.
    const config = { ...options(directory), pollMs: 250, waitMs: 5000 };
    const send = async (before: () => Promise<void>) => { await before(); sends++; started(); await finish; return new Response(JSON.stringify(completed), { status: 200 }); };
    const first = createSqlAiDispatch(config)(body, send, undefined, async () => { settles++; });
    await start;
    const second = createSqlAiDispatch(config)(body, send, undefined, async () => { settles++; });
    release();
    const [a, b] = await Promise.all([first, second]);
    assert.deepEqual(await a.json(), await b.json()); assert.equal(sends, 1); assert.equal(settles, 1);
    const replay = await createSqlAiDispatch(config)(body, send);
    assert.equal(replay.headers.get("x-pokemon-flipper-reused"), "true"); assert.equal(sends, 1);
    assert.equal((await createFileTaskRepository(directory).readTask(key))?.state, "COMPLETED");
}));

test("a retained accepted recovery completes its original exported unknown claim without repurchase", async () => fixture(async directory => {
    await fs.writeFile(path.join(directory, fileName), JSON.stringify(exportedTask("UNKNOWN")));
    const recovery = path.join(directory, "recovery"); await fs.mkdir(recovery);
    await fs.writeFile(path.join(recovery, `${inputHash}.json`), JSON.stringify({ key, owner: "original-worker", response: savedResponse }));
    const response = await createSqlAiDispatch(options(directory))(body, async () => { assert.fail("Accepted recovery must be reused"); });
    assert.deepEqual(await response.json(), completed);
    assert.equal((await createFileTaskRepository(directory).readTask(key))?.state, "COMPLETED");
    await assert.rejects(fs.stat(path.join(recovery, `${inputHash}.json`)), { code: "ENOENT" });
}));

test("corrupt or mismatched task evidence fails closed and a new dispatched failure persists", async () => fixture(async directory => {
    const file = path.join(directory, fileName);
    await fs.writeFile(file, "{");
    await assert.rejects(createSqlAiDispatch(options(directory))(body, async () => { assert.fail("Corruption is not a cache miss"); }), { code: "STORAGE_UNAVAILABLE" });
    await fs.writeFile(file, JSON.stringify({ ...exportedTask("COMPLETED"), inputHash: "a".repeat(64) }));
    await assert.rejects(createFileTaskRepository(directory).claimTask({ key, type: "AI_GENERATION", inputHash, ownerId: "replacement" }), { code: "STORAGE_UNAVAILABLE" });
    await fs.unlink(file);
    await assert.rejects(createSqlAiDispatch(options(directory))(body, async before => { await before(); throw new Error("Network outcome unknown"); }));
    assert.equal((await createFileTaskRepository(directory).readTask(key))?.state, "UNKNOWN");
    await assert.rejects(createSqlAiDispatch(options(directory))(body, async () => { assert.fail("Unknown outcome must stay held after restart"); }), { code: "AI_EVIDENCE_HELD", scope: "listing" });
}));

test("default file-mode dispatch works with deliberately invalid SQL configuration and reuses its saved answer", async () => fixture(async directory => {
    const moduleUrl = new URL("../../server/ai/sql-dispatch.ts", import.meta.url).href;
    const script = `
        const { createSqlAiDispatch } = await import(${JSON.stringify(moduleUrl)});
        let sends = 0;
        const body = { model: "fixture", input: "file backend only" };
        const send = async before => { await before(); sends++; return new Response(JSON.stringify({status:"completed",output:[]}), {status:200}); };
        await createSqlAiDispatch()(body, send);
        const replay = await createSqlAiDispatch()(body, send);
        if (sends !== 1 || replay.headers.get("x-pokemon-flipper-reused") !== "true") throw new Error("File replay failed");
        console.log(JSON.stringify({sends, replayed:true}));
    `;
    const result = await promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
        env: { ...process.env, POKEMON_FLIPPER_STORAGE: "file", POKEMON_FLIPPER_DATA_DIR: directory,
            AZURE_SQL_SERVER: "deliberately-invalid", AZURE_SQL_DATABASE: "!invalid!", AZURE_SQL_AUTH: "invalid", AZURE_SQL_OWNER_ID: "fixture-owner" },
        windowsHide: true, timeout: 15_000,
    });
    assert.deepEqual(JSON.parse(result.stdout), { sends: 1, replayed: true });
    assert.equal((await fs.readdir(path.join(directory, "ai-dispatch-tasks"))).filter(name => name.endsWith(".json")).length, 1);
}));
