import test from "node:test";
import assert from "node:assert/strict";
import { fork, execFile } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createAiSpendingGuard } from "../../server/ai/spending.ts";
import { sharedMount } from "../../server/lib/spending-lease.ts";

const worker = path.resolve(import.meta.dirname, "../fixtures/spending-process.ts");
const environment = (directory: string) => ({ ...process.env, CONTAINER_APP_NAME: "", POKESCOUT_REQUIRE_SHARED_SPENDING: "", POKEMON_FLIPPER_STORAGE: "file",
    POKEMON_FLIPPER_DATA_DIR: directory, POKESCOUT_AI_LIMITS: "off", POKESCOUT_AI_TIER: "standard",
    POKESCOUT_DAILY_AI_USD: "100", POKESCOUT_DURABLE_BROWSE: "0", EBAY_CLIENT_ID: "offline-shared" });

test("[critical:sharedcaps] two OS processes cannot split the search ledgers or reset daily Browse", async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "combined-spend-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    await createAiSpendingGuard({ directory: dir }).configure({ paused: false, perSearchCapUsd: null });
    const run = (mode: string) => promisify(execFile)(process.execPath, ["--import", "tsx", worker, mode], { env: environment(dir) });
    const [a, b] = (await Promise.all([run("race"), run("race")])).map(r => JSON.parse(r.stdout));
    assert.equal(a.ebay + b.ebay, 30);
    assert.equal(a.price + b.price, 121);
    assert.equal(a.ai + b.ai, Math.floor(0.25 / a.usd));
    assert.ok(a.ai + b.ai > 0);
    await run("restart");
    assert.equal((await fs.readdir(path.join(dir, "ebay-daily-budget"))).filter(f => f.endsWith(".json")).length, 1);
});

test("[critical:lease] a hosted worker without shared storage cannot spend", async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ephemeral-spend-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    await promisify(execFile)(process.execPath, ["--import", "tsx", worker, "ephemeral"], {
        env: { ...environment(dir), CONTAINER_APP_NAME: "offline-test" },
    });
});

test("[critical:lease] an overlapping revision cannot spend and takes over after owner death", async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "owner-spend-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const start = (mode: string) => fork(worker, [mode], { execArgv: ["--import", "tsx"], env: environment(dir) });
    // Start both TS runtimes together. Measure takeover only after the standby
    // proves it cannot spend, and fail immediately if either child exits early.
    function message(child: ReturnType<typeof start>, timeout = 30000) {
        return new Promise<unknown>((resolve, reject) => {
            const timer = setTimeout(() => fail(new Error("No lease worker response")), timeout);
            function cleanup() {
                clearTimeout(timer);
                child.off("exit", exit).off("error", fail).off("message", received);
            }
            function exit() { fail(new Error("Lease worker exited before responding")); }
            function fail(error: Error) { cleanup(); reject(error); }
            function received(value: unknown) { cleanup(); resolve(value); }
            child.once("exit", exit).once("error", fail).once("message", received);
        });
    }
    const old = start("owner");
    const next = start("standby");
    try {
        assert.deepEqual(await Promise.all([message(old), message(next)]), ["acquired", "ready"]);
        const before = JSON.parse(await fs.readFile(path.join(dir, "spending-owner.lockfile.json"), "utf8"));
        const blocked = message(next);
        next.send("start");
        assert.deepEqual(await blocked, { calls: 0 });
        const takeover = message(next, 20000);
        old.kill("SIGKILL");
        assert.equal(await takeover, "acquired");
        const after = JSON.parse(await fs.readFile(path.join(dir, "spending-owner.lockfile.json"), "utf8"));
        assert.notEqual(after.instance, before.instance);
        assert.equal(after.pid, next.pid);
        await fs.writeFile(path.join(dir, "spending-owner.lockfile.json"), JSON.stringify(before));
        const lost = message(next);
        next.send("check-loss");
        assert.equal(await lost, "disabled");
    } finally {
        for (const child of [old, next]) if (child && child.exitCode === null && child.signalCode === null) {
            const exit = once(child, "exit");
            child.kill("SIGKILL");
            await exit;
        }
    }
});

test("hosted spending requires a locking SMB mount on a supported kernel", () => {
    const mount = "12 11 0:42 / /data rw - cifs //account/share rw,vers=3.1.1";
    assert.equal(sharedMount(mount, "6.6.1"), true);
    assert.equal(sharedMount(mount, "5.4.0"), false);
    assert.equal(sharedMount(mount + ",nobrl", "6.6.1"), false);
    assert.equal(sharedMount(mount.replace("cifs", "overlay"), "6.6.1"), false);
    assert.equal(sharedMount(mount.replace("/data", "/data2"), "6.6.1"), false);
});
