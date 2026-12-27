import type { CardValue, CheckedSale, ConditionPrice } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { priceRanges, RANGE_VERSION, type PriceRange } from "../../shared/price-range.ts";
import { isModernSet } from "../../shared/sets.ts";
import { salesBehind } from "../../shared/pokescout-price.ts";
import { daysBetween, salesToPrice } from "../../shared/sale-price.ts";
import { median } from "../../shared/median.ts";
import { digest, printing, type Observation } from "../db/observations.ts";

// Unlike the daily chart and sales-only snapshot, one row per completed API answer.
// Bump formulaVersion when the pricing or comparable-selection rules change.
const kind = "value-final-quote", version = 1, formulaVersion = 2;
export type QuoteProjection = () => Observation;

interface Evidence {
    lookup: string;
    pricingDay: string;
    unread: ReadonlySet<number>;
    market: readonly ConditionPrice[];
    salesIn: ReadonlyMap<ConditionCode, readonly CheckedSale[]>;
    /** Our price in the first answer the page showed, before this one. Undefined when nothing was shown first. */
    preliminary?: number | null;
}
/** How far the used sales sit from their middle, in log steps (0.1 is about 10%). Null when one sale or none has no spread. */
function spreadOf(sales: readonly CheckedSale[]): number | null {
    if (sales.length < 2) return null;
    const logs = sales.map(sale => Math.log(sale.price)), middle = median(logs);
    return Math.round(1.4826 * median(logs.map(value => Math.abs(value - middle))) * 10_000) / 10_000;
}

const inCents = ({ low, high }: PriceRange) => ({ low: Math.round(low * 100) / 100, high: Math.round(high * 100) / 100 });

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
    const condition = target.kind === "raw" && target.condition !== "any" ? target.condition : null;
    const ranges = condition && quote ? priceRanges({ condition, price: quote.price, modern: isModernSet(value.printing.set), holo: value.printing.finish === "holo", used, day: pricingDay,
        market: market.find(row => row.condition === condition)?.price ?? null }) : null;
    return { table: "value_snapshots", key: digest(JSON.stringify([kind, version, lookup])),
        data: {
            kind, version, formulaVersion, pricingDay, checkedAt, finalizedAt, currency: "USD", unit: "item",
            printing: printing(value.printing), variant: value.printing.variant, target: { ...target },
            price: quote?.price ?? null, preliminary, salesOnlyPrice: value.estimate.price, basis: quote?.basis ?? null,
            estimated: quote?.estimated ?? null, salesUsed: quote?.salesUsed ?? 0, lastSale: quote?.lastSale ?? null,
            newestDays: quote?.lastSale ? daysBetween(quote.lastSale, pricingDay) : null, spread: spreadOf(used),
            // Saved to be checked against later sales. The page doesn't show it until it has proved right.
            range: ranges && { version: RANGE_VERSION, market: inCents(ranges.market), sale: inCents(ranges.sale), evidence: ranges.evidence },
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
