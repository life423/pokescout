import { targetLabel, type CheckedSale, type ValueEstimate, type ValueTarget } from "../../shared/market-value.ts";
import { daysBetween, US_SALES_ENOUGH } from "./clean.ts";
import type { TitleRead } from "./condition.ts";

// A specific condition uses only sales classified as that condition.
// "Any condition" is the weighted median of the raw prices themselves, nothing adjusted. A graded card
// is the weighted median of that grade's sales. Weights: newer sales count more (half-life 45 days), a
// sale of unknown type or from abroad half, a condition read from a loose title hint by how sure the read
// was; and no sale may carry more than 10% (with few sales, an equal share).
// TCGplayer is shown beside it as its own estimate and never moves it: nothing here reads TCGplayer.

export const WINDOWS = [30, 90, 180] as const;
export const WINDOW_ENOUGH = 40;
export const HALF_LIFE_DAYS = 45;
export const WEIGHT_CAP = 0.1;
export const UNTYPED_WEIGHT = 0.5;
export const ABROAD_WEIGHT = 0.5;
/** Below this many sales in the chosen condition, the value is called an estimate. */
export const ESTIMATED_BELOW = 5;
/** Sales whose adjusted price sits further than this from the median (as a multiple, or 3.5 spreads) are held out. */
export const OUTLIER_RATIO = 2.5;

const cents = (value: number) => Math.round(value * 100) / 100;
const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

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

/** A sale's weight before the cap. */
export function saleWeight(sale: CheckedSale, today: string, reads?: ReadonlyMap<number, TitleRead>) {
    const recency = Math.pow(0.5, Math.max(0, daysBetween(sale.soldOn, today)) / HALF_LIFE_DAYS);
    const type = sale.saleType ? 1 : UNTYPED_WEIGHT;
    const abroad = sale.sellerCountry && sale.sellerCountry !== "US" ? ABROAD_WEIGHT : 1;
    // A condition read from a loose hint counts by how sure the read was, never under half.
    const read = sale.conditionFrom === "read" ? Math.max(0.5, reads?.get(sale.id)?.confidence ?? 0.5) : 1;
    return recency * type * abroad * read;
}

/** Sales whose price (adjusted to one scale) is far from the rest. Needs 5 or more to judge. */
function outliers(items: { sale: CheckedSale; price: number }[]): Map<CheckedSale, "outlier-high" | "outlier-low"> {
    const held = new Map<CheckedSale, "outlier-high" | "outlier-low">();
    if (items.length < 5) return held;
    const logs = items.map(item => Math.log(item.price)), middle = median(logs);
    const spread = Math.max(Math.log(OUTLIER_RATIO), 3.5 * 1.4826 * median(logs.map(value => Math.abs(value - middle))));
    items.forEach((item, index) => {
        if (logs[index]! > middle + spread) held.set(item.sale, "outlier-high");
        else if (logs[index]! < middle - spread) held.set(item.sale, "outlier-low");
    });
    return held;
}

const windowText = (days: number) => `the last ${days} days`;
const salesText = (count: number) => `${count.toLocaleString("en-US")} sale${count === 1 ? "" : "s"}`;
const NONE: ValueEstimate = { price: null, estimated: false, basis: "Not enough sales to set a value", salesUsed: 0, inCondition: 0, windowDays: null, scale: null };

/** The value from checked sales (sets their counted, reason and weight) and TCGplayer's condition prices. */
export function estimateValue(checked: CheckedSale[], target: ValueTarget, today: string, reads?: ReadonlyMap<number, TitleRead>): ValueEstimate {
    // A condition-specific price is supported only by sales stated or read as
    // that condition. Unknown and other conditions must not set that price.
    if (target.kind === "raw" && target.condition !== "any") for (const sale of checked) {
        if (sale.counted && sale.condition !== target.condition) { sale.counted = false; sale.reason = "other-condition"; sale.weight = 0; }
    }
    // Only domestic sales that could actually price this condition can
    // displace international matches. Otherwise keep the half weight.
    const eligible = checked.filter(sale => sale.counted);
    const domestic = eligible.filter(sale => sale.sellerCountry === "US" && daysBetween(sale.soldOn, today) <= WINDOWS[2]);
    if (domestic.length >= US_SALES_ENOUGH) for (const sale of eligible) {
        if (sale.sellerCountry && sale.sellerCountry !== "US") {
            sale.counted = false; sale.reason = "foreign-seller"; sale.weight = 0;
        }
    }
    const pool = eligible.filter(sale => sale.counted);
    const scaled = (sale: CheckedSale) => sale.price;

    // The shortest window that holds enough sales, its outliers held out.
    let used: CheckedSale[] = [], windowDays: number = WINDOWS.at(-1)!;
    let held = new Map<CheckedSale, "outlier-high" | "outlier-low" | "outside-window">();
    for (const days of WINDOWS) {
        const inside = pool.filter(sale => daysBetween(sale.soldOn, today) <= days);
        const far = outliers(inside.map(sale => ({ sale, price: scaled(sale) })));
        used = inside.filter(sale => !far.has(sale)); windowDays = days;
        held = new Map([...far, ...pool.filter(sale => !inside.includes(sale)).map(sale => [sale, "outside-window"] as const)]);
        if (used.length >= WINDOW_ENOUGH) break;
    }
    for (const [sale, reason] of held) { sale.counted = false; sale.reason = reason; sale.weight = 0; }
    const weights = capWeights(used.map(sale => saleWeight(sale, today, reads)));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    used.forEach((sale, index) => { sale.counted = true; sale.reason = null; sale.weight = total > 0 ? Math.round(weights[index]! / total * 1000) / 1000 : 0; });
    const middle = weightedMedian(used.map((sale, index) => ({ price: scaled(sale), weight: weights[index]! })));
    if (middle === null) return NONE;

    const label = targetLabel(target), within = windowText(windowDays);
    if (target.kind === "graded")
        return { ...NONE, price: cents(middle), estimated: used.length < ESTIMATED_BELOW, salesUsed: used.length, inCondition: used.length, windowDays,
            basis: `${used.length < ESTIMATED_BELOW ? "Estimated from" : "From"} ${salesText(used.length)} of ${label} in ${within}` };

    const anyValue = weightedMedian(used.map((sale, index) => ({ price: sale.price, weight: weights[index]! })))!;
    if (target.condition === "any")
        return { ...NONE, price: cents(middle), estimated: used.length < ESTIMATED_BELOW, salesUsed: used.length, inCondition: used.length, windowDays, scale: 1,
            basis: `${used.length < ESTIMATED_BELOW ? "Estimated from what" : "What"} a raw copy sold for, every condition mixed: from ${salesText(used.length)} in ${within}` };

    const price = cents(middle);
    const inCondition = used.length;
    const basis = `${inCondition < ESTIMATED_BELOW ? "Estimated from" : "From"} ${salesText(used.length)} listed as ${label} in ${within}`;
    return { price, estimated: inCondition < ESTIMATED_BELOW, basis, salesUsed: used.length, inCondition, windowDays,
        scale: anyValue > 0 ? Math.round(price / anyValue * 1000) / 1000 : null };
}
