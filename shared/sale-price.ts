import type { CheckedSale } from "./market-value.ts";

// How eBay sales become one price: the weighted median, newer sales counting more. The server uses it for the
// value, and the page for the chart's eBay line and for auctions or Buy It Now alone, so the three always agree.

export const HALF_LIFE_DAYS = 45;
export const WEIGHT_CAP = 0.1;
export const UNTYPED_WEIGHT = 0.5;
export const ABROAD_WEIGHT = 0.5;

export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

export function weightedMedian(items: { price: number; weight: number }[]): number | null {
    const sorted = items.filter(item => item.weight > 0).sort((a, b) => a.price - b.price);
    const total = sorted.reduce((sum, item) => sum + item.weight, 0);
    if (!sorted.length || total <= 0) return null;
    let running = 0;
    for (let i = 0; i < sorted.length; i++) {
        running += sorted[i]!.weight;
        // Exactly half: the midpoint of the two middle prices, as an ordinary median does.
        if (Math.abs(running - total / 2) < 1e-9 && i + 1 < sorted.length) return (sorted[i]!.price + sorted[i + 1]!.price) / 2;
        if (running > total / 2) return sorted[i]!.price;
    }
    return sorted.at(-1)!.price;
}

/** No weight above the cap's share of the total: the excess is spread over the rest. */
// With fewer than ten sales no cap under a tenth is possible; there every sale counts the same.
export function capWeights(weights: number[], cap = Math.max(WEIGHT_CAP, 1 / Math.max(1, weights.length))): number[] {
    // If n * cap = 1 the only feasible normalized weights are 1/n.
    // Iterative clipping leaves a residual that can select either middle sale.
    if (weights.length && cap === 1 / weights.length && weights.every(w => w > 0))
        return weights.map(() => 1);
    const out = [...weights];
    for (let round = 0; round < 50; round++) {
        const total = out.reduce((sum, weight) => sum + weight, 0), limit = cap * total;
        if (!(total > 0) || out.every(weight => weight <= limit + 1e-12)) break;
        for (let i = 0; i < out.length; i++) if (out[i]! > limit) out[i] = limit;
    }
    return out;
}

/** How much a sale counts before its age: an unknown sale type, a seller abroad and an unsure condition read count less. */
export function saleTrust(sale: CheckedSale, confidence = 0.5) {
    const type = sale.saleType ? 1 : UNTYPED_WEIGHT;
    const abroad = sale.sellerCountry && sale.sellerCountry !== "US" ? ABROAD_WEIGHT : 1;
    // A condition read from a loose hint counts by how sure the read was, never under half.
    const read = sale.conditionFrom === "read" ? Math.max(0.5, confidence) : 1;
    return type * abroad * read;
}

/** A sale's weight on a day, before the cap. */
export const weightOn = (sale: CheckedSale, day: string, trust = sale.trust ?? saleTrust(sale)) =>
    Math.pow(0.5, Math.max(0, daysBetween(sale.soldOn, day)) / HALF_LIFE_DAYS) * trust;

/** The price on a day from the sales up to it. Null before the first one. */
export function priceOn(sales: readonly CheckedSale[], day: string): { price: number; count: number } | null {
    const known = sales.filter(sale => sale.soldOn <= day);
    const weights = capWeights(known.map(sale => weightOn(sale, day)));
    const middle = weightedMedian(known.map((sale, index) => ({ price: sale.price, weight: weights[index]! })));
    return middle === null ? null : { price: Math.round(middle * 100) / 100, count: known.length };
}
