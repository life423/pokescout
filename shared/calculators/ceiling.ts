import { daysToSell, mostToPay, saleProceeds, type ResaleEstimate } from "./flip.ts";
import { FLIP_COSTS, FLIP_TARGETS, roomFor, type CardKind, type Cents, type FlipCosts, type FlipTargets } from "./costs.ts";

// The most worth paying for one card in one condition, from a resale price
// already known. Flip uses this before any live eBay call.

export interface BuyCeiling {
    resaleCents: Cents;
    sales: number;
    windowDays: number;
    /** Days until one copy sells at the recorded pace; null when there is no pace. */
    salesVelocityDays: number | null;
    /** Delivered price where the estimated resale still breaks even. */
    breakEvenCents: Cents | null;
    /** Delivered price that still meets the goals after fees, tax, postage and resale room. */
    maxBuyCents: Cents | null;
}

/** Best Offer listings can ask this much over the buy ceiling and still come down to it. */
export const OFFER_CEILING = 1.15;

export function buyCeiling(resale: ResaleEstimate, kind: CardKind, costs: FlipCosts = FLIP_COSTS, targets: FlipTargets = FLIP_TARGETS): BuyCeiling {
    const room = roomFor(kind, resale.sales);
    const cautious = saleProceeds(Math.floor(resale.cents * (1 - room)), kind, costs);
    const full = saleProceeds(resale.cents, kind, costs);
    return {
        resaleCents: resale.cents,
        sales: resale.sales,
        windowDays: resale.windowDays,
        salesVelocityDays: daysToSell(resale, 0),
        breakEvenCents: mostToPay(full.keepCents, 0, 0, costs, { ...targets, minProfitCents: 0, minReturn: 0 }),
        maxBuyCents: mostToPay(cautious.keepCents, 0, 0, costs, targets),
    };
}

/** A catalog guide price, treated as a firm estimate so the ceiling can be set before sales are read. */
export function ceilingFromGuide(guideDollars: number, kind: CardKind, costs: FlipCosts = FLIP_COSTS, targets: FlipTargets = FLIP_TARGETS, sales = kind === "raw" ? 10 : 5): BuyCeiling {
    return buyCeiling({ cents: Math.round(guideDollars * 100), source: "guide", sales, windowDays: 30 }, kind, costs, targets);
}

/** True when this ceiling can still produce a flip inside the wait the user asked for. */
export function ceilingFits(ceiling: BuyCeiling, targets: FlipTargets = FLIP_TARGETS): boolean {
    if (ceiling.maxBuyCents === null) return false;
    if (ceiling.salesVelocityDays !== null && ceiling.salesVelocityDays > targets.sellWithinDays) return false;
    return true;
}

/** Highest item price eBay should return: Buy It Now at the ceiling, Best Offer a little above it. */
export function ebayPriceCap(maxBuyCents: Cents, acceptsOffers = true): Cents {
    return acceptsOffers ? Math.ceil(maxBuyCents * OFFER_CEILING) : maxBuyCents;
}
