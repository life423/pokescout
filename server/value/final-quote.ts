import type { CardValue, CheckedSale, ConditionPrice } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { salesBehind } from "../../shared/pokescout-price.ts";
import { salesToPrice } from "../../shared/sale-price.ts";
import { digest, printing, type Observation } from "../db/observations.ts";

// Unlike the daily chart and sales-only snapshot, one row per completed API answer.
// Bump formulaVersion when the pricing or comparable-selection rules change.
const kind = "value-final-quote", version = 1, formulaVersion = 1;
export type QuoteProjection = () => Observation;

interface Evidence {
    lookup: string;
    pricingDay: string;
    unread: ReadonlySet<number>;
    market: readonly ConditionPrice[];
    salesIn: ReadonlyMap<ConditionCode, readonly CheckedSale[]>;
}

/** Called after the response finishes. Provider sale IDs link to sold_sales.
 * Never copy titles, URLs, photos, listing IDs, seller or account data here. */
export function finalQuote(value: CardValue, evidence: Evidence, finalizedAt: string): Observation {
    const { target, pokescout: quote, checkedAt, sales, salesCoverage } = value;
    const { pricingDay, lookup, unread, market, salesIn } = evidence;
    // "counted" belongs to the eBay-only estimate. The headline has its own
    // window and can use just fixed-price listings, even for the same target.
    const pool = salesToPrice(sales);
    const { used, days, held } = salesBehind(target, pool, pricingDay);
    const candidates = new Set(pool);
    const included = new Set(used);
    const excluded: Record<string, number[]> = {};
    if (unread.size) excluded.unread = [...unread];
    for (const sale of sales) {
        if (included.has(sale)) continue;
        const reason = !candidates.has(sale) ? sale.reason ?? "other"
            : sale.soldOn > pricingDay ? "future" : held.has(sale) ? "outlier" : "outside-selection";
        (excluded[reason] ??= []).push(sale.id);
    }
    const nearby = quote?.nearby;
    return { table: "value_snapshots", key: digest(JSON.stringify([kind, version, lookup])),
        data: {
            kind, version, formulaVersion, pricingDay, checkedAt, finalizedAt, currency: "USD", unit: "item",
            printing: printing(value.printing), variant: value.printing.variant, target: { ...target },
            price: quote?.price ?? null, salesOnlyPrice: value.estimate.price, basis: quote?.basis ?? null,
            estimated: quote?.estimated ?? null, salesUsed: quote?.salesUsed ?? 0, lastSale: quote?.lastSale ?? null,
            beforeOrdering: quote?.alone, marketUsed: quote?.market ?? null,
            marketInputs: market.map(({ condition, price, asOf }) => ({ condition, price, asOf })),
            coverage: { sampled: salesCoverage?.sampled, complete: salesCoverage?.complete, unread: unread.size },
            windowDays: days, used: used.map(({ id, price, soldOn, saleType, conditionFrom }) => ({ id, price, soldOn, saleType, conditionFrom })),
            excluded,
            nearby: nearby && { price: nearby.price, lastSale: nearby.lastSale,
                from: nearby.from.map(({ condition, sales }) => ({
                    condition, sales, ids: salesBehind({ kind: "raw", condition }, salesIn.get(condition) ?? [], pricingDay).used.map(s => s.id)
                })) }
        } };
}
