import { taxedCents } from "../money.ts";
import { assertCents, assertCosts, assertTargets, FLIP_COSTS, FLIP_TARGETS, RESALE_ROOM, roomFor, type CardKind, type Cents, type FlipCosts, type FlipTargets, type ResaleRoom } from "./costs.ts";

// Buy a copy now, resell it on eBay: what it costs, what you keep, and the most
// worth paying. Pure and provider-free. All arithmetic is exact until each
// real charge is rounded once, so a price at the limit always meets the targets.

const MILLION = 1_000_000n;
/** A decimal rate as whole parts per million: 0.1325 is 132,500. */
const ppm = (rate: number): bigint => BigInt(Math.round(rate * 1e6));

/** eBay's fee on one sale. The rate applies to all the buyer pays, sales tax included. */
export function sellingFee(saleCents: Cents, costs: FlipCosts = FLIP_COSTS): Cents {
    assertCents("sale price", saleCents);
    assertCosts(costs);
    // Cents scaled by a million, so the buyer's tax stays exact.
    const total = BigInt(saleCents) * (MILLION + ppm(costs.buyerTaxRate));
    const limit = BigInt(costs.feeTierLimitCents) * MILLION;
    const lower = total < limit ? total : limit;
    const scaled = lower * ppm(costs.feeRate) + (total - lower) * ppm(costs.feeRateAboveLimit) + total * ppm(costs.promotedRate);
    const scale = MILLION * MILLION;
    const percentFee = Number((scaled + scale / 2n) / scale);
    return percentFee + (total <= BigInt(costs.smallOrderLimitCents) * MILLION ? costs.smallOrderFeeCents : costs.orderFeeCents);
}

export interface SaleProceeds { saleCents: Cents; feeCents: Cents; shipOutCents: Cents; /** What you keep; negative when a cheap card costs more to sell than it brings in. */ keepCents: number }

export function saleProceeds(saleCents: Cents, kind: CardKind, costs: FlipCosts = FLIP_COSTS): SaleProceeds {
    const feeCents = sellingFee(saleCents, costs), shipOutCents = costs.shipOutCents[kind];
    return { saleCents, feeCents, shipOutCents, keepCents: saleCents - feeCents - shipOutCents };
}

export interface PurchaseCost { itemCents: Cents; shippingCents: Cents; importCents: Cents; taxCents: Cents; totalCents: Cents }

/** Everything paid for a copy. Import charges are already final, so they aren't taxed again. */
export function purchaseCost(itemCents: Cents, shippingCents: Cents, importCents: Cents = 0, costs: FlipCosts = FLIP_COSTS): PurchaseCost {
    assertCents("item price", itemCents);
    assertCents("shipping", shippingCents);
    assertCents("import charges", importCents);
    const taxed = taxedCents(itemCents + shippingCents, costs.purchaseTaxRate);
    return { itemCents, shippingCents, importCents, taxCents: taxed - itemCents - shippingCents, totalCents: taxed + importCents };
}

/** Both targets, with an actual profit required even when they are zero. */
export function meetsTargets(keepCents: number, costCents: Cents, targets: FlipTargets): boolean {
    const profit = keepCents - costCents;
    return profit > 0 && profit >= targets.minProfitCents
        && BigInt(profit) * MILLION >= BigInt(costCents) * ppm(targets.minReturn);
}

/** The highest item price that still meets both targets, or null when none does. */
export function mostToPay(keepCents: number, shippingCents: Cents, importCents: Cents = 0, costs: FlipCosts = FLIP_COSTS, targets: FlipTargets = FLIP_TARGETS): Cents | null {
    let low = 1, high = keepCents, best: Cents | null = null;
    while (low <= high) {
        const item = low + Math.floor((high - low) / 2);
        if (meetsTargets(keepCents, purchaseCost(item, shippingCents, importCents, costs).totalCents, targets)) { best = item; low = item + 1; }
        else high = item - 1;
    }
    return best;
}

/**
 * What the card should resell for. Any price formula can supply this: the
 * calculator only reads the number, and `source` says where it came from.
 */
export interface ResaleEstimate {
    cents: Cents;
    source: string;
    /** Matching eBay sales seen in the window: same printing and same condition or grade. */
    sales: number;
    windowDays: number;
    /** Sales in the same window whose titles give no condition but that were probably in this one. They set how fast a copy sells, never its price. */
    likelySales?: number;
}

export interface FlipCopy {
    itemId: string;
    itemCents: Cents;
    /** Null when the listing hasn't quoted shipping. */
    shippingCents: Cents | null;
    importCents?: Cents;
    kind: CardKind;
    acceptsOffers: boolean;
}

export interface FlipInput {
    copy: FlipCopy;
    resale: ResaleEstimate;
    /** Delivered prices of the other matching copies for sale now. Those under the resale price sell before yours. */
    otherAsksCents?: readonly Cents[];
}

export interface OfferPlan { openCents: Cents; limitCents: Cents }

/** The furthest under asking an offer may go. Of 19 accepted offers with a known asking price, 10 were more than 15% under it. */
export const MAX_OFFER_DISCOUNT = 0.25;
const OPENING_DISCOUNT = 0.1;
/** Where an offer opens when asking is over the limit. It only goes lower when the limit does, since a deep opening reads as a lowball. */
const OVER_LIMIT_DISCOUNT = 0.15;

/** Whole steps that grow with the price, so an offer looks deliberate. */
const offerStep = (cents: Cents): Cents => cents < 5_000 ? 100 : cents < 20_000 ? 500 : cents < 100_000 ? 1_000 : 2_500;

/** What to offer, or null when the seller would have to drop further than an offer can ask. */
export function offerPlan(askingCents: Cents, limitCents: Cents | null): OfferPlan | null {
    assertCents("asking price", askingCents);
    if (limitCents === null) return null;
    const floor = Math.ceil(askingCents * (100 - MAX_OFFER_DISCOUNT * 100) / 100);
    if (limitCents < floor) return null;
    const under = (discount: number) => Math.floor(askingCents * (100 - discount * 100) / 100);
    const target = askingCents <= limitCents ? under(OPENING_DISCOUNT) : Math.max(floor, Math.min(limitCents, under(OVER_LIMIT_DISCOUNT)));
    const step = offerStep(target), down = target - target % step, up = down + step;
    // Round down, or up when that would pass the furthest discount, or keep the exact cents when neither fits.
    const openCents = down >= floor ? down : up <= limitCents && up < askingCents ? up : floor;
    return openCents < askingCents ? { openCents, limitCents: Math.min(limitCents, askingCents) } : null;
}

/**
 * Days until a copy sells at the going pace, when `ahead` cheaper copies sell
 * before it. Null without a recorded sale, because there is no pace to use.
 */
export function daysToSell(resale: Pick<ResaleEstimate, "sales" | "windowDays" | "likelySales">, ahead: number): number | null {
    if (resale.sales <= 0 || resale.windowDays <= 0) return null;
    return Math.ceil((ahead + 1) * resale.windowDays / (resale.sales + (resale.likelySales ?? 0)));
}

export type FlipVerdict = "buy" | "offer" | "price-too-high" | "too-slow";

export interface Flip {
    copy: FlipCopy;
    verdict: FlipVerdict;
    purchase: PurchaseCost;
    shippingAssumed: boolean;
    /** At the estimated resale price. */
    sale: SaleProceeds;
    /** At a lower price that leaves room for the estimate to be wrong. Targets and the most to pay use this one. */
    cautiousSale: SaleProceeds;
    /** Cheaper matching copies that buyers would take first. */
    cheaperCopies: number;
    profitCents: number;
    /** Profit over the full purchase cost. */
    returnRate: number;
    mostToPayCents: Cents | null;
    offer: OfferPlan | null;
    /** Profit when the seller takes the opening offer. */
    profitAtOfferCents: number | null;
    daysToSell: number | null;
}

export function flip({ copy, resale, otherAsksCents = [] }: FlipInput, costs: FlipCosts = FLIP_COSTS, targets: FlipTargets = FLIP_TARGETS, room: ResaleRoom = RESALE_ROOM): Flip {
    assertCosts(costs);
    assertTargets(targets);
    assertCents("resale price", resale.cents);
    for (const ask of otherAsksCents) assertCents("competing price", ask);
    // Cheaper copies don't lower the resale price; they lengthen the wait, and a long enough queue rules the flip out.
    const cheaperCopies = otherAsksCents.filter(ask => ask < resale.cents).length;
    const shippingAssumed = copy.shippingCents === null;
    const shipping = copy.shippingCents ?? costs.unquotedShippingCents;
    const imports = copy.importCents ?? 0;
    const sale = saleProceeds(resale.cents, copy.kind, costs);
    const cautiousSale = saleProceeds(Math.floor(resale.cents * (1 - roomFor(copy.kind, resale.sales, room))), copy.kind, costs);
    const purchase = purchaseCost(copy.itemCents, shipping, imports, costs);
    const mostToPayCents = mostToPay(cautiousSale.keepCents, shipping, imports, costs, targets);
    const offer = copy.acceptsOffers ? offerPlan(copy.itemCents, mostToPayCents) : null;
    const days = daysToSell(resale, cheaperCopies);
    const clears = meetsTargets(cautiousSale.keepCents, purchase.totalCents, targets);
    const verdict: FlipVerdict = !clears && !offer ? "price-too-high"
        : days === null || days > targets.sellWithinDays ? "too-slow"
        : clears ? "buy" : "offer";
    const profitCents = sale.keepCents - purchase.totalCents;
    return {
        copy, verdict, purchase, shippingAssumed, sale, cautiousSale, cheaperCopies, profitCents,
        returnRate: purchase.totalCents > 0 ? profitCents / purchase.totalCents : 0,
        mostToPayCents, offer,
        profitAtOfferCents: offer ? sale.keepCents - purchaseCost(offer.openCents, shipping, imports, costs).totalCents : null,
        daysToSell: days,
    };
}

export type FlipOrder = "profit" | "return" | "fastest";
const RANK: Record<FlipVerdict, number> = { buy: 0, offer: 1, "too-slow": 2, "price-too-high": 3 };

/** What a flip makes when bought the way it's suggested: at the opening offer when it needs one, else at the asking price. */
export function planned(f: Flip): { payCents: Cents; profitCents: number; returnRate: number } {
    if (f.verdict !== "offer" || !f.offer || f.profitAtOfferCents === null) return { payCents: f.copy.itemCents, profitCents: f.profitCents, returnRate: f.returnRate };
    return { payCents: f.offer.openCents, profitCents: f.profitAtOfferCents, returnRate: f.profitAtOfferCents / (f.sale.keepCents - f.profitAtOfferCents) };
}

/** Copies to buy now first, then ones worth an offer, each by the chosen order. */
export function rankFlips(flips: readonly Flip[], order: FlipOrder = "profit"): Flip[] {
    const compare: Record<FlipOrder, (a: Flip, b: Flip) => number> = {
        profit: (a, b) => planned(b).profitCents - planned(a).profitCents,
        return: (a, b) => planned(b).returnRate - planned(a).returnRate,
        fastest: (a, b) => (a.daysToSell ?? Number.MAX_SAFE_INTEGER) - (b.daysToSell ?? Number.MAX_SAFE_INTEGER),
    };
    return [...flips].sort((a, b) => RANK[a.verdict] - RANK[b.verdict] || compare[order](a, b)
        || compare.profit(a, b) || a.copy.itemId.localeCompare(b.copy.itemId));
}
