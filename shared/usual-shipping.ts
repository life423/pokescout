import type { DeliveredValue, MarketValue } from "./price-basis.ts";
import { deliveredValue } from "./price-basis.ts";
import learned from "./usual-shipping.json" with { type: "json" };

// The shipping a buyer usually pays at each price, learned by scripts/value/learn-usual-shipping.ts from copies that sold while we had their listing.
// Sold copies come without their shipping, so our prices leave it out, while a listing's cost includes it. Adding the usual
// shipping to our value lets the two be compared. It never stands in for a listing's own shipping: that stays unknown until quoted.

/** Dollars, from the lowest price to the highest. */
export type ShippingCurve = { price: number; shipping: number }[];

/** The line at a price: straight between its points on a scale of ratios, flat beyond its ends. */
export function curveAt(curve: ShippingCurve, price: number): number {
    const after = curve.findIndex(point => point.price >= price);
    if (after === 0) return curve[0]!.shipping;
    if (after < 0) return curve.at(-1)!.shipping;
    const low = curve[after - 1]!, high = curve[after]!;
    return low.shipping + (high.shipping - low.shipping) * Math.log(price / low.price) / Math.log(high.price / low.price);
}

/** The newest sale behind the line. A price for a past day may not use it: it knows what came later. */
export const SHIPPING_LEARNED_THROUGH = learned.through;

/** The usual shipping in dollars for an ungraded card worth this much, for any worth above zero. Not rounded: worth plus this never
 * falls as worth rises. */
export const usualShipping = (worth: number, curve: ShippingCurve = learned.curve) => curveAt(curve, worth);

/** What a buyer usually pays in all for a card worth this much. An estimate, for comparing with a listing's delivered price. */
export const withUsualShipping = (value: MarketValue, curve?: ShippingCurve): DeliveredValue =>
    deliveredValue(value, Math.round(usualShipping(value.cents / 100, curve) * 100));
