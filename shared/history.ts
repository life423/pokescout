import type { CardPrices, CardValue } from "./market-value.ts";
import type { CardSearchRequest } from "./card-search.ts";
import type { FlipMarket } from "./calculators/market.ts";
import type { SavedCard } from "./saved-words.ts";

// Past searches and grades: what a person looked up and what came back, exactly as it was then.
// Opening one never reads eBay, prices or AI again. Grades keep their own store (shared/collection/saved-grade.ts)
// and only join the list.

export const HISTORY_KINDS = ["find", "value", "flip", "grade"] as const;
export type HistoryKind = typeof HISTORY_KINDS[number];

/** Where the picture of a past Find search's card is, or null when the catalog has none. */
export interface HistoryPicture { url: string | null }

/** One line of the list. Prices are cents. */
export interface HistoryEntry {
    id: string;
    kind: HistoryKind;
    /** When it was checked. */
    at: string;
    name: string;
    /** Set, number, and the condition or grade asked for. */
    detail: string;
    imageUrl: string | null;
    /** Set on an archived one, which the list shows only in the archive or in a search. */
    archived?: true;
    result:
        | { kind: "find"; bestCents: number | null; copies: number }
        | { kind: "auctions"; auctions: number; windowHours: number }
        /** Pokescout's own price leads the page; it needs one condition or grade. */
        | { kind: "value"; pokescoutCents: number | null; tcgplayerCents: number | null; estimateCents: number | null }
        | { kind: "flip"; flips: number; bestProfitCents: number | null }
        | { kind: "grade"; psa: number | null; cgc: number | null };
}

/** One of the best copies a finished Find search showed. */
export interface PastCopy {
    itemId: string;
    title: string;
    url: string;
    imageUrl: string | null;
    condition: string | null;
    /** Photo estimates, or the slab's printed grade. */
    psa: number | null;
    cgc: number | null;
    slab: string | null;
    /** With shipping. */
    totalCents: number;
}
export type PastSearch =
    | { kind: "find"; criteria: CardSearchRequest; searched: number; complete: boolean; copies: PastCopy[] }
    /** Bids move by the minute, so an auction search keeps what was asked and how many there were, never the auctions. */
    | { kind: "auctions"; criteria: CardSearchRequest; catalogId: string | null; windowHours: number; auctions: number; complete: boolean }
    | { kind: "value"; value: Pick<CardValue, "printing" | "target" | "estimate" | "conditions" | "sold" | "pokescout" | "checkedAt"> & Pick<CardPrices, "tcgplayer"> }
    | { kind: "flip"; query: string; market: FlipMarket };
/** eBay's API terms (section 8.1(c)) don't allow showing a listing from data more than six hours old. */
export const LISTINGS_SHOWN_MS = 6 * 60 * 60_000;
export interface PastSearchDetails {
    entry: HistoryEntry;
    search: PastSearch;
    /** The eBay copies are too old to show, so the entry opens as its summary. */
    listingsExpired: boolean;
}

/** Archived ones wait in the archive. Deleted ones are hidden. */
export type PutAway = "archived" | "deleted";
/** Every past search and grade, as its search box knows them. */
export interface HistoryCards { cards: (SavedCard & { kind: HistoryKind; archived?: true })[] }
export interface HistoryPage {
    entries: HistoryEntry[];
    /** How many are in the archive. */
    archived: number;
    /** Pass as `before` for older entries; null at the end. */
    next: string | null;
}
