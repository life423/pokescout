import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "../lib/paths.ts";
import { withFileLease } from "../lib/file-lease.ts";
import { replaceAtomic } from "../lib/atomic-json.ts";
import { syncDirectory } from "../ai/durable.ts";
import { StorageUnavailableError } from "./config.ts";
import type { TaskClaim, TaskResult, TaskState } from "./tasks.ts";

// The SQL export uses this same per-task representation. Accepted responses and
// unresolved dispatched work keep their original keys when storage changes.
export interface FileTaskRecord {
    version: 1; key: string; type: string; inputHash: string; state: TaskState; result: unknown | null;
    leaseOwner: string | null; leaseUntil: string | null; createdAt: string; updatedAt: string;
    model?: string | null; promptVersion?: string | null;
}
const states: TaskState[] = ["RUNNING", "PENDING", "DISPATCHED", "UNKNOWN", "COMPLETED", "CANCELLED", "FAILED"];
const validDate = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const failure = (message: string, cause?: unknown) => new StorageUnavailableError(message, { cause });

export function createFileTaskRepository(directory = path.join(DATA_DIR, "ai-dispatch-tasks"), now = () => Date.now()) {
    function filename(key: string) {
        if (typeof key !== "string" || !key.length || key.length > 32_000) throw failure("The saved AI task identity is invalid.");
        return path.join(directory, `${createHash("sha256").update(key).digest("hex")}.json`);
    }
    async function read(key: string): Promise<FileTaskRecord | null> {
        let body: string;
        try { body = await fs.readFile(filename(key), "utf8"); }
        catch (cause) { if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null; throw failure("Saved AI task evidence could not be read; no replacement request is authorized.", cause); }
        let row: FileTaskRecord;
        try { row = JSON.parse(body); } catch (cause) { throw failure("Saved AI task evidence is invalid; it was retained.", cause); }
        if (!row || row.version !== 1 || row.key !== key || typeof row.type !== "string" || !row.type || row.type.length > 64 ||
            !/^[a-f0-9]{64}$/i.test(row.inputHash) || !states.includes(row.state) || !Object.hasOwn(row, "result") ||
            !(row.leaseOwner === null || typeof row.leaseOwner === "string" && row.leaseOwner.length > 0 && row.leaseOwner.length <= 128) ||
            !(row.leaseUntil === null || validDate(row.leaseUntil)) || !validDate(row.createdAt) || !validDate(row.updatedAt))
            throw failure("Saved AI task evidence has an invalid identity or state; it was retained.");
        return row;
    }
    const snapshot = (row: FileTaskRecord): TaskResult => ({ state: row.state, result: row.result, leaseUntil: row.leaseUntil });
    async function persist(row: FileTaskRecord) {
        const file = filename(row.key), temporary = `${file}.${randomUUID()}.tmp`;
        let handle;
        try {
            await fs.mkdir(directory, { recursive: true });
            handle = await fs.open(temporary, "wx", 0o600);
            await handle.writeFile(JSON.stringify(row), "utf8"); await handle.sync(); await handle.close(); handle = undefined;
            await replaceAtomic(temporary, file); await syncDirectory(directory);
        } catch (cause) { throw failure("The AI task could not be durably saved; its previous evidence was retained.", cause); }
        finally { await handle?.close().catch(() => {}); await fs.rm(temporary, { force: true }).catch(() => {}); }
    }
    const locked = <T>(key: string, run: () => Promise<T>) => withFileLease(filename(key), run, {
        timeoutError: () => failure("The AI task is already being updated; no duplicate request was authorized."),
    });
    async function update(key: string, owner: string, mutate: (row: FileTaskRecord) => boolean, required = false) {
        return locked(key, async () => {
            const row = await read(key);
            if (!row || row.leaseOwner !== owner || !mutate(row)) {
                if (required) throw failure("The AI task is no longer owned under its original claim.");
                return;
            }
            row.updatedAt = new Date(now()).toISOString(); await persist(row);
        });
    }
    return {
        async claimTask(claim: TaskClaim): Promise<TaskResult & { claimed: boolean }> {
            const leaseMs = claim.leaseMs ?? 120_000;
            if (!/^[a-f0-9]{64}$/i.test(claim.inputHash) || !claim.type || claim.type.length > 64 ||
                !claim.ownerId || claim.ownerId.length > 128 || claim.model && claim.model.length > 128 || claim.promptVersion && claim.promptVersion.length > 128 ||
                !Number.isSafeInteger(leaseMs) || leaseMs < 1000 || leaseMs > 900_000)
                throw failure("The AI task claim is invalid.");
            return locked(claim.key, async () => {
                let row = await read(claim.key);
                if (row && (row.inputHash !== claim.inputHash || row.type !== claim.type)) throw failure("The saved AI task identity changed; no replacement request was authorized.");
                const at = now(), stamp = new Date(at).toISOString();
                const claimed = !row || row.state === "PENDING" && row.leaseUntil === null ||
                    ["PENDING", "RUNNING"].includes(row.state) && row.leaseUntil !== null && Date.parse(row.leaseUntil) <= at;
                if (claimed) {
                    row = { version: 1, key: claim.key, type: claim.type, inputHash: claim.inputHash, state: "RUNNING", result: row?.result ?? null,
                        leaseOwner: claim.ownerId, leaseUntil: new Date(at + leaseMs).toISOString(), createdAt: row?.createdAt ?? stamp, updatedAt: stamp,
                        model: claim.model ?? row?.model ?? null, promptVersion: claim.promptVersion ?? row?.promptVersion ?? null };
                    await persist(row);
                }
                return { ...snapshot(row!), claimed };
            });
        },
        async readTask(key: string): Promise<TaskResult | null> { const row = await read(key); return row ? snapshot(row) : null; },
        async markTaskDispatched(key: string, owner: string) {
            await update(key, owner, row => {
                if (row.state !== "RUNNING" || row.leaseUntil === null || Date.parse(row.leaseUntil) <= now()) return false;
                row.state = "DISPATCHED"; return true;
            }, true);
        },
        async completeTask(key: string, owner: string, result: unknown) {
            if (result === undefined) throw failure("The accepted AI task result is not serializable.");
            await update(key, owner, row => {
                if (!["RUNNING", "DISPATCHED", "UNKNOWN"].includes(row.state)) return false;
                row.state = "COMPLETED"; row.result = result; return true;
            }, true);
        },
        async markTaskUnknown(key: string, owner: string) {
            await update(key, owner, row => { if (row.state !== "DISPATCHED") return false; row.state = "UNKNOWN"; return true; });
        },
        async deferRateLimitedTask(key: string, owner: string, delayMs: number) {
            if (!Number.isSafeInteger(delayMs) || delayMs < 1 || delayMs > 2_147_483_647) throw failure("The AI task retry delay is invalid.");
            await update(key, owner, row => {
                if (row.type !== "AI_GENERATION" || row.state !== "DISPATCHED") return false;
                row.state = "PENDING"; row.leaseOwner = null; row.leaseUntil = new Date(now() + delayMs).toISOString(); return true;
            }, true);
        },
        async releaseTask(key: string, owner: string) {
            await update(key, owner, row => {
                if (row.state !== "RUNNING") return false;
                row.state = "PENDING"; row.leaseOwner = null; row.leaseUntil = null; return true;
            });
        },
    };
}
