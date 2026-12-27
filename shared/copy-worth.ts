import type { PriceRanges } from "./price-range.ts";
import { CONDITION_CODES, type ConditionCode } from "./photo-grade.ts";

// What one copy is worth when its condition isn't certain: every possible condition counts by its chance, and each
// condition's price brings its own likely error.

export interface PossibleCondition { chance: number; price: number;
    /** The likely size of that price's error (priceRanges). */
    errors: PriceRanges["errors"] }
export interface CopyWorth {
    /** The average outcome: each condition's price by its chance. */
    expected: number;
    /** Half of such copies sell for more than this. */
    middle: number;
    /** The chance that the market value is above the delivered cost. */
    aboveCost: number;
    /** What the buyer stands to lose if the condition is worse than hoped: how far the cost is above each condition's price, by its chance. */
    downside: number;
    /** Where the market value likely is, and where one sale likely lands: 80 times in 100, and as often above as below. */
    market: { low: number; high: number };
    sale: { low: number; high: number };
    /** The chance that one sale brings in more than `price`, such as the price where a resale breaks even. */
    sellsAbove(price: number): number;
}

/** How errors of size 1 are spread, learned from past prices: `LEVELS` is the share of errors below each. */
const LEVELS = [0.02, 0.06, 0.1, 0.14, 0.18, 0.22, 0.26, 0.3, 0.34, 0.38, 0.42, 0.46, 0.5, 0.54, 0.58, 0.62, 0.66, 0.7, 0.74, 0.78, 0.82, 0.86, 0.9, 0.94, 0.98] as const;
const MARKET_ERRORS = [-2.7384, -2.0327, -1.4933, -1.2652, -1.0427, -0.8429, -0.6458, -0.5191, -0.4087, -0.2731, -0.1413, -0.0203, 0.0704, 0.1863, 0.3314, 0.475, 0.6178, 0.7711, 0.8882, 1.0181, 1.1728, 1.3658, 1.6151, 1.9385, 2.7716] as const;
const SALE_ERRORS = [-3.3749, -2.0754, -1.5907, -1.2469, -0.9891, -0.804, -0.6415, -0.5208, -0.398, -0.2711, -0.1661, -0.0521, 0.0296, 0.1327, 0.2498, 0.3625, 0.4694, 0.5783, 0.6925, 0.8361, 0.9976, 1.1829, 1.446, 1.8664, 2.669] as const;

/** The share of errors below `error`. Past the ends the last step goes on, so it reaches 0 and 1. */
function shareBelow(errors: readonly number[], error: number): number {
    const after = errors.findIndex(value => value > error), upper = after === -1 ? errors.length - 1 : Math.max(1, after), lower = upper - 1;
    const share = LEVELS[lower]! + (error - errors[lower]!) / (errors[upper]! - errors[lower]!) * (LEVELS[upper]! - LEVELS[lower]!);
    return Math.max(0, Math.min(1, share));
}

/** What working a price out from another condition's adds to its likely error, in log steps. On modern cards one condition away is
 * nearly as good as a price of its own; on older cards how far away it is made little difference. */
const FILLED = { older: 0.128, modernNext: 0.04, modernFurther: 0.23 } as const;
/** The likely error of a price worked out from the nearest condition that has one, by the usual gap. `from`: that condition's own. */
export function filledErrors(from: PriceRanges["errors"], known: ConditionCode, filled: ConditionCode, modern: boolean): PriceRanges["errors"] {
    const steps = Math.abs(CONDITION_CODES.indexOf(known) - CONDITION_CODES.indexOf(filled));
    const extra = steps === 0 ? 0 : !modern ? FILLED.older : steps === 1 ? FILLED.modernNext : FILLED.modernFurther;
    return { market: Math.hypot(from.market, extra), sale: Math.hypot(from.sale, extra) };
}

/** `cost` and every price have to count shipping the same way: with a delivered cost, prices that include what shipping usually comes to. */
export function copyWorth(possible: Partial<Record<ConditionCode, PossibleCondition>>, cost: number): CopyWorth {
    const all = CONDITION_CODES.flatMap(code => possible[code] && possible[code].chance > 0 ? [possible[code]] : []);
    const total = all.reduce((sum, { chance }) => sum + chance, 0);
    if (!(total > 0) || !(cost > 0) || all.some(({ price, errors }) => !(price > 0) || !(errors.market > 0) || !(errors.sale > 0)))
        throw new RangeError("A copy needs a cost, and a chance, a price and its likely error for a condition.");
    const average = (of: (condition: PossibleCondition) => number) => all.reduce((sum, item) => sum + item.chance * of(item), 0) / total;
    const below = (errors: readonly number[], size: keyof PriceRanges["errors"], price: number) => average(item => shareBelow(errors, Math.log(price / item.price) / item.errors[size]));
    /** The price that `share` of the outcomes stay below. It is between the ends any condition can reach; halve the gap until it is found. */
    const priceAt = (errors: readonly number[], size: keyof PriceRanges["errors"], share: number) => {
        const reach = (end: number) => all.map(item => item.price * Math.exp(item.errors[size] * 2 * end));
        let low = Math.min(...reach(errors[0]!)), high = Math.max(...reach(errors.at(-1)!));
        for (let step = 0; step < 60; step++) {
            const between = Math.sqrt(low * high);
            if (below(errors, size, between) < share) low = between; else high = between;
        }
        return Math.sqrt(low * high);
    };
    const likely = (errors: readonly number[], size: keyof PriceRanges["errors"]) => ({ low: priceAt(errors, size, 0.1), high: priceAt(errors, size, 0.9) });
    return {
        expected: average(({ price }) => price),
        middle: priceAt(SALE_ERRORS, "sale", 0.5),
        aboveCost: 1 - below(MARKET_ERRORS, "market", cost),
        downside: average(({ price }) => Math.max(0, cost - price)),
        market: likely(MARKET_ERRORS, "market"),
        sale: likely(SALE_ERRORS, "sale"),
        sellsAbove: price => price > 0 ? 1 - below(SALE_ERRORS, "sale", price) : 1,
    };
}
