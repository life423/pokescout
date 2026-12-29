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
import { roundUsd, type SearchSpend, type SearchTiming } from "../lib/search-timing.ts";
import type { DealEvaluation } from "../../shared/deals.ts";
import type { GradeStep } from "../search/grade-need.ts";
import type { SearchRunEvent, ReviewEntry } from "../../shared/search-pipeline.ts";

export const droppedFinalists = new WeakMap<DealEvaluation, string[]>();
/** Each time copies were compared: what was sent, in that order, and the order the AI gave. */
export interface SentComparison { copies: { id: string; total: number | null; psa: number; cgc: number | null; contextOnly?: boolean }[]; order: string[] }
export const sentComparisons = new WeakMap<DealEvaluation, SentComparison[]>();
export interface RunMetrics {
    timing?: SearchTiming; spend?: SearchSpend; slots?: Record<string, number>; skipped?: string[]; lookedUp?: string[]; timedOut?: boolean; limited?: boolean;
    gradeSteps?: Map<string, GradeStep>;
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

/** Times become milliseconds from the search's start. A copy graded before the search was continued has times below zero. */
function gradingRow({ ready, start, end, skip, delivery, ...step }: GradeStep, startedAt: number) {
    const since = (time?: number) => time === undefined ? undefined : Math.round(time - startedAt);
    return { ready: since(ready), start: since(start), end: since(end), ...step, ...(skip && { skip: { ...skip, at: since(skip.at) } }),
        ...(delivery && { delivery: { ...delivery, ready: since(delivery.ready), start: since(delivery.start), end: since(delivery.end) } }) };
}
/** One copy's place in each comparison, counted from 1. The ids stay in the copies' own rows, which go when their seller's data does. */
function comparedRow(item: string, sent: SentComparison[]) {
    const rounds = sent.flatMap(({ copies, order }, round) => copies.flatMap(({ id, ...copy }, i) => id === item
        ? { round: round + 1, sent: i + 1, ...copy, ai: order.indexOf(id) + 1 || null } : []));
    return rounds.length ? { compared: rounds } : {};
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
    const dropped = evaluation && droppedFinalists.get(evaluation), sent = evaluation && sentComparisons.get(evaluation) || [];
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
    // What the money went on: the paid checks of copies that ended with each decision.
    const spentOn: Record<string, { copies: number; usd: number }> = {};
    let missingSellerKeys = 0;
    for (const [item, listing] of list) {
        const report = reviews[item]?.result;
        const rank = picks.findIndex(p => p.listingId === item) + 1;
        const skip = skipped.has(item) ? "ceiling" : reviews[item]?.screened ? "screened" : reviews[item]?.error ? "review-error" :
            !report && metrics.timedOut ? "timeout" : !report && metrics.limited ? "budget" : undefined;
        const reason = rank ? "pick" : decision(report, dropped?.includes(item) ?? false, skip, metrics.lookedUp?.includes(item));
        const usd = metrics.spend?.byListing.get(item);
        if (usd !== undefined) {
            const entry = spentOn[reason] ??= { copies: 0, usd: 0 };
            entry.copies++; entry.usd = roundUsd(entry.usd + usd);
        }
        const seller = sellerKey(listing.seller);
        // Without a seller key the decision cannot participate in seller erasure.
        if (!seller) { missingSellerKeys++; continue; }
        const assessment = report?.conditionAssessment, step = metrics.gradeSteps?.get(item);
        rows.push({ table: "search_decisions", key: digest(key + item), search, item, seller, data: {
            revision, run: key, rank: rank || null, reason,
            grade: assessment?.grade, cgcGrade: assessment?.cgcGrade, condition: assessment?.condition,
            ...(assessment && { sellerCondition: listing.condition }),
            ...(step && { grading: gradingRow(step, run.startedAt) }), ...comparedRow(item, sent) } });
    }
    if (data) rows[0]!.data.decisionsOmittedMissingSellerKey = missingSellerKeys;
    if (metrics.spend) rows[0]!.data.spend = { byCall: metrics.spend.byCall, byDecision: spentOn };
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
