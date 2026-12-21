import { randomUUID } from "node:crypto";
import { aiSpending } from "../ai/spending.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { browseSearchAllowance } from "../ebay/search-budget.ts";
import { dbSettings } from "./config.ts";
import { decision, digest, observe, printing, sellerKey, type Observation } from "./observations.ts";
import type { CardSearchRequest, CardSearchResponse } from "../../shared/card-search.ts";
import type { DealEvaluation } from "../../shared/deals.ts";
import type { SearchRunEvent, ReviewEntry } from "../../shared/search-pipeline.ts";

export const droppedFinalists = new WeakMap<DealEvaluation, string[]>();
export interface RunMetrics {
    timing?: unknown; slots?: Record<string, number>; skipped?: string[]; timedOut?: boolean; limited?: boolean;
}
interface AuditRun {
    startedAt: number; searchId: string; events: SearchRunEvent[]; criteria?: CardSearchRequest;
    metrics: RunMetrics; data?: CardSearchResponse; reviews: Record<string, ReviewEntry>;
}
export async function usage(searchId: string) {
    const [ai, ebay] = await Promise.all([
        aiSpending.summary(searchId).catch(() => null),
        withProviderContext({ searchId }, async () => browseSearchAllowance()).catch(() => null),
    ]);
    return { costUsd: ai?.settledUsd ?? null, pendingUsd: ai?.heldUsd ?? null, ebayCalls: ebay?.used ?? null };
}
export async function auditSearch(run: AuditRun) {
    if (!dbSettings()) return;
    const elapsedMs = Math.round(performance.now() - run.startedAt);
    const { searchId: search, data, metrics, criteria, reviews } = run;
    const last = run.events.at(-1);
    const outcome = last?.type === "outcome" ? last.outcome : undefined;
    const evaluation = outcome?.evaluation;
    const picks = evaluation?.recommendations ?? [];
    const dropped = evaluation && droppedFinalists.get(evaluation);
    const status = outcome?.status ?? last?.type ?? "interrupted";
    const skipped = new Set(metrics.skipped);
    const key = digest(randomUUID());
    const resolved = run.events.findLast(e => e.type === "resolved");
    const card = resolved?.type === "resolved" ? resolved.group.card : reviews[picks[0]?.listingId ?? ""]?.result?.identifiedCard;
    const counts = await usage(search);
    observe(() => {
        const list = new Map([...(data?.verified ?? []), ...(data?.candidates ?? [])].map(row => [row.id, row]));
        const rows: Observation[] = [{ table: "search_runs", key, search, data: {
            query: data?.query ?? criteria?.name, printing: { ...printing(criteria), catalogId: card?.catalogId },
            grader: criteria?.grader, grade: criteria?.grade, host: process.env.CONTAINER_APP_NAME ? "hosted" : "local",
            build: outcome?.build ?? process.env.POKESCOUT_VERSION, elapsedMs, status, ...counts, picks: picks.length,
            reason: metrics.limited ? "limit" : metrics.timedOut ? "timeout" : data?.partialReason ?? status,
            scanned: data?.searched, reviewed: Object.values(reviews).filter(e => e.result).length,
            conditionChecks: Object.values(reviews).filter(e => e.result?.reviewStage === "condition").length,
            timing: metrics.timing, slots: metrics.slots } }];
        for (const [item, listing] of list) {
            const report = reviews[item]?.result;
            const seller = sellerKey(listing.seller);
            if (!seller) continue;
            const rank = picks.findIndex(p => p.listingId === item) + 1;
            const skip = skipped.has(item) ? "ceiling" : reviews[item]?.error ? "review-error" :
                !report && metrics.timedOut ? "timeout" : !report && metrics.limited ? "budget" : undefined;
            const assessment = report?.conditionAssessment;
            rows.push({ table: "search_decisions", key: digest(key + item), search, item, seller, data: {
                run: key, rank: rank || null, reason: rank ? "pick" : decision(report, dropped?.includes(item) ?? false, skip),
                grade: assessment?.grade, cgcGrade: assessment?.cgcGrade, condition: assessment?.condition } });
        }
        return rows;
    });
}
