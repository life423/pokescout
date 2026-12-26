import { AUCTION_FACTOR, DEFAULT_SHARES, type AuctionShares } from "../../shared/auctions/predict.ts";
import type { LearnedRow } from "../../shared/auctions/learned.ts";
import { FEATURES } from "../../shared/auctions/model.ts";

// Auction snapshots: what an auctions search predicted for each auction it showed, and later the price
// the auction really ended at, so every prediction method can be scored on live auctions with the same
// numbers as the backtest (median miss, within 25%, lean, range coverage).
//
// Only our own data (Andrew, Dec 21 2026: nothing that comes through our eBay API key feeds a prediction):
// the auction's item number and end time (to match its result), the photo check's grade, the PKMNPrices
// sold value, the sales-history features the learned model uses (shared/auctions/model.ts, all from
// PKMNPrices sales) and the prediction. No bid, bid count, seller, title, photo or shipping is kept. The
// final price comes from PKMNPrices' sold sales, which carry the item number, when a later search of the
// same card reads them; no extra calls.
//
// The database keeps them (server/db/predictions.ts).

export interface AuctionSnapshot {
    /** eBay's item number (the digits of a Browse id). */
    itemId: string;
    /** The grade or condition the prediction priced: "PSA 9", "NM". */
    scope: string;
    grade: string;
    endTime: string;
    /** The PKMNPrices sold value the prediction started from. */
    soldValue: number;
    predicted: number;
    range: { low: number; high: number } | null;
    aboveUsual: boolean;
    /** When a search first showed it, and how many searches showed it. */
    seenAt: string;
    sightings: number;
    /** Which prediction method made `predicted`, so methods can be compared later. */
    method: string;
    /** The sales-history features at the first sighting (FEATURES order), or null when there were too few sales. */
    features: number[] | null;
    final: { price: number; soldOn: string; saleType: string | null } | null;
    status: "pending" | "settled" | "unmatched";
}
export type AuctionSighting = Omit<AuctionSnapshot, "seenAt" | "sightings" | "method" | "final" | "status"> & { method?: string };
export interface SoldResult { itemId: string | null; price: number; soldOn: string; saleType: string | null }

/** The plain method: sold value × AUCTION_FACTOR, or × the share measured from our own past auctions. */
export const FACTOR_METHOD = "factor-0.91";
export const SHARE_METHOD = "share-v1";
/** The item number inside a Browse id ("v1|123456789012|0"); variation listings have none. */
export const legacyItemId = (browseId: string) => /^v1\|(\d{9,15})\|0$/.exec(browseId)?.[1] ?? null;

/** Each settled auction with features as a training row for the learned model (first sighting only). Rows saved before
 * Dec 26 2026 end with a weekend feature that described the day of the search; it is left out. */
export function settledRows(rows: readonly AuctionSnapshot[], shares: AuctionShares = DEFAULT_SHARES): LearnedRow[] {
    const graded = FEATURES.indexOf("graded");
    return rows.filter(row => row.status === "settled" && row.final?.saleType === "auction" && row.soldValue > 0 && row.features).map(row => ({
        features: row.features!.slice(0, FEATURES.length), usual: row.soldValue * AUCTION_FACTOR,
        plain: row.soldValue * shares[row.features![graded] ? "graded" : "raw"].middle, final: row.final!.price, seenAt: row.seenAt, soldOn: row.final!.soldOn,
    }));
}
