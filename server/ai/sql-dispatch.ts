import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DATA_DIR } from "../lib/paths.ts";
import { syncDirectory } from "./durable.ts";
import { getSqlRepositories, storageBackend, StorageUnavailableError, localOwner } from "../storage/index.ts";
import type { TaskClaim, TaskResult } from "../storage/tasks.ts";
import { createFileTaskRepository } from "../storage/file-tasks.ts";
import { readDataFile } from "../storage/data-file.ts";
import { sqlDocument, deleteDocument } from "../storage/documents.ts";
import { AiSpendingError } from "./spending.ts";
import { aiRateLimitDelayMs, isAiCreditFailure } from "./errors.ts";

interface DispatchRepository {
    claimTask(claim: TaskClaim): Promise<TaskResult & { claimed: boolean }>;
    readTask(key: string): Promise<TaskResult | null>;
    markTaskDispatched(key: string, owner: string): Promise<void>;
    completeTask(key: string, owner: string, result: unknown): Promise<void>;
    markTaskUnknown(key: string, owner: string): Promise<void>;
    deferRateLimitedTask(key: string, owner: string, delayMs: number): Promise<void>;
    releaseTask(key: string, owner: string): Promise<void>;
}
interface SavedResponse {
    version: 1; requestHash: string; status: number;
    headers: [string, string][]; body: string;
}
interface Recovery { key: string; owner: string; response: SavedResponse }
interface Options {
    enabled?: () => boolean;
    repository?: () => Promise<DispatchRepository>;
    recoveryDirectory?: string;
    scope?: () => string;
    pollMs?: number;
    waitMs?: number;
}
const SAFE_HEADERS = new Set(["content-type", "x-request-id", "openai-version", "openai-processing-ms"]);
function savedResponse(value: unknown, hash: string): SavedResponse {
    const entry = value as SavedResponse | null;
    if (!entry || entry.version !== 1 || entry.requestHash !== hash || !Number.isInteger(entry.status) || entry.status < 200 || entry.status >= 300 ||
        !Array.isArray(entry.headers) || entry.headers.some(pair => !Array.isArray(pair) || pair.length !== 2 || pair.some(item => typeof item !== "string") || !SAFE_HEADERS.has(pair[0])) || typeof entry.body !== "string") {
        throw new StorageUnavailableError("Saved AI response evidence is invalid. No replacement AI request was authorized.");
    }
    try { const result = JSON.parse(entry.body); if (!result || result.status !== "completed") throw new Error(); }
    catch (cause) { throw new StorageUnavailableError("Saved AI response evidence is unreadable. No replacement AI request was authorized.", { cause }); }
    return entry;
}
const replay = (entry: SavedResponse) => new Response(entry.body, { status: entry.status, headers: [...entry.headers, ["x-pokemon-flipper-reused", "true"]] });
// A held outcome belongs to one listing's evidence. It must not stop other listings.
const unknownOutcome = () => new AiSpendingError("AI_EVIDENCE_HELD", "A previous AI request for this evidence has an unresolved outcome. Its claim and spending hold were kept; no duplicate request was sent.", { scope: "listing" });
interface ProviderReply {
    status?: unknown;
    id?: unknown;
    model?: unknown;
    service_tier?: unknown;
    output?: unknown;
    usage?: unknown;
    error?: { code?: unknown; type?: unknown };
}
// Metering, SQL checkpointing and the SDK must all see the same reply. Read
// the provider stream once, including on file storage and on HTTP errors.
async function captureReply(response: Response) {
    const text = await response.text();
    let result: ProviderReply | null = null;
    try { result = JSON.parse(text); } catch { /* The SDK also handles non-JSON provider errors. */ }
    const headers = new Headers(response.headers);
    headers.delete("content-encoding");
    headers.delete("content-length");
    const reply = new Response(response.body === null ? null : text, { status: response.status, statusText: response.statusText, headers });
    return { reply, text, result };
}
const RATE_LIMIT_CODES = ["rate_limit_exceeded", "rate_limit_error"];
function rejectedByRateLimit(response: Response, result: ProviderReply | null): boolean {
    if (response.status !== 429 || !result?.error || result.id != null || result.status != null || result.output != null || result.usage != null) return false;
    return [result.error.code, result.error.type].some(code => typeof code === "string" && RATE_LIMIT_CODES.includes(code)) || isAiCreditFailure(result);
}
async function saveRecovery(file: string, value: Recovery) {
    // Emergency copies survive a failure to checkpoint the primary task record.
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    let handle;
    try {
        handle = await fs.open(temporary, "wx", 0o600);
        await handle.writeFile(JSON.stringify(value), "utf8"); await handle.sync();
        await handle.close(); handle = undefined;
        await fs.rename(temporary, file);
        await syncDirectory(path.dirname(file));
    } finally { await handle?.close().catch(() => {}); await fs.rm(temporary, { force: true }).catch(() => {}); }
}
async function readRecovery(file: string) {
    try { return await readDataFile(file, "utf8"); }
    catch (error) {
        // The migration may have retained a recovery record in SQL. Only a
        // confirmed miss can consult a new emergency file; outages fail closed.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !sqlDocument(file)) throw error;
        return fs.readFile(file, "utf8");
    }
}
async function removeRecovery(file: string) {
    if (sqlDocument(file)) await deleteDocument(file);
    await fs.rm(file, { force: true });
}

// Both storage backends retain the same task keys and no-repurchase rules.
// The legacy function name remains for callers; no lock spans provider work.
export function createSqlAiDispatch({ enabled = () => true,
    repository = async () => storageBackend() === "azure-sql" ? getSqlRepositories() : createFileTaskRepository(),
    recoveryDirectory = path.join(DATA_DIR, "ai-response-recovery"), scope = localOwner, pollMs = 250, waitMs = 125_000 }: Options = {}) {
    return async function dispatch(body: unknown, send: (beforeSend: () => Promise<void>) => Promise<Response>, signal?: AbortSignal,
        observe?: (response: Response, result: ProviderReply | null) => Promise<void>): Promise<Response> {
        signal?.throwIfAborted();
        const receive = async (beforeSend: () => Promise<void>) => {
            const response = await send(beforeSend);
            const captured = await captureReply(response).catch(async cause => {
                await observe?.(response, null);
                throw new StorageUnavailableError("The AI reply could not be read. Its spending reservation was kept.", { cause });
            });
            await observe?.(captured.reply, captured.result);
            return captured;
        };
        if (!enabled()) return (await receive(async () => {})).reply;
        const hash = createHash("sha256").update(JSON.stringify([scope(), body])).digest("hex");
        const key = `ai-dispatch:v1:${hash}`;
        const recoveryFile = path.join(recoveryDirectory, `${hash}.json`);
        const repos = await repository();
        // A paid response can survive a task-store outage locally. Reconciliation
        // saves that answer under its ORIGINAL claim, never buys a new one.
        let recovery: unknown;
        try { recovery = JSON.parse(await readRecovery(recoveryFile)); }
        catch (cause) { if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw new StorageUnavailableError("An accepted AI response recovery record could not be read. Its task was retained.", { cause }); }
        if (recovery !== undefined) {
            const record = recovery as Recovery | null;
            if (!record || record.key !== key || typeof record.owner !== "string") throw new StorageUnavailableError("An AI recovery record has an invalid task identity.");
            const accepted = savedResponse(record.response, hash);
            const existing = await repos.readTask(key);
            if (existing?.state === "COMPLETED") {
                const completed = savedResponse(existing.result, hash);
                if (completed.body !== accepted.body || completed.status !== accepted.status) throw new StorageUnavailableError("Accepted AI recovery evidence disagrees with the saved result. Both were kept for inspection.");
            } else await repos.completeTask(key, record.owner, accepted);
            await removeRecovery(recoveryFile);
        }
        const owner = randomUUID(), started = Date.now();
        const claimInput = { key, ownerId: owner, type: "AI_GENERATION", inputHash: hash, leaseMs: 120_000 };
        let claim = await repos.claimTask(claimInput);
        while (!claim.claimed) {
            signal?.throwIfAborted();
            if (claim.state === "COMPLETED") return replay(savedResponse(claim.result, hash));
            if (["UNKNOWN", "FAILED", "CANCELLED"].includes(claim.state)) throw unknownOutcome();
            if (Date.now() - started >= waitMs) throw new AiSpendingError("AI_EVIDENCE_HELD", "The same AI task is already running. No duplicate request was sent; its result will remain saved for reuse.", { scope: "listing" });
            await delay(pollMs, undefined, { signal });
            const current = await repos.readTask(key);
            if (!current) throw new StorageUnavailableError("The shared AI task disappeared; no replacement request was authorized.");
            const elapsed = current.leaseUntil !== null && Date.parse(current.leaseUntil) <= Date.now();
            if (current.state === "PENDING" && (current.leaseUntil === null || elapsed) || current.state === "RUNNING" && elapsed) {
                claim = await repos.claimTask(claimInput);
            } else claim = { ...current, claimed: false };
        }
        let dispatched = false;
        try {
            signal?.throwIfAborted();
            const { reply: response, text, result } = await receive(async () => {
                signal?.throwIfAborted();
                await repos.markTaskDispatched(key, owner);
                dispatched = true;
                signal?.throwIfAborted();
            });
            if (dispatched && rejectedByRateLimit(response, result)) {
                // A confirmed refusal can be retried after the provider's delay.
                // The transport still owns its accounting and no hold is refunded here.
                await repos.deferRateLimitedTask(key, owner, aiRateLimitDelayMs(response.headers));
                return response;
            }
            if (!response.ok || result?.status !== "completed") {
                await repos.markTaskUnknown(key, owner);
                return response;
            }
            const accepted: SavedResponse = { version: 1, requestHash: hash, status: response.status,
                headers: [...response.headers.entries()].filter(([name]) => SAFE_HEADERS.has(name)), body: text };
            // Save a durable recovery copy before acknowledging task completion.
            let recoverySaved = false;
            try { await saveRecovery(recoveryFile, { key, owner, response: accepted }); recoverySaved = true; }
            catch { /* The task repository may still durably accept the answer. */ }
            try { await repos.completeTask(key, owner, accepted); if (recoverySaved) await removeRecovery(recoveryFile); }
            catch {
                console.error(recoverySaved ? "An accepted AI answer is saved locally for recovery; its shared claim remains held."
                    : "An accepted AI answer could not be checkpointed. Its shared claim remains held and the answer is returned to its caller.");
            }
            return response;
        } catch (error) {
            if (dispatched) await repos.markTaskUnknown(key, owner).catch(() => {});
            else await repos.releaseTask(key, owner).catch(() => {});
            throw error;
        }
    };
}
export const sqlAiDispatch = createSqlAiDispatch();
