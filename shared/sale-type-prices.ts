import type { CheckedSale, SaleType } from "./market-value.ts";
import { pickSales, priceOn } from "./sale-price.ts";

// One condition's price by how it sells: straight Buy It Now, an accepted offer, or an auction. Each starts from the market value
// and moves by how far that kind of sale usually lands from it. The usual distance is learned from all cards of the same age
// (sale-type-fit.ts), and the card's own sales of that kind pull it toward theirs, more of them pulling harder.
//
// The market value stays the one main price. These say what to expect once the way of selling is known: a finished listing's
// price must never be forecast from the fact that its buyer's offer was accepted, because nobody knows that beforehand.

export const SELLING_KINDS = ["fixed_price", "best_offer_accepted", "auction"] as const satisfies readonly SaleType[];
export type Era = "older" | "modern";

/** What was learned about one kind of sale. */
export interface KindRule {
    /** The usual distance from the market value, as a natural log: -0.08 is about 8% under it. */
    usual: Record<Era, number>;
    /** The card's own sales of this kind count half once there are this many. Null when they were found to add nothing. */
    half: number | null;
}
export type KindRules = Record<SaleType, KindRule>;

export interface KindPrice {
    kind: SaleType;
    /** Dollars, the item alone. */
    price: number;
    /** The card's own sales of this kind behind it. With none, the price rests on how other cards sell. */
    sales: number;
}

/** What a copy sells for by one way of selling. `sales` are one condition's (salesToPrice). Only those from before `day`
 * count: a sale's date has no time, so one from the same day may have come later. */
export function kindPrice(kind: SaleType, market: number, era: Era, sales: readonly CheckedSale[], day: string, rules: KindRules): KindPrice {
    const rule = rules[kind], own = pickSales(sales.filter(sale => sale.saleType === kind && sale.soldOn < day), day).used, sold = priceOn(own, day);
    const usual = rule.usual[era], share = sold && rule.half !== null ? sold.count / (sold.count + rule.half || 1) : 0;
    const price = market * Math.exp(share ? usual + share * (Math.log(sold!.price / market) - usual) : usual);
    return { kind, price, sales: own.length };
}

/** How often Buy It Now listings end in an accepted offer. `half` is as in KindRule. */
export interface OfferRule { usual: Record<Era, number>; half: number | null }

/** The chance that a card's next Buy It Now sale ends in an accepted offer, from sales finished before `day`. This is known before a
 * sale, unlike whether that sale will be one of them. */
export function offerShare(sales: readonly CheckedSale[], day: string, era: Era, { usual, half }: OfferRule): number {
    if (half === null) return usual[era];
    const { used } = pickSales(sales.filter(sale => sale.soldOn < day && (sale.saleType === "fixed_price" || sale.saleType === "best_offer_accepted")), day);
    return (used.filter(sale => sale.saleType === "best_offer_accepted").length + half * usual[era]) / (used.length + half);
}
