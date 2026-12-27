import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { DATA_DIR } from "./paths.ts";

// A process owns spending for its entire lifetime, including settlement and
// shutdown. Never unlink or replace the locked inode. A suspended owner must
// keep its lock, regardless of timestamps. Kernel exit closes the handle.
const instance = randomUUID();
const hosted = Boolean(process.env.CONTAINER_APP_NAME || process.env.POKESCOUT_REQUIRE_SHARED_SPENDING === "1");
let started = false;
type Owner = { check: () => void; checkAsync: () => Promise<void> };
let owner: Owner | undefined;
let lost = false;
let provenAt = -Infinity;
const flush = promisify(fs.fsync);
let warning = false;
const disabled = "SPENDING DISABLED: no exclusive lease on the shared data directory. No paid request authorized.";

export function sharedMount(info: string, release: string): boolean {
    const [major, minor] = release.split(".").map(Number);
    if (!(major > 5 || major === 5 && minor >= 5)) return false;
    return info.split("\n").some(line => {
        const [mount, volume] = line.split(" - ");
        return mount.split(" ")[4] === "/data" && /^(cifs|smb3) /.test(volume ?? "") &&
            !/\b(nobrl|nolock|local_lock=all|cache=loose)\b/.test(line);
    });
}

function acquire(): Owner {
    if (hosted && (DATA_DIR !== "/data" || process.platform !== "linux" || process.env.POKEMON_FLIPPER_STORAGE !== "file" ||
        !sharedMount(fs.readFileSync("/proc/self/mountinfo", "utf8"), os.release())))
        throw new Error("Expected a locking Azure Files SMB mount at /data on Linux 5.5+");
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const file = path.join(DATA_DIR, "spending-owner.lockfile");
    const identity = JSON.stringify({ instance, host: os.hostname(), pid: process.pid, started: new Date().toISOString() });
    // CIFS may deny even the holder's I/O after a helper takes flock.
    // Keep the shared lock inode stable and store identity separately.
    const marker = file + ".json";
    const verifyIdentity = () => {
        if (fs.readFileSync(marker, "utf8") !== identity) throw new Error("Spending owner changed");
    };
    const verifyIdentityAsync = async () => {
        if (await fs.promises.readFile(marker, "utf8") !== identity) throw new Error("Spending owner changed");
    };
    if (process.platform !== "linux") {
        // Local Windows/macOS only. SQLite supplies a crash-released OS lock,
        // never a ledger and never used for the hosted network volume.
        const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
        const db = new DatabaseSync(file + ".sqlite");
        try {
            db.exec("BEGIN EXCLUSIVE");
            fs.writeFileSync(marker, identity);
            const check = () => { db.exec("SELECT 1"); verifyIdentity(); };
            return { check, checkAsync: async () => { db.exec("SELECT 1"); await verifyIdentityAsync(); } };
        } catch (error) { db.close(); throw error; }
    }
    const fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_RDWR, 0o600);
    try {
        // fd 3 in the helper shares the parent's open file description.
        // Linux 5.5+ maps flock on CIFS to an SMB whole-file byte-range lock.
        const lock = spawnSync("/usr/bin/flock", ["-xn", "3"], { stdio: ["ignore", "ignore", "ignore", fd], timeout: 5000 });
        if (lock.status !== 0) throw new Error(lock.status === 1 ? "Another process owns spending" : "Cannot establish OS lock");
        const expected = fs.fstatSync(fd, { bigint: true });
        const verifyLock = () => {
            const current = fs.statSync(file, { bigint: true });
            if (current.dev !== expected.dev || current.ino !== expected.ino) throw new Error("Lease file replaced");
            if (!hosted) return;
            fs.fsyncSync(fd);
            // Require an actual byte-range conflict on an independently opened
            // handle. Permission errors opening the path are not proof of a lock.
            const probe = fs.openSync(file, "r");
            try {
                try { fs.readSync(probe, Buffer.alloc(1), 0, 1, 0); }
                catch (error) {
                    if ((error as NodeJS.ErrnoException).code === "EACCES") return;
                    throw error;
                }
                throw new Error("The SMB mount did not enforce the spending lock");
            } finally { fs.closeSync(probe); }
        };
        verifyLock();
        fs.writeFileSync(marker, identity, { flush: true, mode: 0o600 });
        const verify = () => { verifyLock(); verifyIdentity(); };
        verify();
        // The same fresh inode, flush, independent handle and marker checks as
        // above. A slow SMB round trip must not stall every worker's event loop.
        // Every check must pass. Only the flush has to come before the probe, so the rest run beside them.
        const verifyInode = async () => {
            const current = await fs.promises.stat(file, { bigint: true });
            if (current.dev !== expected.dev || current.ino !== expected.ino) throw new Error("Lease file replaced");
        };
        const verifyHeld = async () => {
            if (hosted) {
                await flush(fd);
                const probe = await fs.promises.open(file, "r");
                try {
                    let blocked = false;
                    try { await probe.read(Buffer.alloc(1), 0, 1, 0); }
                    catch (error) {
                        if ((error as NodeJS.ErrnoException).code !== "EACCES") throw error;
                        blocked = true;
                    }
                    if (!blocked) throw new Error("The SMB mount did not enforce the spending lock");
                } finally { await probe.close(); }
            }
        };
        const checkAsync = async () => { await Promise.all([verifyInode(), verifyHeld(), verifyIdentityAsync()]); };
        return { check: verify, checkAsync };
    } catch (error) { fs.closeSync(fd); throw error; }
}

function attempt() {
    try {
        owner = acquire();
        if (warning) console.info("Exclusive spending lease acquired. Provider calls enabled.");
        return true;
    } catch (error) {
        if (!warning) console.error(disabled, (error as NodeJS.ErrnoException).code ?? (error as Error).message);
        warning = true;
        return false;
    }
}

export function startSpendingLease(): boolean {
    if (started) return !!owner;
    started = true;
    if (attempt()) return true;
    // Keep health and cached results available during a single-mode rollout.
    const retry = setInterval(() => { if (attempt()) clearInterval(retry); }, 2000);
    retry.unref();
    return false;
}

/** While an update replaces the app, the old copy keeps the lease until it has finished its own work, usually for up to
 * a minute. A request that arrives in between waits here instead of failing. This authorizes nothing: every paid call
 * still proves ownership itself, and a lease that was lost never comes back, so it isn't waited for. */
export async function spendingLeaseSettled({ timeoutMs = 90_000, signal }: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (started && !owner && !lost && !signal?.aborted && Date.now() < deadline)
        await new Promise(resolve => setTimeout(resolve, 250));
}

export class SpendingLeaseError extends Error {
    constructor() { super(disabled); this.name = "SpendingLeaseError"; }
}

export function requireSpendingLease(): void {
    // Standalone local ledger tools still use the per-document locks.
    if (!started && !hosted) return;
    if (!owner) throw new SpendingLeaseError();
    try { owner.check(); }
    catch { loseLease(); }
}

export async function requireSpendingLeaseAsync(): Promise<void> {
    if (!started && !hosted) return;
    const current = owner;
    if (!current) throw new SpendingLeaseError();
    const asked = performance.now();
    try { await current.checkAsync(); }
    catch { loseLease(); }
    // A concurrent probe can invalidate this owner while awaiting the share.
    if (current !== owner) throw new SpendingLeaseError();
    provenAt = Math.max(provenAt, asked);
}

let proving: Promise<void> | undefined;
/** For requests that cost nothing and use no allowance, such as a listing's photos: goes by a proof up to ten seconds
 * old. Every proof is several trips to network storage, and one search downloads hundreds of photos. */
export async function requireRecentSpendingLease(): Promise<void> {
    if (owner && performance.now() - provenAt < 10_000) return;
    await (proving ??= requireSpendingLeaseAsync().finally(() => { proving = undefined; }));
}

function loseLease(): never {
    // Do not reacquire after losing ownership while operations may be in flight.
    if (owner) console.error(disabled, "Lease lost. Restart required.");
    owner = undefined;
    lost = true;
    throw new SpendingLeaseError();
}
