import type { CardValue, CheckedSale, ConditionPrice } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { salesBehind } from "../../shared/pokescout-price.ts";
import { daysBetween, salesToPrice } from "../../shared/sale-price.ts";
import { median } from "../../shared/median.ts";
import { digest, printing, type Observation } from "../db/observations.ts";

// Unlike the daily chart and sales-only snapshot, one row per completed API answer.
// Bump formulaVersion when the pricing or comparable-selection rules change, and version when the saved fields do:
// 1 had no flow at first; 2 names the build and TCGplayer's product.
export const quoteSchema = { kind: "value-final-quote", version: 2 } as const;
const { kind, version } = quoteSchema;
<<<<<<< HEAD
export const formulaVersion = 3;
=======
export const formulaVersion = 2;
>>>>>>> origin/main
/** The commit whose code made the price. Null on a local run. */
export const build = () => process.env.POKESCOUT_VERSION?.trim() || null;
export type QuoteProjection = () => Observation;

interface Evidence {
    lookup: string;
    pricingDay: string;
    unread: ReadonlySet<number>;
    market: readonly ConditionPrice[];
    salesIn: ReadonlyMap<ConditionCode, readonly CheckedSale[]>;
    /** Whether the card also has a 1st Edition. */
    twoEditions?: boolean;
    /** Our price in the first answer the page showed, before this one. Undefined when nothing was shown first. */
    preliminary?: number | null;
    /** TCGplayer's number for the product its prices came from. */
    tcgplayerId?: number | null;
}
/** How far the used sales sit from their middle, in log steps (0.1 is about 10%). Null when one sale or none has no spread. */
export function spreadOf(sales: readonly { price: number }[]): number | null {
    if (sales.length < 2) return null;
    const logs = sales.map(sale => Math.log(sale.price)), middle = median(logs);
    return Math.round(1.4826 * median(logs.map(value => Math.abs(value - middle))) * 10_000) / 10_000;
}

/** Called after the response finishes. Provider sale IDs link to sold_sales.
 * Never copy titles, URLs, photos, listing IDs, seller or account data here. */
export function finalQuote(value: CardValue, evidence: Evidence, finalizedAt: string): Observation {
    const { target, pokescout: quote, checkedAt, sales, salesCoverage } = value;
    const { pricingDay, lookup, unread, market, salesIn, preliminary } = evidence;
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
        const reason = !candidates.has(sale) ? sale.mismatch ?? sale.reason ?? "other"
            : sale.soldOn > pricingDay ? "future" : held.has(sale) ? "outlier" : "outside-selection";
        (excluded[reason] ??= []).push(sale.id);
    }
    const nearby = quote?.nearby;
    return { table: "value_snapshots", key: digest(JSON.stringify([kind, version, lookup])),
        data: {
            kind, version, flow: "check-value", formulaVersion, build: build(), tcgplayerId: evidence.tcgplayerId ?? null, pricingDay, checkedAt, finalizedAt, currency: "USD", unit: "item",
            printing: printing(value.printing), variant: value.printing.variant, target: { ...target },
            price: quote?.price ?? null, preliminary, salesOnlyPrice: value.estimate.price, basis: quote?.basis ?? null,
            estimated: quote?.estimated ?? null, salesUsed: quote?.salesUsed ?? 0, lastSale: quote?.lastSale ?? null,
            newestDays: quote?.lastSale ? daysBetween(quote.lastSale, pricingDay) : null, spread: spreadOf(used),
            // Filled once ranges have proved right on new sales.
            range: null,
            beforeOrdering: quote?.alone, marketUsed: quote?.market ?? null,
            marketInputs: market.map(({ condition, price, asOf }) => ({ condition, price, asOf })),
            coverage: { sampled: salesCoverage?.sampled, complete: salesCoverage?.complete, unread: unread.size },
            windowDays: days, used: used.map(({ id, price, soldOn, saleType, conditionFrom }) => ({ id, price, soldOn, saleType, conditionFrom })),
            excluded,
            // On a card with two editions: used sales nothing names an edition for. The ones worth looking up.
            ...(evidence.twoEditions && { editionAssumed: used.flatMap(sale => sale.editionAssumed ? [sale.id] : []) }),
            nearby: nearby && { price: nearby.price, lastSale: nearby.lastSale,
                from: nearby.from.map(({ condition, sales }) => ({
                    condition, sales, ids: salesBehind({ kind: "raw", condition }, salesIn.get(condition) ?? [], pricingDay).used.map(s => s.id)
                })) }
        } };
}
