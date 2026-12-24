// Whole US cents for every shop amount. Floating dollars never cross a module
// boundary here: each input is checked once and all arithmetic stays integral.

/** A non-negative whole number of US cents. */
export type Cents = number;

export function assertCents(name: string, value: unknown): asserts value is Cents {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
        throw new RangeError(`${name} must be a non-negative whole number of cents, got ${String(value)}`);
    }
}

/** A price someone pays: whole cents above zero. */
export function assertPrice(name: string, value: unknown): asserts value is Cents {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
        throw new RangeError(`${name} must be a whole number of cents above zero, got ${String(value)}`);
    }
}

export const isPrice = (value: unknown): value is Cents => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

export function isCents(value: unknown): value is Cents {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** A ratio such as 0.85 as whole basis points, so 0.85 × $200.00 is exactly $170.00. */
export function basisPoints(name: string, ratio: number): number {
    if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) throw new RangeError(`${name} must be above 0 and at most 1, got ${ratio}`);
    const points = Math.round(ratio * 10_000);
    if (points < 1) throw new RangeError(`${name} is below one basis point: ${ratio}`);
    return points;
}

/** floor(cents × points / 10,000) in integers. */
export function scaleDown(cents: Cents, points: number): Cents {
    return Number((BigInt(cents) * BigInt(points)) / 10_000n);
}

/**
 * Round an offer down to a number people say out loud: whole dollars under $50,
 * $5 steps under $500 and $10 steps above. An offer that would round to $0
 * keeps 5¢ steps instead, so a 90¢ card still gets a real opening number.
 */
export function roundDownClean(cents: Cents): Cents {
    assertCents("amount", cents);
    const step = cents < 5_000 ? 100 : cents < 50_000 ? 500 : 1_000;
    const clean = cents - (cents % step);
    return clean > 0 ? clean : cents - (cents % 5);
}

const grouped = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** $1,234 for whole dollars and $12.34 otherwise, the way prices are said in a shop. */
export function usd(cents: Cents): string {
    assertCents("amount", cents);
    const dollars = Math.floor(cents / 100);
    const rest = cents % 100;
    return rest === 0 ? `$${grouped.format(dollars)}` : `$${grouped.format(dollars)}.${String(rest).padStart(2, "0")}`;
}

/** 8.25% from 0.0825, without binary noise such as 8.250000000000002%. */
export function percent(rate: number): string {
    return `${Number((rate * 100).toFixed(4))}%`;
}

export function sum(values: readonly Cents[]): Cents {
    let total = 0;
    for (const value of values) total += value;
    if (!Number.isSafeInteger(total)) throw new RangeError("total is too large");
    return total;
}
