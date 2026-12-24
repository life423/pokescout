import { MONEY_CONFIG } from "../money.ts";

// What buying a card and reselling it on eBay costs. Every rate and amount here
// is a setting: these defaults are published figures, and an account can replace
// any of them with its own. Money is whole US cents and rates are decimals.

/** A non-negative whole number of US cents. */
export type Cents = number;
export type CardKind = "raw" | "graded";

export interface FlipCosts {
    /** Sales tax eBay collects when you buy, on item plus shipping. */
    purchaseTaxRate: number;
    /** Used when a listing hasn't quoted shipping. */
    unquotedShippingCents: Cents;
    /** eBay's final value fee, up to the tier limit and above it. */
    feeRate: number;
    feeTierLimitCents: Cents;
    feeRateAboveLimit: number;
    /** eBay's flat fee per order; smaller orders pay the smaller one. */
    orderFeeCents: Cents;
    smallOrderFeeCents: Cents;
    smallOrderLimitCents: Cents;
    /** eBay charges its fee on the buyer's sales tax too, so a typical rate is needed. */
    buyerTaxRate: number;
    /** Promoted Listings rate, when used. */
    promotedRate: number;
    /** Postage and packing to send the sold card, with free shipping for the buyer. */
    shipOutCents: Record<CardKind, Cents>;
}

export interface FlipTargets {
    minProfitCents: Cents;
    /** Profit as a share of everything paid for the card. 0.2 is 20%. */
    minReturn: number;
    /** How long you're willing to wait for the resale. */
    sellWithinDays: number;
}

export const FLIP_COSTS: FlipCosts = {
    purchaseTaxRate: MONEY_CONFIG.buying.salesTaxRate,
    unquotedShippingCents: 700,
    // Collectible Card Games without a Store: 13.25% of the total sale up to $7,500 an item,
    // 2.35% above it, plus $0.40 an order ($0.30 at $10 or less). Checked Dec 22, 2026:
    // https://www.ebay.com/help/selling/fees-credits-invoices/selling-fees?id=4822
    feeRate: 0.1325,
    feeTierLimitCents: 750_000,
    feeRateAboveLimit: 0.0235,
    orderFeeCents: 40,
    smallOrderFeeCents: 30,
    smallOrderLimitCents: 1_000,
    // US population-weighted average, state plus local, July 2026:
    // https://taxfoundation.org/data/all/state/2026-sales-tax-rates-midyear/
    buyerTaxRate: 0.0753,
    promotedRate: 0,
    // Round starting figures for a tracked package, not a quoted rate.
    shipOutCents: { raw: 600, graded: 900 },
};

export const FLIP_TARGETS: FlipTargets = { minProfitCents: 2_000, minReturn: 0.2, sellWithinDays: 90 };

/** Auctions start from lower goals. In saved past sales these let through five where the usual ones let through two, and all five made money. */
export const AUCTION_TARGETS: FlipTargets = { minProfitCents: 1_000, minReturn: 0.15, sellWithinDays: 90 };

export function assertCents(name: string, value: unknown): asserts value is Cents {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
        throw new RangeError(`${name} must be a non-negative whole number of cents, got ${String(value)}`);
    }
}

function assertRate(name: string, value: number): void {
    if (!Number.isFinite(value) || value < 0 || value >= 1) throw new RangeError(`${name} must be a decimal from 0 to below 1, got ${value}`);
}

export function assertCosts(costs: FlipCosts): void {
    for (const key of ["purchaseTaxRate", "feeRate", "feeRateAboveLimit", "buyerTaxRate", "promotedRate"] as const) assertRate(key, costs[key]);
    for (const key of ["unquotedShippingCents", "feeTierLimitCents", "orderFeeCents", "smallOrderFeeCents", "smallOrderLimitCents"] as const) assertCents(key, costs[key]);
    assertCents("shipOutCents.raw", costs.shipOutCents.raw);
    assertCents("shipOutCents.graded", costs.shipOutCents.graded);
}

export function assertTargets(targets: FlipTargets): void {
    assertCents("minProfitCents", targets.minProfitCents);
    if (!Number.isFinite(targets.minReturn) || targets.minReturn < 0) throw new RangeError(`minReturn must be 0 or more, got ${targets.minReturn}`);
    if (!Number.isFinite(targets.sellWithinDays) || targets.sellWithinDays <= 0) throw new RangeError(`sellWithinDays must be above 0, got ${targets.sellWithinDays}`);
}

/**
 * How far below the estimate a resale is planned for, as a share of it. More
 * matching sales make a firmer estimate, so they need less room.
 */
export interface ResaleRoom { firmSales: Record<CardKind, number>; firm: Record<CardKind, number>; thin: Record<CardKind, number> }

export const RESALE_ROOM: ResaleRoom = { firmSales: { raw: 10, graded: 5 }, firm: { raw: 0.12, graded: 0.08 }, thin: { raw: 0.17, graded: 0.19 } };

export function roomFor(kind: CardKind, sales: number, room: ResaleRoom = RESALE_ROOM): number {
    const share = (sales >= room.firmSales[kind] ? room.firm : room.thin)[kind];
    assertRate("resale room", share);
    return share;
}
