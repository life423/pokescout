import type { ConditionCode } from "../photo-grade.ts";

export type MoverCondition = "all" | ConditionCode;
// Biggest movers: one daily snapshot of the English cards whose
// TCGplayer market price moved most. Shared by the server job, its router and
// the Movers page.

export const MOVER_WINDOWS = ["24h", "7d", "30d"] as const;
export const MOVER_DIRECTIONS = ["up", "down"] as const;
export type MoverWindow = typeof MOVER_WINDOWS[number];
export type MoverDirection = typeof MOVER_DIRECTIONS[number];
export type MoverListKey = `${MoverWindow}-${MoverDirection}`;

export interface MoverRow {
    allConditions?: true;
    condition?: ConditionCode;
    /** TCGplayer product id: the key Check value opens. */
    tcgplayerId: string;
    name: string;
    set: string;
    number: string | null;
    printing: string;
    /** Near Mint market price now, in dollars. */
    price: number;
    /** Near Mint market price at the start of the window, in dollars. */
    previousPrice: number;
    /** Percent change over the window, e.g. 12.5 for +12.5%. */
    changePct: number;
    /** Dollar change over the window (price - previousPrice). */
    changeUsd: number;
    /** Near Mint sales in the last 7 and 30 days. */
    sales7d: number;
    sales30d: number;
    /** That scan's 7-day counts were too low to use, so 30-day sales decided the lists and are the ones shown. */
    weekLow?: true;
    /** Optional 30-day price line, oldest first. */
    spark?: number[];
    /** The card's change in every window JustTCG reported, percent. Saved by scans from Dec 21, 2026. */
    moves?: Partial<Record<MoverWindow, number>>;
    /** 30-day Near Mint low, high and average, in dollars. */
    range30?: { low: number; high: number; avg: number };
    /** Near Mint prices for the 31 days ending on the snapshot's day (America/Chicago): prices[i] is
     * the price on `start` + i days, null where none is known. Filled from the daily scans' own
     * prices plus the window start prices JustTCG's changes give (1, 7 and 30 days back). */
    history?: { start: string; prices: (number | null)[] };
    /** Card picture from PKMNPrices, resolved during the daily scan. Missing: the page keeps its placeholder. */
    imageUrl?: string;
    /** A reviewed image matched to the complete printing when the snapshot is served. */
    referencePhotoUrl?: string;
}

/** A card as the price list names it: Check value opens on exactly this printing. */
export type ListedCard = Pick<MoverRow, "tcgplayerId" | "printing">;

export type MoverLists = Record<MoverListKey, MoverRow[]>;

export interface MoversSnapshot {
    version: 1;
    /** ISO time the scan finished. */
    generatedAt: string;
    source: "justtcg";
    lists: MoverLists;
    mixedLists?: MoverLists;
    conditionLists?: Partial<Record<Exclude<ConditionCode, "NM">, MoverLists>>;
    requestsUsed: number;
    /** How the whole scan moved, not only the cards on the lists. Kept for our records; no page shows it. */
    market?: MarketDay;
}

/** One group of cards' price changes since an earlier day, in percent. */
export interface MarketMove { cards: number; up: number; down: number; low: number; middle: number; high: number }
export interface MarketDay {
    day: string;
    /** By how many days back, then by price band ("all", "30-100", "100-500", "500+"). A day we didn't scan is left out. */
    moves: Record<string, Record<string, MarketMove>>;
}

export interface MoversResponse {
    archivedSubset?: boolean;
    /** A snapshot exists but cannot answer the selected condition and period. */
    conditionUnavailable?: boolean;
    /** Pending also covers unavailable lists for older clients. */
    status: "ready" | "pending";
    generatedAt: string | null;
    window: MoverWindow;
    direction: MoverDirection;
    minPrice: number;
    rows: MoverRow[];
}

export const listKey = (window: MoverWindow, direction: MoverDirection): MoverListKey => `${window}-${direction}`;
export const isMoverWindow = (value: unknown): value is MoverWindow => MOVER_WINDOWS.includes(value as MoverWindow);
export const isMoverDirection = (value: unknown): value is MoverDirection => MOVER_DIRECTIONS.includes(value as MoverDirection);
export function emptyLists(): MoverLists {
    const lists = {} as MoverLists;
    for (const window of MOVER_WINDOWS) for (const direction of MOVER_DIRECTIONS) lists[listKey(window, direction)] = [];
    return lists;
}
