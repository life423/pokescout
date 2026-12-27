import { randomUUID } from "node:crypto";
import type { CardValue, CheckedSale } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { daysBetween } from "../../shared/sale-price.ts";
import { digest, observe, printing, type Observation } from "../db/observations.ts";
import { replayMode } from "../lib/dev-replay.ts";
import { build, formulaVersion, quoteSchema, spreadOf } from "./final-quote.ts";

// A change to one flow's pricing rules leaves the other series comparable. Every flow also reads the shared
// sale checks, so each row says which version of those it used (salesVersion).
const versions = { find: 1, flip: 1, auctions: 1 } as const;
type Flow = keyof typeof versions;
export type QuoteWriter = (project: () => Observation[]) => unknown;

// The raw NM or mixed lookup's counted flags are wrong for a different band.
// Keep the exact copies estimateValue marked, off the response and only while needed.
type Bands = ReadonlyMap<ConditionCode, readonly CheckedSale[]>;
const evidence = new WeakMap<CardValue, { day: string; bands: Bands }>();
export function rememberEstimateSales(value: CardValue, day: string, bands: Bands) {
    evidence.set(value, { day, bands });
}

type Sale = Pick<CheckedSale, "id" | "price" | "soldOn" | "saleType" | "conditionFrom">;
export function saleFacts(sales: readonly Sale[], pricingDay: string) {
    const lastSale = sales.reduce<string | null>((last, sale) => !last || sale.soldOn > last ? sale.soldOn : last, null);
    return { pricingDay, lastSale, newestDays: lastSale ? daysBetween(lastSale, pricingDay) : null,
        spread: spreadOf(sales), salesUsed: sales.length,
        used: sales.map(({ id, price, soldOn, saleType, conditionFrom }) => ({ id, price, soldOn, saleType, conditionFrom })) };
}

/** Flip and Auctions consume the original eBay estimate. Never substitute the Check value headline. */
export function estimateFacts(value: CardValue, condition: ConditionCode | null) {
    const context = evidence.get(value), pricingDay = context?.day ?? value.checkedAt.slice(0, 10);
    const target = value.target.kind === "graded" ? { kind: "graded" as const, grader: value.target.grader,
        grade: value.target.grade, qualifier: value.target.qualifier } : { kind: "raw" as const, condition };
    const own = value.target.kind === "graded" || condition === value.target.condition;
    const band = own ? value.estimate : value.conditions.find(row => row.condition === condition);
    const pool = own ? value.sales : condition && context?.bands.get(condition);
    const used = pool ? pool.filter(sale => sale.counted) : [];
    return { printing: printing(value.printing), variant: value.printing.variant, target, checkedAt: value.checkedAt,
        basis: "sales-weighted-median", windowDays: band?.windowDays ?? null, estimated: band?.estimated ?? null,
        ...saleFacts(used, pricingDay), evidenceComplete: used.length === (band?.salesUsed ?? 0) };
}

/** Defer even building the rows. No search, account or listing identifiers enter these keys.
 * The anonymous batch groups a single answer, including later rounds of a Flip search. */
export function saveFlowQuotes(flow: Flow, project: () => Record<string, unknown>[], write: QuoteWriter = observe,
    batch?: string) {
    setImmediate(() => {
        try {
            if (replayMode() !== "off") return;
            const result = write(() => {
                const group = batch ?? randomUUID(), finalizedAt = new Date().toISOString();
                return project().map((row, index) => ({
                    table: "value_snapshots" as const,
                    key: digest(JSON.stringify([quoteSchema.kind, flow, group, row.slot ?? index])),
                    data: { ...quoteSchema, flow, formulaVersion: versions[flow], salesVersion: formulaVersion, build: build(), batch: group, finalizedAt,
                        currency: "USD", unit: "item", ...row },
                }));
            });
            void Promise.resolve(result).catch(() => {});
        } catch { /* A failed projection or a full/unavailable writer cannot fail a search. */ }
    });
}
