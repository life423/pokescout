import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { recoverStaleLock } from "../../server/lib/file-lease.ts";

test("a lock from a replaced container is recovered only when takeover is configured and the lock is old", async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lease-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const lock = path.join(dir, "ledger.json.lock");
    const previous = process.env.POKESCOUT_LEASE_TAKEOVER_MS;
    t.after(() => { if (previous === undefined) delete process.env.POKESCOUT_LEASE_TAKEOVER_MS; else process.env.POKESCOUT_LEASE_TAKEOVER_MS = previous; });
    const write = (at: number, host = "old-replica", pid = process.pid) => fs.writeFile(lock, JSON.stringify({ nonce: "n", pid, host, at }));

    delete process.env.POKESCOUT_LEASE_TAKEOVER_MS;
    await write(Date.now() - 3_600_000);
    assert.equal(await recoverStaleLock(lock), false, "without the setting another host's lock is never taken");

    process.env.POKESCOUT_LEASE_TAKEOVER_MS = "300000";
    await write(Date.now() - 60_000);
    assert.equal(await recoverStaleLock(lock), false, "a recent lock is kept");
    await write(Date.now() - 600_000, os.hostname(), process.ppid);
    assert.equal(await recoverStaleLock(lock), false, "a live owner on this host keeps its lock, however old");
    await write(Date.now() - 600_000);
    assert.equal(await recoverStaleLock(lock), true);
    await assert.rejects(fs.access(lock));
});
