import type { CheckedSale } from "./market-value.ts";
import type { CardKind, FlipCosts } from "./calculators/costs.ts";
import { deliveredValue, marketValue, netProceeds, type DeliveredValue, type MarketValue, type NetProceeds } from "./price-basis.ts";
import { kindPrice, offerShare, type Era, type KindRules, type OfferRule } from "./sale-type-prices.ts";
import learned from "./sale-type-rules.json" with { type: "json" };
import { usualShipping } from "./usual-shipping.ts";

// The five estimates behind one condition's price. `standard` is the one shown; the rest are for where they fit: an auction's close,
// a flip's resale, an offer. All are item prices, except the proceeds.

export interface SaleEstimates {
    /** A finished Buy It Now listing with the usual mix of offers: our price, unchanged. */
    standard: MarketValue;
    /** The same with the usual shipping added, for comparing with a listing's delivered price. */
    standardDelivered: DeliveredValue;
    straight: MarketValue;
    negotiated: MarketValue;
    auction: MarketValue;
    /** What the seller keeps from a typical auction, the way of selling that is over within ten days. The average close would be the
     * better expectation, but a few costly cards decide it in the saved sales, so it can't be told yet. */
    quickSale: NetProceeds;
    /** The chance that a Buy It Now sale of it ends in an accepted offer. */
    offerChance: number;
    /** The card's own sales behind each. */
    sales: { straight: number; negotiated: number; auction: number };
}

export function saleEstimates(input: { market: number; era: Era; sales: readonly CheckedSale[]; day: string; rules?: KindRules; offers?: OfferRule; kind?: CardKind; costs?: FlipCosts }): SaleEstimates | null {
    const { market, era, sales, day, rules = learned.rules, offers = learned.offers, kind = "raw", costs } = input;
    if (!Number.isFinite(market) || market < 0.01) return null;
    const by = (type: Parameters<typeof kindPrice>[0]) => kindPrice(type, market, era, sales, day, rules);
    const straight = by("fixed_price"), negotiated = by("best_offer_accepted"), auction = by("auction");
    const value = (dollars: number) => marketValue(Math.max(1, Math.round(dollars * 100)));
    const delivered = (one: MarketValue) => deliveredValue(one, Math.round(usualShipping(one.cents / 100) * 100));
    return { standard: value(market), standardDelivered: delivered(value(market)), straight: value(straight.price), negotiated: value(negotiated.price), auction: value(auction.price),
        quickSale: netProceeds(delivered(value(auction.price)), kind, costs),
        offerChance: offerShare(sales, day, era, offers), sales: { straight: straight.sales, negotiated: negotiated.sales, auction: auction.sales } };
}
