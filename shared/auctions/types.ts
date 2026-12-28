import type { CardSearchRequest } from "../card-search.ts";
import type { AiCardCondition } from "../listing-review.ts";

// Auctions ending soon: photo-checked eBay auctions for one card, soonest first, each with
// the price it is likely to end around. The server does the work; the page shows what it sends.

/** The one-tap choices. People can also type their own number of hours. */
export const AUCTION_WINDOWS = [10, 12] as const;
/** eBay's longest auction runs 10 days. */
export const MAX_AUCTION_HOURS = 240;
/** The most auctions one search photo-checks: likely titles first, soonest first within them. */
export const AUCTION_REVIEW_LIMIT = 16;
export type AuctionWindow = number;
/** Whole hours from 1 to MAX_AUCTION_HOURS, or null. */
export const auctionWindow = (value: unknown): AuctionWindow | null =>
    typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_AUCTION_HOURS ? value : null;

export interface AuctionRequest {
    criteria: CardSearchRequest;
    /** The catalog printing the person picked in Find a card; prices come from its recent sales. */
    catalogId: string | null;
    windowHours: AuctionWindow;
    /** The permit from Find's interpretation step, so the search is charged once. */
    preparationId?: string;
    /** Listing IDs this page already checked. "Check more" is a new search, with its own limits, that leaves them out. */
    skip?: string[];
}

/** Presentation only. Never included in the prediction record or the model inputs. */
export interface AuctionEvidence {
    photoCondition: AiCardCondition | null;
    sellerCondition: AiCardCondition | "near-mint-or-better" | null;
    quoteAt: string | null;
    bidCountKnown: boolean;
    hasCurrentBid: boolean;
    nextSource: "listing" | "calculated" | "unknown";
    forecast: "supported" | "insufficient" | "printing" | "unavailable" | "unlinked" | "lookup-failed";
    salesUsed: number | null;
    windowDays: number | null;
}

export interface AuctionCard {
    id: string;
    url: string;
    title: string;
    image: string | null;
    endTime: string;
    /** Item price now: the current bid, or the opening price before any bid. */
    currentBid: number;
    bids: number;
    /** The lowest bid eBay will take next. */
    nextBid: number;
    /** Null when the seller didn't list shipping to the buyer's ZIP. Never treated as free. */
    shipping: number | null;
    seller: string | null;
    sellerFeedback: number | null;
    /** What the photo check found: "NM", "LP", … for raw cards, "PSA 8" for slabs. */
    grade: string;
    /** One condition below the one searched for, and costing less than it is worth there. Listed apart, never as a match. */
    oneLower?: boolean;
    /** What this printing recently sold for in this copy's own condition or grade. Null without a matching price. */
    worth?: number | null;
    /** Raw model output in dollars. Check evidence.forecast before presenting an estimate. */
    predicted: number | null;
    /** The next bid is already above what this card usually sells for at auction. */
    aboveUsual: boolean;
    /** Model range for the closing item price. Independent of the current and next bids. */
    range: { low: number; high: number } | null;
    evidence?: AuctionEvidence;
}

/** What bidding changes on a shown auction. */
export type AuctionBid = Pick<AuctionCard, "id" | "endTime" | "currentBid" | "bids" | "nextBid"> & Pick<AuctionEvidence, "quoteAt" | "bidCountKnown" | "hasCurrentBid" | "nextSource">;

/** Recent eBay sales of this printing, the base of every prediction on the page. */
export interface AuctionMarket {
    label: string;
    price: number | null;
    salesUsed: number;
    windowDays: number | null;
    /** Other conditions of the same printing (raw cards), for context. */
    others: { label: string; price: number }[];
}

/** Why a search stopped before checking every auction it found: eBay's limits, the search's AI budget,
 * or a run-wide failure (sign-in, storage, spending records). Never shown as "nothing found". */
export type AuctionStop = "ebay-limit" | "spending-limit" | "interrupted";

export type AuctionEvent =
    /** `at` is the server's clock: the page counts down by it, so a phone with the wrong time hides no live auction. */
    | { type: "started"; searchId: string; found: number; at: string }
    /** Newer bids for auctions already on the page, from the search "Check more" just ran. */
    | { type: "bids"; bids: AuctionBid[] }
    | { type: "market"; market: AuctionMarket | null }
    | { type: "checking"; total: number; done: number }
    /** A new auction, or the same one again once the stronger photo grade is in. */
    | { type: "auction"; auction: AuctionCard }
    /** The stronger look found that this auction is not what was asked for. */
    | { type: "removed"; id: string }
    /** What this search spent its checks on, and how many it found but had no checks left for. */
    | { type: "coverage"; checked: string[]; left: number }
    | { type: "done"; shown: number; checked: number; nextEndTime: string | null; stopped: AuctionStop | null }
    | { type: "error"; message: string; code?: "NO_SEARCHES_LEFT" | "EBAY_LIMIT" | "INPUT" };
