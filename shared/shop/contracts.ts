import type { ConditionCode } from "../photo-grade.ts";
import type { Cents } from "./money.ts";

// Input contracts for the in-store offer. The eBay side comes straight from
// Value's active-market contracts; the shop side adds the card's condition, the
// Pokescout price it starts from, and sales tax. Every amount is whole US cents
// and every time an ISO 8601 string.

export type { ActiveMarket, CheckedCopy, Grader, ValueBand } from "../active-market.ts";
export type { ConditionCode };
import type { ValueBand } from "../active-market.ts";

/**
 * The Pokescout price the offer starts from, for one band. It carries its band,
 * so a price for NM can never be paired with LP copies after a chip changes.
 */
export interface PokescoutReference {
    band: ValueBand;
    cents: Cents;
    /** Pokescout marks a price estimated when few sales sit behind it. */
    estimated: boolean;
    salesUsed: number;
}

/**
 * The shop's own card: the band being priced, the scan's condition range
 * (["NM","LP"] when one photo can't tell), and where the condition came from:
 * a photo read, a slab label, or the buyer's own choice of chip.
 */
export interface ShopCardCondition {
    band: ValueBand;
    range: [ConditionCode, ConditionCode] | null;
    source: "photo" | "label" | "user";
}

/**
 * Sales tax at the buyer's location. Rates are decimals (0.0825 for 8.25%).
 * `shopRate` is 0 when the shop charges no tax (cash sale, tax-free state);
 * `ebayRate` is what eBay collects at the buyer's ZIP.
 */
export interface TaxContext {
    shopRate: number;
    ebayRate: number;
    /** Whether the buyer's state taxes shipping on eBay orders. */
    ebayTaxesShipping: boolean;
}

/** How hard the buyer wants to bargain. Changes the opening offer, never the most to pay. */
export type OfferStance = "quick" | "fair" | "firm";

/** The parts of a delivered eBay price, as the offer and tax math need them. */
export interface DeliveredPrice { itemCents: Cents; shippingCents: Cents; importCents: Cents; totalCents: Cents }
