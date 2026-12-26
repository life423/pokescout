import { targetLabel, type CheckedSale, type ValueEstimate, type ValueTarget } from "../../shared/market-value.ts";
import { capWeights, daysBetween, pickSales, saleTrust, weightedMedian, weightOn, WINDOWS } from "../../shared/sale-price.ts";
import { US_SALES_ENOUGH } from "./clean.ts";
import type { TitleRead } from "./condition.ts";

// A specific condition uses only sales classified as that condition.
// "Any condition" is the weighted median of the raw prices themselves, nothing adjusted. A graded card
// is the weighted median of that grade's sales. Weights: newer sales count more (half-life 45 days), a
// sale of unknown type or from abroad half, a condition read from a loose title hint by how sure the read
// was; and no sale may carry more than 10% (with few sales, an equal share).
// TCGplayer is shown beside it as its own estimate and never moves it: nothing here reads TCGplayer.

/** Below this many sales in the chosen condition, the value is called an estimate. */
export const ESTIMATED_BELOW = 5;
const cents = (value: number) => Math.round(value * 100) / 100;
/** A sale's weight before the cap. */
export const saleWeight = (sale: CheckedSale, today: string, reads?: ReadonlyMap<number, TitleRead>) =>
    weightOn(sale, today, saleTrust(sale, reads?.get(sale.id)?.confidence));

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

    // The shortest window that holds enough sales, its outliers held out.
    const { used, days: windowDays, held } = pickSales(pool, today);
    const picked = new Set(used);
    for (const sale of pool) {
        // Kept for sales that don't count here too: our own price and the chart can still use them (salesToPrice).
        sale.trust = saleTrust(sale, reads?.get(sale.id)?.confidence);
        if (!picked.has(sale)) { sale.counted = false; sale.reason = held.get(sale) ?? "outside-window"; sale.weight = 0; }
    }
    const weights = capWeights(used.map(sale => saleWeight(sale, today, reads)));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    used.forEach((sale, index) => { sale.counted = true; sale.reason = null; sale.weight = total > 0 ? Math.round(weights[index]! / total * 1000) / 1000 : 0; });
    const middle = weightedMedian(used.map((sale, index) => ({ price: sale.price, weight: weights[index]! })));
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
