import { targetLabel, type CheckedSale, type ConditionClass, type ValueEstimate, type ValueTarget } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { daysBetween } from "./clean.ts";
import type { TitleRead } from "./condition.ts";

// The value from every sale that passed the checks (clean.ts). One method for every raw condition:
//  1. Each condition (and "unknown") has a factor against Near Mint: a ladder fitted to this card's own
//     sales, pulled toward a typical ladder where the card has few sales in that condition, and always
//     falling with condition.
//  2. Every sale becomes a Near Mint equivalent: its price divided by its condition's factor.
//  3. The Near Mint value is the weighted median of those; a condition's value is it times the factor,
//     so switching conditions on the page is always consistent.
// "Any condition" is the weighted median of the raw prices themselves, nothing adjusted. A graded card
// is the weighted median of that grade's sales. Weights: newer sales count more (half-life 45 days), a
// sale of unknown type or from abroad half, a condition read from a loose title hint by how sure the read
// was; and no sale may carry more than 10% (with few sales, 1.5 times an equal share).
// TCGplayer is shown beside it as its own estimate and never moves it: nothing here reads TCGplayer.

export const WINDOWS = [30, 90, 180] as const;
export const WINDOW_ENOUGH = 40;
export const HALF_LIFE_DAYS = 45;
export const WEIGHT_CAP = 0.1;
export const UNTYPED_WEIGHT = 0.5;
export const ABROAD_WEIGHT = 0.5;
/** A typical ladder, from Base Set Charizard, Dark Charizard and Blastoise sales by stated condition (December 2026). */
export const TYPICAL_LADDER: Record<ConditionClass, number> = { NM: 1, LP: 0.8, MP: 0.65, HP: 0.5, DMG: 0.35, unknown: 0.62 };
/** How many sales of one condition it takes for the card's own ratio to outweigh the typical one. */
export const LADDER_PULL = 10;
/** Below this many sales in the chosen condition, the value is called an estimate. */
export const ESTIMATED_BELOW = 5;
/** Sales whose adjusted price sits further than this from the median (as a multiple, or 3.5 spreads) are held out. */
export const OUTLIER_RATIO = 2.5;
const LADDER: readonly ConditionClass[] = ["NM", "LP", "MP", "HP", "DMG"];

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

/** Each condition's factor against Near Mint, fitted in log prices: the card's own median ratio, pulled toward the typical ladder. */
export function fitLadder(sales: readonly { price: number; condition: ConditionClass; weight: number }[]): Record<ConditionClass, number> {
    const log = Object.fromEntries(Object.entries(TYPICAL_LADDER).map(([key, factor]) => [key, Math.log(factor)])) as Record<ConditionClass, number>;
    const factors = { ...log };
    if (!sales.length) return TYPICAL_LADDER;
    for (let round = 0; round < 8; round++) {
        const level = weightedMedian(sales.map(sale => ({ price: Math.log(sale.price) - factors[sale.condition], weight: sale.weight })))!;
        for (const condition of [...LADDER.slice(1), "unknown"] as ConditionClass[]) {
            const own = sales.filter(sale => sale.condition === condition);
            if (!own.length) { factors[condition] = log[condition]; continue; }
            const ratio = weightedMedian(own.map(sale => ({ price: Math.log(sale.price) - level, weight: sale.weight })))!;
            factors[condition] = (own.length * ratio + LADDER_PULL * log[condition]) / (own.length + LADDER_PULL);
        }
        // Worse is never worth more: each step down is at most the one above it.
        for (let i = 1; i < LADDER.length; i++) factors[LADDER[i]!] = Math.min(factors[LADDER[i]!], factors[LADDER[i - 1]!]);
        factors.unknown = Math.min(0, Math.max(factors.unknown, factors.DMG));
    }
    return Object.fromEntries(Object.entries(factors).map(([key, value]) => [key, Math.exp(value)])) as Record<ConditionClass, number>;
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
    const pool = checked.filter(sale => sale.counted);
    const raw = target.kind === "raw";
    // Every raw sale on one Near Mint scale; a graded card's or "any condition" prices as they are.
    const ladder = raw ? fitLadder(pool.map(sale => ({ price: sale.price, condition: sale.condition ?? "unknown", weight: saleWeight(sale, today, reads) }))) : null;
    const scaled = (sale: CheckedSale) => ladder && target.kind === "raw" && target.condition !== "any" ? sale.price / ladder[sale.condition ?? "unknown"] : sale.price;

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

    const wanted: ConditionCode = target.condition;
    const price = cents(middle * ladder![wanted]);
    const inCondition = used.filter(sale => sale.condition === wanted).length;
    const basis = inCondition === 0 ? `Estimated from ${salesText(used.length)} in other conditions in ${within}, adjusted to ${label}; none was listed as ${label}`
        : inCondition < ESTIMATED_BELOW ? `Estimated from ${salesText(used.length)} in ${within}: ${inCondition} listed as ${label}, the rest adjusted to it from their condition`
        : `From ${salesText(used.length)} in ${within}: ${inCondition} listed as ${label}, the rest adjusted to it from their condition`;
    return { price, estimated: inCondition < ESTIMATED_BELOW, basis, salesUsed: used.length, inCondition, windowDays,
        scale: anyValue > 0 ? Math.round(price / anyValue * 1000) / 1000 : null };
}
