import { sqlDocument, withDocumentLock } from "../storage/documents.ts";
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

function processGone(pid: number): boolean {
    try { process.kill(pid, 0); return false; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}

function staleLock(content: string): boolean {
    let owner: { pid?: unknown; host?: unknown } | null = null;
    try { owner = JSON.parse(content); } catch { return false; }
    return !!owner && Number.isSafeInteger(owner.pid) && (owner.pid as number) > 0 && owner.host === os.hostname() &&
        processGone(owner.pid as number);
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
        console.error(`Recovered a stale lock left by a stopped process: ${path.basename(lock)}`);
        return true;
    } catch { return false; }
    finally { await fs.unlink(breaker).catch(() => {}); }
}

export async function withFileLease<T>(file: string, run: () => Promise<T>, options: {
    timeoutError: () => Error;
    signal?: AbortSignal;
}): Promise<T> {
    if (sqlDocument(file)) return withDocumentLock(file, run, options.signal);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const lock = `${file}.lock`, deadline = Date.now() + 10_000;
    const owner = JSON.stringify({ nonce: randomUUID(), pid: process.pid, host: os.hostname() });
    let checkedStale = 0;
    for (;;) {
        options.signal?.throwIfAborted();
        try { await fs.writeFile(lock, owner, { flag: "wx" }); break; }
        catch (error) {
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
