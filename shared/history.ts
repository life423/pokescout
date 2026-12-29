import type { CardPrices, CardValue } from "./market-value.ts";
import type { CardSearchRequest } from "./card-search.ts";
import type { FlipMarket } from "./calculators/market.ts";
import type { AreaNote } from "./copy-evidence.ts";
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
    /** What else was asked for that the detail leaves out, such as "Up to $20". Set on searches that aren't part of a card's line, so two of them never look the same. */
    limits?: string;
    /** The same for auction searches that asked for exactly the same. Without it, as when the time window wasn't saved, one is never joined with another. */
    same?: string;
    /** Set on an archived one, which the list shows only in the archive or in a search. */
    archived?: true;
    /** The newest lookup of the other kind for the same card in the same condition: a Find search's price check, or the other way round. */
    also?: Omit<HistoryEntry, "also" | "ids">;
    /** Every lookup this line stands for, itself included. Left out when it is the only one. */
    ids?: string[];
    result:
        /** `bestCents` is left out of what the app is sent once its listing may no longer be shown (listingsShown). */
        | { kind: "find"; bestCents: number | null; copies: number }
        | { kind: "auctions"; auctions: number; /** Null when it wasn't saved. */ windowHours: number | null }
        /** A Find search that ended without an answer. */
        | { kind: "unfinished" }
        /** Pokescout's own price leads the page; it needs one condition or grade. */
        | { kind: "value"; pokescoutCents: number | null; tcgplayerCents: number | null; estimateCents: number | null }
        | { kind: "flip"; flips: number; bestProfitCents: number | null }
        /** `condition` as the page names it. */
        | { kind: "grade"; psa: number | null; cgc: number | null; condition?: string | null };
}

/** One of the best copies a finished Find search showed. */
export interface PastCopy {
    /** Saved only for raw picks that passed the cited seller-back check. */
    assessedBack?: true;
    itemId: string;
    title: string;
    url: string;
    imageUrl: string | null;
    condition: string | null;
    /** The condition the seller chose on eBay, which may disagree with their title. */
    sellerCondition?: string;
    /** Photo estimates, or the slab's printed grade. */
    psa: number | null;
    cgc: number | null;
    slab: string | null;
    /** With shipping. */
    totalCents: number;
    /** What the listing's words and photos were when it was graded (search/listing-source.ts). */
    fingerprint?: string;
    /** Every seller photo, the front first. */
    photos?: { url: string; caption?: string }[];
    /** What our check found. `photos` are places in the photos above. A slab has only its holder's warning. */
    notes?: { summary: string | null; warning: string | null; areas: (AreaNote & { photos: number[] })[] };
}
export type PastSearch =
    | { kind: "find"; criteria: CardSearchRequest; searched: number; complete: boolean; copies: PastCopy[] }
    /** Bids move by the minute, so an auction search keeps what was asked and how many there were, never the auctions. */
    | { kind: "auctions"; criteria: CardSearchRequest; catalogId: string | null; windowHours: number | null; auctions: number; complete: boolean }
    /** `reason` is what the page said. `refused`: its words weren't understood, so they are to be changed before trying again. */
    | { kind: "unfinished"; criteria: CardSearchRequest; reason: string; refused?: true }
    | { kind: "value"; value: Pick<CardValue, "printing" | "target" | "estimate" | "conditions" | "sold" | "pokescout" | "checkedAt"> & Pick<CardPrices, "tcgplayer"> }
    | { kind: "flip"; query: string; market: FlipMarket };
/** eBay's API terms (section 8.1(c)) don't allow showing a listing from data more than six hours old. */
export const LISTINGS_SHOWN_MS = 6 * 60 * 60_000;
export const listingsShown = (readAt: string, now = Date.now()) => now - Date.parse(readAt) < LISTINGS_SHOWN_MS;
export interface PastSearchDetails {
    entry: HistoryEntry;
    search: PastSearch;
    /** The eBay copies are too old to show, so the entry opens as its summary. */
    listingsExpired: boolean;
}

/** What eBay says now about a copy a recent search showed. "gone": eBay no longer offers it, without saying whether it sold.
 * "changed": its words or photos are different, so our grade no longer fits it. "unknown": it couldn't be read this time. */
export type CopyNow = { itemId: string } & ({ state: "here"; totalCents: number } | { state: "gone" | "changed" | "unknown" });
export interface Recheck { copies: CopyNow[] }

/** Archived ones wait in the archive. Deleted ones are hidden. */
export type PutAway = "archived" | "deleted";
/** Every line of the list, as its search box knows them. */
export interface HistoryCards { cards: (SavedCard & { kinds: HistoryKind[]; archived?: true })[] }
export interface HistoryPage {
    entries: HistoryEntry[];
    /** How many are in the archive. */
    archived: number;
    /** Pass as `before` for older entries; null at the end. */
    next: string | null;
}
