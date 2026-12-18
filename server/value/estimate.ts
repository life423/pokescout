import { targetLabel, type CheckedSale, type ConditionPrice, type DropReason, type ValueEstimate, type ValueTarget } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { daysBetween } from "./clean.ts";

// The value from the sales that passed the checks (clean.ts). eBay sold sales lead:
//  - the window is the last 30 days when it holds 5 clean sales, else 90, else 180;
//  - outliers (4.45 MAD or 50% from the median, whichever is wider) and sales under 40% of it are held out;
//  - a sale's weight halves every 21 days, auctions count 0.8;
//  - the value is the weighted median.
// Raw cards use sales whose title states the same condition. Without 3 of those, eBay sales in other
// stated conditions calibrate TCGplayer's price for this condition. Without any, TCGplayer alone, marked low.

export const WINDOWS = [30, 90, 180] as const;
export const WINDOW_ENOUGH = 5;
export const HALF_LIFE_DAYS = 21;
export const AUCTION_WEIGHT = 0.8;
export const MAD_SCALE = 4.45;
export const LOW_CUTOFF = 0.4;
export const MIN_SALES = 3;
const CONDITIONS: readonly ConditionCode[] = ["NM", "LP", "MP", "HP", "DMG"];

const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};
const cents = (value: number) => Math.round(value * 100) / 100;

interface Plan { used: CheckedSale[]; held: Map<CheckedSale, DropReason>; windowDays: number; price: number | null }

/** Outliers held out of a set of sales; needs 4 or more to judge. */
export function outliers(sales: readonly CheckedSale[]): Map<CheckedSale, DropReason> {
    const held = new Map<CheckedSale, DropReason>();
    if (sales.length < 4) return held;
    const prices = sales.map(sale => sale.price), middle = median(prices);
    const spread = Math.max(middle * 0.5, MAD_SCALE * median(prices.map(price => Math.abs(price - middle))));
    for (const sale of sales) {
        if (sale.price < middle * LOW_CUTOFF || sale.price < middle - spread) held.set(sale, "outlier-low");
        else if (sale.price > middle + spread) held.set(sale, "outlier-high");
    }
    return held;
}

export function saleWeight(sale: CheckedSale, today: string) {
    return Math.pow(0.5, Math.max(0, daysBetween(sale.soldOn, today)) / HALF_LIFE_DAYS) * (sale.saleType === "auction" ? AUCTION_WEIGHT : 1);
}

export function weightedMedian(items: { price: number; weight: number }[]): number | null {
    const sorted = items.filter(item => item.weight > 0).sort((a, b) => a.price - b.price);
    const total = sorted.reduce((sum, item) => sum + item.weight, 0);
    if (!sorted.length || total <= 0) return null;
    let running = 0;
    for (let i = 0; i < sorted.length; i++) {
        running += sorted[i]!.weight;
        // Exactly half: the midpoint of the two middle prices, as an ordinary median does.
        if (Math.abs(running - total / 2) < 1e-9 && i + 1 < sorted.length) return cents((sorted[i]!.price + sorted[i + 1]!.price) / 2);
        if (running > total / 2) return cents(sorted[i]!.price);
    }
    return cents(sorted.at(-1)!.price);
}

/** The smallest window with enough clean sales, its outliers held out, and the weighted median. */
export function planSales(sales: readonly CheckedSale[], today: string): Plan {
    let plan: Plan = { used: [], held: new Map(), windowDays: WINDOWS.at(-1)!, price: null };
    for (const windowDays of WINDOWS) {
        const inside = sales.filter(sale => daysBetween(sale.soldOn, today) <= windowDays);
        const held = outliers(inside);
        for (const sale of sales) if (!inside.includes(sale)) held.set(sale, "outside-window");
        const used = inside.filter(sale => !held.has(sale));
        plan = { used, held, windowDays, price: weightedMedian(used.map(sale => ({ price: sale.price, weight: saleWeight(sale, today) }))) };
        if (used.length >= WINDOW_ENOUGH) break;
    }
    return plan;
}

function apply(plan: Plan, today: string) {
    for (const [sale, reason] of plan.held) { sale.counted = false; sale.reason = reason; }
    const total = plan.used.reduce((sum, sale) => sum + saleWeight(sale, today), 0);
    for (const sale of plan.used) { sale.counted = true; sale.reason = null; sale.weight = total > 0 ? Math.round(saleWeight(sale, today) / total * 1000) / 1000 : 0; }
}
function exclude(sales: readonly CheckedSale[], reason: DropReason) { for (const sale of sales) { sale.counted = false; sale.reason = reason; sale.weight = 0; } }

const windowText = (days: number) => days === 30 ? "the last 30 days" : `the last ${days} days`;
const salesText = (count: number) => `${count} sale${count === 1 ? "" : "s"}`;

/** The value from checked sales (mutates their counted, reason and weight) and TCGplayer's condition prices. */
export function estimateValue(checked: CheckedSale[], target: ValueTarget, tcgplayer: readonly ConditionPrice[], today: string): ValueEstimate {
    const pool = checked.filter(sale => sale.counted);
    const tcg = new Map(tcgplayer.map(row => [row.condition, row.price]));
    const none: ValueEstimate = { price: null, method: null, confidence: "none", basis: "Not enough sales to set a value", salesUsed: 0, windowDays: null, check: null };

    if (target.kind === "graded") {
        const plan = planSales(pool, today);
        apply(plan, today);
        if (plan.price === null) return none;
        const confidence = plan.used.length >= WINDOW_ENOUGH && plan.windowDays === 30 ? "high" : plan.used.length >= MIN_SALES ? "medium" : "low";
        return { price: plan.price, method: "ebay", confidence, basis: `Based on ${salesText(plan.used.length)} of ${targetLabel(target)} in ${windowText(plan.windowDays)}`,
            salesUsed: plan.used.length, windowDays: plan.windowDays, check: null };
    }

    const wanted = target.condition, reference = tcg.get(wanted) ?? null;
    const check = (price: number) => reference ? { price: reference, differencePct: Math.round((price - reference) / reference * 100) } : null;
    const matched = pool.filter(sale => sale.statedCondition === wanted);
    const plan = planSales(matched, today);
    if (plan.used.length >= MIN_SALES && plan.price !== null) {
        apply(plan, today);
        exclude(pool.filter(sale => !matched.includes(sale)), "other-condition");
        for (const sale of pool) if (!sale.statedCondition && !sale.counted) sale.reason = "condition-unstated";
        const gap = check(plan.price);
        const agrees = (limit: number) => !gap || Math.abs(gap.differencePct) <= limit;
        const confidence = plan.used.length >= WINDOW_ENOUGH && plan.windowDays === 30 && agrees(25) ? "high" : agrees(35) ? "medium" : "low";
        return { price: plan.price, method: "ebay", confidence, salesUsed: plan.used.length, windowDays: plan.windowDays, check: gap,
            basis: `Based on ${salesText(plan.used.length)} listed as ${targetLabel(target)} in ${windowText(plan.windowDays)}` };
    }

    // Too few sales in this condition: how eBay sales in other stated conditions compare with TCGplayer
    // for those conditions sets how far to move TCGplayer's price for this one.
    if (reference) {
        const factors: { price: number; weight: number }[] = [], plans: Plan[] = [];
        // A worse condition is never worth more than a better one sells for (TCGplayer itself sometimes
        // prices LP above NM), so the better conditions' eBay prices cap this one.
        const better: number[] = [];
        for (const condition of CONDITIONS) {
            const market = tcg.get(condition), group = pool.filter(sale => sale.statedCondition === condition);
            if (!market || group.length < 2) continue;
            const groupPlan = planSales(group, today);
            if (groupPlan.price === null || groupPlan.used.length < 2) continue;
            plans.push(groupPlan);
            if (CONDITIONS.indexOf(condition) < CONDITIONS.indexOf(wanted)) better.push(groupPlan.price);
            factors.push({ price: groupPlan.price / market, weight: groupPlan.used.length });
        }
        const factor = weightedMedian(factors.map(item => ({ price: item.price * 10_000, weight: item.weight })));
        const used = plans.reduce((sum, item) => sum + item.used.length, 0);
        if (factor !== null && used >= MIN_SALES) {
            exclude(pool, "condition-unstated");
            for (const item of plans) apply(item, today);
            const counted = pool.filter(sale => sale.counted);
            const total = counted.reduce((sum, sale) => sum + saleWeight(sale, today), 0);
            for (const sale of counted) sale.weight = Math.round(saleWeight(sale, today) / total * 1000) / 1000;
            const price = cents(Math.min(reference * factor / 10_000, ...better));
            return { price, method: "ebay-calibrated", confidence: "medium", salesUsed: used, windowDays: Math.max(...plans.map(item => item.windowDays)), check: check(price),
                basis: `${matched.length ? `Only ${salesText(matched.length)} said ${targetLabel(target)}` : `No recent sale said ${targetLabel(target)}`}, so this uses ${salesText(used)} in other conditions and how TCGplayer prices each condition` };
        }
        exclude(pool, wanted === "NM" ? "condition-unstated" : "other-condition");
        for (const sale of pool) if (!sale.statedCondition) sale.reason = "condition-unstated";
        const betterTcg = CONDITIONS.slice(0, CONDITIONS.indexOf(wanted)).flatMap(condition => tcg.get(condition) ?? []);
        return { price: cents(Math.min(reference, ...betterTcg)), method: "tcgplayer", confidence: "low", salesUsed: 0, windowDays: null, check: null,
            basis: `Too few eBay sales in this condition; TCGplayer's ${targetLabel(target)} market price` };
    }

    // No TCGplayer price for this condition: every clean raw sale, whatever its stated condition, marked low.
    const fallback = planSales(pool, today);
    apply(fallback, today);
    if (fallback.price === null) return none;
    return { price: fallback.price, method: "ebay", confidence: "low", salesUsed: fallback.used.length, windowDays: fallback.windowDays, check: null,
        basis: `Based on ${salesText(fallback.used.length)} in mixed conditions in ${windowText(fallback.windowDays)}` };
}
