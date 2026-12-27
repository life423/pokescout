import { saleProceeds } from "./calculators/flip.ts";
import { assertCents, FLIP_COSTS, type CardKind, type Cents, type FlipCosts } from "./calculators/costs.ts";

// Four amounts that are easy to mix up, each with a type of its own so one can't be passed as another:
//  item price       what is paid for the card itself
//  delivered price  the item price plus shipping that was really quoted
//  market value     our own estimate of what a copy sells for, always an item price
//  net proceeds     what the seller keeps after fees and postage
// Shipping nobody quoted stays unknown. It is never read as free, and a delivered price can't be made from it. The usual
// shipping (usual-shipping.ts) can stand beside a market value, and what comes out says it is an estimate.

export type Shipping = { known: true; cents: Cents } | { known: false };
export const UNKNOWN_SHIPPING: Shipping = { known: false };

export interface ItemPrice { basis: "item"; cents: Cents }
export interface DeliveredPrice { basis: "delivered"; cents: Cents; item: ItemPrice; shippingCents: Cents }
export interface MarketValue { basis: "market-value"; cents: Cents }
/** A market value with the shipping a buyer usually pays added, so it can be compared with a delivered price. Always an estimate. */
export interface DeliveredValue { basis: "delivered-value"; cents: Cents; value: MarketValue; usualShippingCents: Cents }
export interface NetProceeds { basis: "net-proceeds"; /** Below zero when the card costs more to sell than it brings in. */ cents: number; sale: MarketValue | DeliveredValue; feeCents: Cents; postageCents: Cents }

/** Shipping from a dollar amount: missing, negative or unreadable means unknown, and only a real zero means free. */
export function shippingFrom(dollars: number | null | undefined): Shipping {
    if (typeof dollars !== "number" || !(dollars >= 0)) return UNKNOWN_SHIPPING;
    const cents = Math.round(dollars * 100);
    return Number.isSafeInteger(cents) && (cents > 0 || dollars === 0) ? { known: true, cents } : UNKNOWN_SHIPPING;
}

function amount(name: string, cents: Cents) {
    assertCents(name, cents);
    if (!cents) throw new RangeError(`${name} must be above zero.`);
    return cents;
}
export const itemPrice = (cents: Cents): ItemPrice => ({ basis: "item", cents: amount("item price", cents) });
export const marketValue = (cents: Cents): MarketValue => ({ basis: "market-value", cents: amount("market value", cents) });

/** What the buyer pays before tax. Null while the shipping is unknown. */
export function deliveredPrice(item: ItemPrice, shipping: Shipping): DeliveredPrice | null {
    if (!shipping.known) return null;
    assertCents("shipping", shipping.cents);
    return { basis: "delivered", cents: item.cents + shipping.cents, item, shippingCents: shipping.cents };
}

export function deliveredValue(value: MarketValue, usualShippingCents: Cents): DeliveredValue {
    assertCents("usual shipping", usualShippingCents);
    return { basis: "delivered-value", cents: value.cents + usualShippingCents, value, usualShippingCents };
}

/** What the seller keeps, by the flip calculator's own fees and postage. A market value means the listing ships free. A delivered
 * value means the buyer pays the usual shipping on top: the seller receives it, and eBay takes its fee on it too. */
export function netProceeds(sale: MarketValue | DeliveredValue, kind: CardKind, costs: FlipCosts = FLIP_COSTS): NetProceeds {
    const { feeCents, shipOutCents, keepCents } = saleProceeds(sale.cents, kind, costs);
    return { basis: "net-proceeds", cents: keepCents, sale, feeCents, postageCents: shipOutCents };
}
