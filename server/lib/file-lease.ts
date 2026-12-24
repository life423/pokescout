import { sqlDocument, withDocumentLock, withIndependentDocumentLock } from "../storage/documents.ts";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

// Windows can report access or sharing errors while another owner releases an exclusive file.
export function fileLeaseBusy(error: unknown): boolean {
    return ["EEXIST", "EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException)?.code ?? "");
}

// A lock left by a process that no longer exists can never be released.
// Owners record their PID and host; a lock from a dead PID on this machine is
// recovered. A suspended owner is still alive and keeps its lease, however old.
// A lock without an owner record (older versions, another machine) is never
// stolen: spending and quota ledgers must not be refilled on a guess.
const BREAK_STALE_MS = 60_000;

// A container restarted in place keeps its host name and gives the app the same PID again, so a
// lock left by the killed copy looks like our own. One written before this process started isn't.
const PROCESS_STARTED = Date.now() - process.uptime() * 1000;

function processGone(pid: number): boolean {
    try { process.kill(pid, 0); return false; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}

// In the cloud a replaced container never comes back, and its successor has another host name,
// so its locks would block the ledgers for good. There, POKESCOUT_LEASE_TAKEOVER_MS lets a lock
// from another host be recovered once it is that old. Leases last milliseconds; minutes is safe.
function takeoverMs(): number | null {
    const value = Number(process.env.POKESCOUT_LEASE_TAKEOVER_MS);
    return Number.isSafeInteger(value) && value >= 60_000 ? value : null;
}

function staleLock(content: string, now = Date.now()): boolean {
    let owner: { pid?: unknown; host?: unknown; at?: unknown } | null = null;
    try { owner = JSON.parse(content); } catch { return false; }
    if (!owner) return false;
    const takeover = takeoverMs();
    if (takeover !== null && owner.host !== os.hostname() && typeof owner.at === "number" && now - owner.at > takeover) return true;
    if (!Number.isSafeInteger(owner.pid) || (owner.pid as number) <= 0 || owner.host !== os.hostname()) return false;
    if (owner.pid === process.pid) return typeof owner.at === "number" && owner.at < PROCESS_STARTED - 1000;
    return processGone(owner.pid as number);
}

/** Remove `lock` only if it still holds the same stale content. A short
 * break lock keeps two waiters from both deciding and one deleting the
 * other's fresh lease. */
export async function recoverStaleLock(lock: string): Promise<boolean> {
    const content = await fs.readFile(lock, "utf8").catch(() => null);
    if (content === null || !staleLock(content)) return false;
    const breaker = `${lock}.break`;
    try { await fs.writeFile(breaker, String(process.pid), { flag: "wx" }); }
    catch (error) {
        if (!fileLeaseBusy(error)) return false;
        const stat = await fs.stat(breaker).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > BREAK_STALE_MS) await fs.unlink(breaker).catch(() => {});
        return false;
    }
    try {
        if (await fs.readFile(lock, "utf8").catch(() => null) !== content) return false;
        await fs.unlink(lock);
        console.error(`Recovered a stale lock left by a stopped process or replaced container: ${path.basename(lock)}`);
        return true;
    } catch { return false; }
    finally { await fs.unlink(breaker).catch(() => {}); }
}

export async function withFileLease<T>(file: string, run: () => Promise<T>, options: {
    timeoutError: () => Error;
    signal?: AbortSignal;
    /** The protected work commits independent transactions while this lock is held. */
    independentWork?: boolean;
}): Promise<T> {
    if (sqlDocument(file)) return (options.independentWork ? withIndependentDocumentLock : withDocumentLock)(file, run, options.signal);
    const lock = `${file}.lock`, deadline = Date.now() + 10_000;
    const owner = JSON.stringify({ nonce: randomUUID(), pid: process.pid, host: os.hostname(), at: Date.now() });
    let checkedStale = 0, madeFolder = false;
    for (;;) {
        options.signal?.throwIfAborted();
        try { await fs.writeFile(lock, owner, { flag: "wx" }); break; }
        catch (error) {
            // Only a first use needs the folder; checking for it every time is a wasted trip on network storage.
            if ((error as NodeJS.ErrnoException)?.code === "ENOENT" && !madeFolder) {
                await fs.mkdir(path.dirname(file), { recursive: true });
                madeFolder = true;
                continue;
            }
            if (!fileLeaseBusy(error)) throw error;
            // Check ownership at most every half second while waiting.
            if (Date.now() - checkedStale >= 500) {
                checkedStale = Date.now();
                if (await recoverStaleLock(lock)) continue;
            }
            if (Date.now() >= deadline) throw options.timeoutError();
            await new Promise(resolve => setTimeout(resolve, 10));
        }
    }
    try { options.signal?.throwIfAborted(); return await run(); }
    finally { if (await fs.readFile(lock, "utf8").catch(() => "") === owner) await fs.unlink(lock).catch(() => {}); }
}
