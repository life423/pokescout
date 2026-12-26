import type { CheckedSale } from "./market-value.ts";
import { median } from "./median.ts";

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

/** A price looks back over the shortest of these that holds enough sales. */
export const WINDOWS = [30, 90, 180] as const;
export const WINDOW_ENOUGH = 40;
/** Sales further than this from the median (as a multiple, or 3.5 spreads) are held out. */
export const OUTLIER_RATIO = 2.5;
type Outlier = "outlier-high" | "outlier-low";

/** Sales whose price is far from the rest. Needs 5 or more to judge. */
function outliers(sales: readonly CheckedSale[]): Map<CheckedSale, Outlier> {
    const held = new Map<CheckedSale, Outlier>();
    if (sales.length < 5) return held;
    const logs = sales.map(sale => Math.log(sale.price)), middle = median(logs);
    const spread = Math.max(Math.log(OUTLIER_RATIO), 3.5 * 1.4826 * median(logs.map(value => Math.abs(value - middle))));
    sales.forEach((sale, index) => {
        if (logs[index]! > middle + spread) held.set(sale, "outlier-high");
        else if (logs[index]! < middle - spread) held.set(sale, "outlier-low");
    });
    return held;
}

/** The sales a price on a day rests on: those in the shortest window that holds enough of them, the ones far from the rest held out. */
export function pickSales(sales: readonly CheckedSale[], day: string): { used: CheckedSale[]; days: number; held: Map<CheckedSale, Outlier> } {
    for (const days of WINDOWS) {
        const from = new Date(Date.parse(day) - days * 86_400_000).toISOString().slice(0, 10);
        const inside = sales.filter(sale => sale.soldOn >= from), held = outliers(inside), used = inside.filter(sale => !held.has(sale));
        if (used.length >= WINDOW_ENOUGH || days === WINDOWS.at(-1)) return { used, days, held };
    }
    throw new Error("No sales window is set.");
}

/** Every sale of the chosen condition or grade: those that count in today's eBay price, and those only its window or the
 * other prices held out. Our own price and each day of the chart pick from these for themselves. */
export const salesToPrice = (sales: readonly CheckedSale[]) =>
    sales.filter(sale => sale.counted || sale.reason === "outside-window" || sale.reason === "outlier-high" || sale.reason === "outlier-low");

/** The price on a day from the sales up to it. Null before the first one. */
export function priceOn(sales: readonly CheckedSale[], day: string): { price: number; count: number } | null {
    const known = sales.filter(sale => sale.soldOn <= day);
    const weights = capWeights(known.map(sale => weightOn(sale, day)));
    const middle = weightedMedian(known.map((sale, index) => ({ price: sale.price, weight: weights[index]! })));
    return middle === null ? null : { price: Math.round(middle * 100) / 100, count: known.length };
}

/** The price on each of `days` (the last is today), worked out the way today's is; `asOf` is the
 * server's date for today's price. A sale held out today stays out of the
 * earlier days too, which may have too few sales to tell. */
export function priceLine(sales: readonly CheckedSale[], days: readonly string[], asOf = days.at(-1)): { date: string; price: number; count: number }[] {
    const today = days.at(-1);
    if (!today || !asOf) return [];
    const now = pickSales(sales, asOf), rest = sales.filter(sale => !now.held.has(sale));
    return days.flatMap(date => {
        const price = date === today ? priceOn(now.used, asOf) : priceOn(pickSales(rest.filter(sale => sale.soldOn <= date), date).used, date);
        return price ? [{ date, ...price }] : [];
    });
}
