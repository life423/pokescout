import type { FlipCard, FlipMarket } from "./calculators/market.ts";

/** The flips the server's own watch for new listings has found. It reads what's saved and spends nothing. */
export const NEW_QUERY = "New listings";
export const isNewQuery = (query: string) => query.trim().toLowerCase() === NEW_QUERY.toLowerCase();

/** The search that starts from fast-selling cards instead of a set. "Popular cards 2" is its next batch. */
export const POPULAR_QUERY = "Popular cards";
export function popularBatch(query: string): number | null {
    const match = /^popular cards(?: ([1-9]\d?))?$/i.exec(query.trim());
    return match ? Number(match[1] ?? 1) : null;
}
export const popularQuery = (batch: number) => batch > 1 ? `${POPULAR_QUERY} ${batch}` : POPULAR_QUERY;

/** The parts of a flip search, in the order they happen. */
export const FLIP_STAGES = ["listings", "prices", "photos"] as const;
export type FlipStage = typeof FLIP_STAGES[number];
/** Where a running search is. Each one is complete in itself, so a missed one costs nothing. */
export interface FlipProgress {
    stage: FlipStage;
    /** Cards whose listings get read (0 until they're found), how many have been, and the listings seen. */
    cards: number;
    read: number;
    listings: number;
    /** Cards worth pricing in this round, and how many are done. */
    toPrice: number;
    priced: number;
    /** Copies cheap enough to be a flip, and the photo checks that settle it. */
    underLimit: number;
    toCheck: number;
    checked: number;
    /** The card being worked on. */
    now: { name: string; imageUrl: string | null } | null;
    /** Cards with a copy that passed every check so far: what the search would answer if it stopped here. */
    flips: FlipCard[];
}
/** One line of a streamed search: its id, for stopping it, then progress, then the answer or why there is none. */
export type FlipEvent = { id: string } | { progress: FlipProgress } | { market: FlipMarket } | { error: string; code?: string };
