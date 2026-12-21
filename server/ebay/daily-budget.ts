import { requireSpendingLeaseAsync } from "../lib/spending-lease.ts";
import { readDataFile } from "../storage/data-file.ts";
import { DATA_DIR } from "../lib/paths.ts";
import { setTimeout as delay } from "node:timers/promises";
import { shouldPaceBrowse, type ProviderUsageSnapshot } from "../../shared/provider-usage.ts";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { createLimiter } from "../lib/concurrency.ts";
import { withFileLease } from "../lib/file-lease.ts";
import type { EbayUsage } from "../../shared/types.ts";

export class EbayBudgetError extends Error {
    constructor(message: string, readonly reason: "QUOTA" | "ACCOUNTING" = "ACCOUNTING") { super(message); }
    get code() { return this.reason === "QUOTA" ? "EBAY_DAILY_BUDGET" as const : "EBAY_BUDGET_ACCOUNTING" as const; }
}

export function ebayBudgetFailure(error: unknown): EbayBudgetError | null {
    const visited = new Set<Error>();
    while (error instanceof Error && !visited.has(error)) {
        if (error instanceof EbayBudgetError) return error;
        visited.add(error);
        error = error.cause;
    }
    return null;
}

interface Ledger { used: number; limit: number; resetAt: number; verified?: boolean }
export type BrowseBucket = "buy.browse" | "buy.browse.item.bulk";
export const dailyBrowseReserve = (limit: number) => Math.ceil(limit * .1);
const DEFAULT_DAILY_LIMIT = 5000;
/** eBay's daily Browse window resets at 08:00 UTC (2 AM Central in winter). */
export function nextEbayReset(at: number): number {
    const reset = new Date(at);
    reset.setUTCHours(8, 0, 0, 0);
    if (reset.getTime() <= at) reset.setUTCDate(reset.getUTCDate() + 1);
    return reset.getTime();
}
interface ReservationOptions { consume?: boolean; signal?: AbortSignal; bucket?: BrowseBucket }

// Local app instances using the same eBay account share the daily ledger.
export function createDailyBrowseBudget({ file, legacyFile, now = Date.now, requireBaseline = false }: { file: string; legacyFile?: string; now?: () => number; requireBaseline?: boolean }) {
    const serial = createLimiter(1);
    return (snapshot: EbayUsage | null, { consume = true, signal }: ReservationOptions = {}): Promise<EbayUsage> => serial(async () => {
        await requireSpendingLeaseAsync();
        try {
            return await withFileLease(file, async () => {
                const at = now();
                if (snapshot && (!Number.isSafeInteger(snapshot.limit) || snapshot.limit <= 0 || !Number.isSafeInteger(snapshot.used) || snapshot.used < 0 ||
                    !Number.isSafeInteger(snapshot.remaining) || snapshot.remaining < 0 || snapshot.remaining > snapshot.limit)) {
                    throw new EbayBudgetError("eBay's quota response is invalid. No request was sent.");
                }
                const read = (source: string): Promise<Ledger | null | undefined> => readDataFile(source, "utf8").then(JSON.parse).catch(error => {
                    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
                    throw new EbayBudgetError("eBay quota accounting could not be read. No request was sent.");
                });
                // Upgrade a local installation without granting another day's calls.
                // Only the durable ledger is ever written, under its own lock.
                const saved = await read(file);
                const previous = saved === undefined && legacyFile ? await read(legacyFile) : saved;
                if (previous !== undefined && (!previous || !Number.isSafeInteger(previous.used) || previous.used < 0 || !Number.isSafeInteger(previous.limit) ||
                    previous.limit <= 0 || !Number.isFinite(previous.resetAt))) {
                    throw new EbayBudgetError("eBay quota accounting is invalid. No request was sent.");
                }
                const remoteReset = Date.parse(snapshot?.resetsAt ?? "");
                const observed = Number.isFinite(remoteReset) && remoteReset > at ? snapshot : null;
                const current = previous && previous.resetAt > at ? previous : null;
                // The first container rollout cannot inherit the previous temporary ledger.
                if (requireBaseline && !previous && !observed) throw new EbayBudgetError(
                    "Waiting for the initial quota report from eBay. No request was sent.");
                // Without a current Analytics report (an outage after the daily
                // reset, a new ledger, or a legacy rolling deadline), assume eBay's
                // next 08:00 UTC reset and the last known limit. Counted calls are
                // kept, and the next report reconciles upward and verifies.
                const assumed = !observed && current?.verified !== true;
                const limit = observed?.limit ?? current?.limit ?? previous?.limit ?? DEFAULT_DAILY_LIMIT;
                const used = Math.max(current?.used ?? 0, observed ? Math.max(observed.used, observed.limit - observed.remaining) : 0);
                const resetAt = observed ? remoteReset : assumed ? nextEbayReset(at) : current!.resetAt;
                const reserve = dailyBrowseReserve(limit);
                // Every Browse request, including auction checks, stops at the last 10%.
                const resumes = new Date(resetAt).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
                if (consume && limit - used <= reserve) throw new EbayBudgetError(
                    `Today's eBay search limit is used up. New searches can start again around ${resumes}.`, "QUOTA");
                signal?.throwIfAborted();
                const ledger = { limit, used: used + (consume ? 1 : 0), resetAt, verified: !assumed };
                await writeJsonAtomic(file, ledger);
                const remaining = Math.max(0, limit - ledger.used);
                return { limit, used: ledger.used, remaining, resetsAt: new Date(resetAt).toISOString(), braking: remaining <= reserve };
            }, { signal, timeoutError: () => new EbayBudgetError("eBay quota accounting is busy. No request was sent; retry shortly.") });
        } catch (error) {
            signal?.throwIfAborted();
            if (error instanceof EbayBudgetError) throw error;
            throw new EbayBudgetError("eBay quota accounting could not be saved. No request was sent.");
        }
    });
}

// Reserve a dispatch time only when this account is using quota quickly or running low.
export async function paceBrowse(file: string, usage: ProviderUsageSnapshot, signal?: AbortSignal,
    now = Date.now, wait = (ms: number) => delay(ms, undefined, { signal })) {
    while (shouldPaceBrowse(usage) && usage.remaining > dailyBrowseReserve(usage.limit)) {
        signal?.throwIfAborted();
        const at = now(), reset = Date.parse(usage.resetsAt);
        if (reset <= at || at - Date.parse(usage.observedAt) >= 15 * 60_000) return;
        // Spread the spendable requests over the rest of the quota period.
        const interval = Math.max(6000, Math.ceil((reset - at) / (usage.remaining - dailyBrowseReserve(usage.limit))));
        const pause = await withFileLease(file, async () => {
            const clock = now();
            const prior = await readDataFile(file, "utf8").then(JSON.parse).catch(error => {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
                return null;
            });
            const remaining = prior?.reset === reset ? prior.last + interval - clock : 0;
            if (remaining > 0) return remaining;
            await writeJsonAtomic(file, { reset, last: clock });
            return 0;
        }, { signal, timeoutError: () => new EbayBudgetError("The shared eBay request queue is busy.") });
        if (!pause) return;
        await wait(Math.min(pause, Math.max(1, Date.parse(usage.observedAt) + 15 * 60_000 - now())));
    }
}

export function dailyAccountKey() {
    return createHash("sha256").update(process.env.EBAY_CLIENT_ID?.trim() ?? "missing").digest("hex");
}

function quotaFile(account: string, extension: string) {
    return path.join(DATA_DIR, "ebay-daily-budget", account + extension);
}

export function paceCurrentBrowse(usage: ProviderUsageSnapshot, signal?: AbortSignal) {
    return paceBrowse(quotaFile(dailyAccountKey(), ".pace"), usage, signal);
}

const accounts = new Map<string, ReturnType<typeof createDailyBrowseBudget>>();
export function reserveDailyBrowseCall(snapshot: EbayUsage | null, options?: ReservationOptions) {
    const account = dailyAccountKey();
    const extension = options?.bucket === "buy.browse.item.bulk" ? ".bulk.json" : ".json";
    let reserve = accounts.get(account + extension);
    if (!reserve) {
        const requireBaseline = !!process.env.CONTAINER_APP_NAME || process.env.POKESCOUT_REQUIRE_SHARED_SPENDING === "1" ||
            process.env.POKESCOUT_DURABLE_BROWSE === "1";
        reserve = createDailyBrowseBudget({ file: quotaFile(account, extension), requireBaseline,
            legacyFile: requireBaseline || process.env.POKEMON_FLIPPER_STORAGE === "azure-sql" ? undefined
                : path.join(os.tmpdir(), "pokemon-flipper-ebay-quota", account + extension) });
        accounts.set(account + extension, reserve);
    }
    return reserve(snapshot, options);
}
