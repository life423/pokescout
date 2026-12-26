import type { AiCardCondition } from "../listing-review.ts";
import type { ConditionCode } from "../photo-grade.ts";

/**
 * How an auction's ending price is predicted (approved by Andrew, Dec 20 2026):
 * the recent sold value of the same printing in the same condition or grade, times the
 * share of it that auctions close at. That share is measured from our own sales; until
 * there are enough, it is AUCTION_FACTOR. (The floor at eBay's next bid was dropped on Dec 21 2026: predictions use only our own data.)
 *
 * AUCTION_FACTOR comes from a backtest on 1,011 saved eBay auction sales (10 cards,
 * Sep 20 to Dec 19 2026): auctions ended about 9% under the all-sales value. On slabs
 * the typical miss was 13.5% with a +2% lean (plain sold value: 16.4%, +12% high).
 */
export const AUCTION_FACTOR = 0.91;

/** eBay US bid increments: the step above the current high bid. */
const INCREMENTS: readonly [below: number, step: number][] = [
    [1, 0.05], [5, 0.25], [25, 0.5], [100, 1], [250, 2.5], [500, 5], [1000, 10], [2500, 25], [5000, 50], [Infinity, 100],
];
const cents = (value: number) => Math.round(value * 100) / 100;

export function bidIncrement(price: number): number {
    return INCREMENTS.find(([below]) => price < below)![1];
}

/** The lowest bid eBay will take next. eBay's own figure wins when the listing has one. */
export function nextBid({ currentBid, bids, minimumBid }: { currentBid: number; bids: number; minimumBid?: number | null }): number {
    if (typeof minimumBid === "number" && Number.isFinite(minimumBid) && minimumBid > 0) return cents(minimumBid);
    return bids > 0 ? cents(currentBid + bidIncrement(currentBid)) : cents(currentBid);
}

/**
 * The range a prediction starts with: AUCTION_FACTOR times the 25th and 75th percentile of how far real
 * auctions landed from it, so about half end inside it. From the Dec 21 2026 time-split backtest on 534 saved
 * auction sales: slabs 0.89 to 1.13, raw cards 0.70 to 1.16 (raw prices spread wider).
 * The same backtest found that regression on the sales history (trend, auction gap, spread, volume,
 * price level, weekend) did not beat the plain factor.
 */
export const AUCTION_RANGE = { graded: [0.89, 1.13], raw: [0.7, 1.16] } as const;

/** What auctions close at as shares of the card's sold value: the middle one, and the range about half of them land in. */
export interface AuctionShare { middle: number; low: number; high: number }
export interface AuctionShares { graded: AuctionShare; raw: AuctionShare }
const usual = ([low, high]: readonly [number, number]): AuctionShare => ({ middle: AUCTION_FACTOR, low: AUCTION_FACTOR * low, high: AUCTION_FACTOR * high });
/** Used until enough of our own past auctions say otherwise (server/auctions/closing-share.ts). */
export const DEFAULT_SHARES: AuctionShares = { graded: usual(AUCTION_RANGE.graded), raw: usual(AUCTION_RANGE.raw) };

/** The likely ending item price and range, in whole dollars, from the sold value alone. Nulls without one.
 * Nothing from the eBay listing moves them (Dec 21 2026): the next bid is shown beside them, not used as a floor. */
export function predictEnd(soldValue: number | null, share: AuctionShare): { predicted: number | null; range: { low: number; high: number } | null } {
    if (soldValue === null || !Number.isFinite(soldValue) || soldValue <= 0) return { predicted: null, range: null };
    const [predicted, low, high] = [share.middle, share.low, share.high].map(part => Math.round(soldValue * part)) as [number, number, number];
    return { predicted, range: { low, high } };
}

const CODES: Record<AiCardCondition, ConditionCode> = {
    "mint": "NM", "near-mint": "NM", "lightly-played": "LP", "moderately-played": "MP", "heavily-played": "HP", "damaged": "DMG",
};
/** The photo check's condition as the short code Value prices by. */
export const conditionCode = (condition: AiCardCondition | null | undefined): ConditionCode | null => condition ? CODES[condition] : null;
