import type { AiCardCondition } from "../listing-review.ts";
import type { ConditionCode } from "../photo-grade.ts";

/**
 * How an auction's ending price is predicted (approved by Andrew, Dec 20 2026):
 * the recent sold value of the same printing in the same condition or grade, times
 * AUCTION_FACTOR, and never below the next bid eBay will take.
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

/** Likely ending item price, in whole dollars, and whether the next bid already passed it. */
export function predictEnd(soldValue: number | null, next: number): { predicted: number | null; aboveUsual: boolean } {
    if (soldValue === null || !Number.isFinite(soldValue) || soldValue <= 0) return { predicted: null, aboveUsual: false };
    const usual = soldValue * AUCTION_FACTOR;
    if (next > usual) return { predicted: Math.ceil(next), aboveUsual: true };
    return { predicted: Math.round(usual), aboveUsual: false };
}

const CODES: Record<AiCardCondition, ConditionCode> = {
    "mint": "NM", "near-mint": "NM", "lightly-played": "LP", "moderately-played": "MP", "heavily-played": "HP", "damaged": "DMG",
};
/** The photo check's condition as the short code Value prices by. */
export const conditionCode = (condition: AiCardCondition | null | undefined): ConditionCode | null => condition ? CODES[condition] : null;
