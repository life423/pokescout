import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { recoverStaleLock, withFileLease } from "../../server/lib/file-lease.ts";

async function scratch(t: test.TestContext) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "file-lease-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    return path.join(dir, "ledger.json");
}
const timeoutError = () => new Error("lease busy");
// A PID that has certainly exited: a child that already finished.
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid!;

test("a lock left by a stopped process on this machine is recovered", async t => {
    const file = await scratch(t);
    t.mock.method(console, "error", () => {});
    await fs.writeFile(file + ".lock", JSON.stringify({ nonce: "x", pid: deadPid(), host: os.hostname() }));
    assert.equal(await withFileLease(file, async () => {
        const owner = JSON.parse(await fs.readFile(file + ".lock", "utf8"));
        assert.equal(owner.pid, process.pid);
        assert.notEqual(owner.nonce, "x");
        return "ran";
    }, { timeoutError }), "ran");
    await assert.rejects(fs.access(file + ".lock"));
});

test("a lock left by a killed copy with the same PID is recovered, but this process's own lock is not", async t => {
    const file = await scratch(t);
    const lock = file + ".lock";
    t.mock.method(console, "error", () => {});
    const write = (at: number) => fs.writeFile(lock, JSON.stringify({ nonce: "x", pid: process.pid, host: os.hostname(), at }));
    await write(Date.now());
    assert.equal(await recoverStaleLock(lock), false);
    await write(Date.now() - process.uptime() * 1000 - 10_000);
    assert.equal(await withFileLease(file, async () => "ran", { timeoutError }), "ran");
    await assert.rejects(fs.access(lock));
});

test("a live owner keeps its lease, even when the lock is old", async t => {
    const file = await scratch(t);
    const lock = file + ".lock";
    await fs.writeFile(lock, JSON.stringify({ nonce: "x", pid: process.pid, host: os.hostname() }));
    const old = new Date(Date.now() - 3600_000);
    await fs.utimes(lock, old, old);
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    let settled = false;
    const attempt = assert.rejects(withFileLease(file, async () => "ran", { timeoutError }), /lease busy/).finally(() => { settled = true; });
    // Tick until the lease gives up: on a slow runner its file checks can lag behind a fixed number of ticks.
    for (let i = 0; i < 20_000 && !settled; i++) { t.mock.timers.tick(10); await new Promise(setImmediate); }
    await attempt;
    assert.ok(await fs.readFile(lock, "utf8"));
});

test("an owner-less legacy lock is never stolen, however old", async t => {
    const file = await scratch(t);
    const lock = file + ".lock";
    await fs.writeFile(lock, "legacy-nonce");
    const old = new Date(Date.now() - 86400_000);
    await fs.utimes(lock, old, old);
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    let settled = false;
    const attempt = assert.rejects(withFileLease(file, async () => "ran", { timeoutError }), /lease busy/).finally(() => { settled = true; });
    // Tick until the lease gives up: on a slow runner its file checks can lag behind a fixed number of ticks.
    for (let i = 0; i < 20_000 && !settled; i++) { t.mock.timers.tick(10); await new Promise(setImmediate); }
    await attempt;
    assert.equal(await fs.readFile(lock, "utf8"), "legacy-nonce");
});

test("the owner releases only its own lock", async t => {
    const file = await scratch(t);
    await withFileLease(file, async () => {
        const content = JSON.parse(await fs.readFile(file + ".lock", "utf8"));
        assert.equal(content.pid, process.pid);
        assert.equal(content.host, os.hostname());
    }, { timeoutError });
    await assert.rejects(fs.access(file + ".lock"));
});
