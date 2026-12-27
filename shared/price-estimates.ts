import { AUCTION_FACTOR } from "./auctions/predict.ts";
import type { CheckedSale } from "./market-value.ts";
import type { CardKind, FlipCosts } from "./calculators/costs.ts";
import { marketValue, netProceeds, type DeliveredValue, type MarketValue, type NetProceeds } from "./price-basis.ts";
import { kindPrice, offerShare, type Era, type KindRules, type OfferRule } from "./sale-type-prices.ts";
import learned from "./sale-type-rules.json" with { type: "json" };
import { SHIPPING_LEARNED_THROUGH, withUsualShipping, type ShippingCurve } from "./usual-shipping.ts";

// The estimates behind one condition's price of an ungraded card. `standard` is the one shown; the rest are for where they fit:
// an auction's close, an offer, a quick sale. All are item prices, except the delivered value and the proceeds.

export interface SaleEstimates {
    /** A finished Buy It Now listing with the usual mix of offers: our price, unchanged. */
    standard: MarketValue;
    /** The same with the usual shipping added, for comparing with a listing's delivered price. */
    standardDelivered: DeliveredValue;
    straight: MarketValue;
    /** What an accepted offer brings, once it is known to be one. */
    negotiated: MarketValue;
    /** The auction page's own share of our price. The learned auction rule isn't proven better, so it stays out until it is. */
    auction: MarketValue;
    /** What the seller can expect to keep from selling within ten days: the average auction after costs. Nothing is counted for
     * shipping the buyer may pay, because what auction buyers pay for it was never measured. */
    quickSale: NetProceeds;
    /** The chance that a Buy It Now sale of it ends in an accepted offer. */
    offerChance: number;
    /** The card's own sales behind each. */
    sales: { straight: number; negotiated: number };
}

/** Everything that was learned from past sales, and the newest sale in it. */
export interface LearnedRules { through: string; rules: KindRules; offers: OfferRule; auctionAverage: number; shipping?: ShippingCurve }
const LEARNED: LearnedRules = { through: [learned.learnedThrough, SHIPPING_LEARNED_THROUGH].sort().at(-1)!, rules: learned.rules, offers: learned.offers, auctionAverage: learned.auctionAverage };

/** Null for a slab, because all of this was learned from ungraded cards, and null without a price. A past day needs rules learned
 * before it, so the saved ones are refused there: they know what came later. */
export function saleEstimates(input: { kind: CardKind; market: number; era: Era; sales: readonly CheckedSale[]; day: string; costs?: FlipCosts; learned?: LearnedRules }): SaleEstimates | null {
    const { kind, market, era, sales, day, costs, learned: { through, rules, offers, auctionAverage, shipping } = LEARNED } = input;
    if (kind !== "raw" || !Number.isFinite(market) || market < 0.01) return null;
    if (day <= through) throw new RangeError(`An estimate for ${day} can't use rules learned from sales up to ${through}.`);
    const value = (dollars: number) => marketValue(Math.max(1, Math.round(dollars * 100)));
    const straight = kindPrice("fixed_price", market, era, sales, day, rules), negotiated = kindPrice("best_offer_accepted", market, era, sales, day, rules);
    const standard = value(market), auction = value(market * AUCTION_FACTOR);
    return { standard, standardDelivered: withUsualShipping(standard, shipping), straight: value(straight.price), negotiated: value(negotiated.price), auction,
        quickSale: netProceeds(value(market * auctionAverage), kind, costs), offerChance: offerShare(sales, day, era, offers), sales: { straight: straight.sales, negotiated: negotiated.sales } };
}
