import { marketAuditFields } from "../value/market-calibration.ts";
import { replayMode } from "../lib/dev-replay.ts";
import { aiSpending } from "../ai/spending.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { browseSearchAllowance } from "../ebay/search-budget.ts";
import { createLimiter } from "../lib/concurrency.ts";
import { startDatabase } from "./index.ts";
import { getPool } from "./pool.ts";
import { dbSettings } from "./config.ts";
import { decision, digest, observe, printing, sellerKey, type Observation } from "./observations.ts";
import type { CardSearchRequest, CardSearchResponse } from "../../shared/card-search.ts";
import type { DealEvaluation } from "../../shared/deals.ts";
import type { SearchRunEvent, ReviewEntry } from "../../shared/search-pipeline.ts";

export const droppedFinalists = new WeakMap<DealEvaluation, string[]>();
export interface RunMetrics {
    timing?: unknown; slots?: Record<string, number>; skipped?: string[]; timedOut?: boolean; limited?: boolean;
}
// Request at admission, never at completion. SQL assigns the same ordering
// across hosts even when their clocks differ. Do not block search or spending.
const allocateInOrder = createLimiter(1);
let allocating = 0;
export async function beginAudit(): Promise<number> {
    if (allocating >= 32) return 0;
    allocating++;
    try {
        const settings = dbSettings();
        if (!settings || replayMode() !== "off") return 0;
        return await allocateInOrder(async () => {
            if (!await startDatabase()) return 0;
            const pool = await getPool(settings);
            const result = await pool.request().query("SELECT NEXT VALUE FOR dbo.search_revision AS revision");
            const revision = Number(result.recordset[0]?.revision);
            return Number.isSafeInteger(revision) && revision > 0 ? revision : 0;
        });
    } catch { return 0; }
    finally { allocating--; }
}

export interface AuctionAudit {
    revision?: Promise<number>;
    searchId: string; startedAt: number; kind: "auction"; shown: number;
    status: "interrupted" | "complete" | "limited" | "error" | "stopped"; reason?: string;
}
type AuditRun = AuctionAudit | {
    revision?: Promise<number>; replaySource?: unknown; startedAt: number; searchId: string; events: SearchRunEvent[]; criteria?: CardSearchRequest;
    metrics: RunMetrics; data?: CardSearchResponse; reviews: Record<string, ReviewEntry>;
};
export async function usage(searchId: string, summary = aiSpending.summary, allowance = browseSearchAllowance) {
    const [ai, ebay] = await Promise.all([
        summary(searchId).catch(() => null),
        withProviderContext({ searchId, watchBudgetId: undefined }, async () => allowance()).catch(() => null),
    ]);
    return { ...(ai?.attempts !== undefined && { attempts: ai.attempts }),
        costUsd: ai?.settledUsd ?? null, pendingUsd: ai?.heldUsd ?? null, ebayCalls: ebay?.used ?? null };
}
// Bound outstanding ledger reads separately from the existing batched SQL queue.
const maxReads = 32;
export function createSearchAudit(read = usage, write: (project: () => Observation[]) => void = observe) {
    const latest = new Map<string, AuditRun>();
    // Keep only IDs and start times after completion, never the inventories.
    const recent = new Map<string, number>();
    let active = 0;
    return async (run: AuditRun) => {
        if ("replaySource" in run && run.replaySource) return;
        const id = run.searchId;
        if (run.startedAt < (latest.get(id)?.startedAt ?? recent.get(id) ?? -Infinity)) return;
        recent.delete(id);
        recent.set(id, run.startedAt);
        if (recent.size > 8192) recent.delete(recent.keys().next().value!);
        if (active >= maxReads) {
            latest.delete(id);
            const elapsedMs = Math.round(performance.now() - run.startedAt);
            write(() => projectRun(run, elapsedMs, 0, { costUsd: null, pendingUsd: null, ebayCalls: null }));
            return;
        }
        latest.set(id, run);
        active++;
        try {
            const elapsedMs = Math.round(performance.now() - run.startedAt);
            const [counts, revision] = await Promise.all([read(id), run.revision ?? 0]);
            // The ledger is cumulative across continuations. Only enqueue the newest
            // snapshot. The single SQL writer preserves enqueue order, including ties.
            if (latest.get(id) === run) write(() => projectRun(run, elapsedMs, revision, counts));
        } finally {
            active--;
            if (latest.get(id) === run) latest.delete(id);
        }
    };
}

function projectRun(run: AuditRun, elapsedMs: number, revision: number, counts: Awaited<ReturnType<typeof usage>>) {
    if ("kind" in run) {
        const { searchId, status, reason, shown } = run;
        // Value work may outlive an early Browse failure. This is a point-in-time
        // ledger snapshot, never a projection of what open holds will cost.
        return [{ table: "search_runs" as const, key: digest(searchId), search: searchId, data: {
            kind: "auction", revision, elapsedMs, status, reason: reason ?? status, shown, picks: 0, ...counts,
            usageProvisional: status !== "complete" || counts.pendingUsd !== 0 || counts.ebayCalls === null,
        } }];
    }
    const { searchId: search, data, metrics, criteria, reviews } = run;
    const last = run.events.at(-1);
    const outcome = last?.type === "outcome" ? last.outcome : undefined;
    const evaluation = outcome?.evaluation;
    const picks = evaluation?.recommendations ?? [];
    const dropped = evaluation && droppedFinalists.get(evaluation);
    const status = outcome?.status ?? last?.type ?? "interrupted";
    const skipped = new Set(metrics.skipped);
    const key = digest(search);
    const resolved = run.events.findLast(e => e.type === "resolved");
    const card = resolved?.type === "resolved" ? resolved.group.card : reviews[picks[0]?.listingId ?? ""]?.result?.identifiedCard;
    const list = new Map([...(data?.verified ?? []), ...(data?.candidates ?? [])].map(row => [row.id, row]));
    const rows: Observation[] = [{ table: "search_runs", key, search, data: {
        revision, usageProvisional: counts.pendingUsd !== 0 || counts.ebayCalls === null,
        query: data?.query ?? criteria?.name, printing: { ...printing(criteria), catalogId: card?.catalogId },
        grader: criteria?.grader, grade: criteria?.grade, host: process.env.CONTAINER_APP_NAME ? "hosted" : "local",
        build: outcome?.build ?? process.env.POKESCOUT_VERSION, elapsedMs, status, ...counts, picks: picks.length,
        reason: metrics.limited ? "limit" : metrics.timedOut ? "timeout" : data?.partialReason ?? status,
        scanned: data?.searched, reviewed: Object.values(reviews).filter(e => e.result).length,
        conditionChecks: Object.values(reviews).filter(e => e.result?.reviewStage === "condition").length,
        ...(criteria?.grader === "raw" && picks.length && evaluation ? marketAuditFields(evaluation) : {}),
        timing: metrics.timing, slots: metrics.slots } }];
    // No durable offer detail, even for currently active picks. A retry replaces
    // the same ordinal without deriving its key from a marketplace identifier.
    for (const [index, pick] of picks.entries()) {
        if (!pick.listingId) continue;
        const report = reviews[pick.listingId]?.result;
        const at = Date.parse(evaluation?.checkedAt ?? data?.checkedAt ?? "");
        rows.push({ table: "search_decisions", key: digest(JSON.stringify(["pick", search, index])),
            data: { catalogId: report?.identifiedCard?.catalogId ?? null, grade: report?.conditionAssessment?.grade ?? null,
                pickFound: true, date: new Date(Number.isFinite(at) ? at : Date.now()).toISOString().slice(0, 10) } });
    }
    let ordinal = 0;
    for (const [item, listing] of list) {
        if (picks.some(p => p.listingId === item)) continue;
        const report = reviews[item]?.result;
        const seller = sellerKey(listing.seller);
        if (!seller) continue;
        const skip = skipped.has(item) ? "ceiling" : reviews[item]?.screened ? "screened" : reviews[item]?.error ? "review-error" :
            !report && metrics.timedOut ? "timeout" : !report && metrics.limited ? "budget" : undefined;
        const assessment = report?.conditionAssessment;
        rows.push({ table: "search_decisions", key: digest(JSON.stringify(["decision", search, ordinal++])), search, seller, data: {
            revision, run: key, rank: null, reason: decision(report, dropped?.includes(item) ?? false, skip),
            grade: assessment?.grade, cgcGrade: assessment?.cgcGrade, condition: assessment?.condition } });
    }
    return rows;
}

const audit = createSearchAudit();
export async function auditSearch(run: AuditRun) {
    if (dbSettings() && replayMode() === "off") await audit(run);
}

type GradeSummary = Pick<Awaited<ReturnType<typeof aiSpending.summary>>, "attempts" | "unsettledAttempts" | "settledUsd">;
export function createGradeAudit(read: (id: string) => Promise<GradeSummary & { heldUsd?: number }>, write: (project: () => Observation) => void) {
    let active = 0;
    return async (row: Observation) => {
        if (!row.data.reused && row.search && active < maxReads) {
            active++;
            try {
                const summary = await read(row.search);
                row.data.attempts = summary.attempts;
                row.data.pendingUsd = summary.heldUsd ?? null;
                row.data.bookedUsd = summary.settledUsd;
                if (summary.attempts > 0 && summary.unsettledAttempts === 0) row.data.costUsd = summary.settledUsd;
            } catch { /* Leave the cost unknown. */ }
            finally { active--; }
        }
        write(() => row);
    };
}

const recordGrade = createGradeAudit(aiSpending.summary, observe);
export function auditGrade(project: () => Observation) {
    try {
        // Hash photos before yielding. Only the projected row goes to the writer.
        if (dbSettings()) void recordGrade(project()).catch(() => {});
    } catch { /* Optional analytics must never affect a delivered grade. */ }
}
