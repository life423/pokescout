import { readCache, writeCache } from "../lib/cache.ts";
import { createKeyedLock } from "../lib/keyed-lock.ts";
import { AUCTION_FACTOR } from "../../shared/auctions/predict.ts";
import type { EndgameObservation } from "../../shared/auctions/endgame.ts";

// Auction snapshots: what an auctions search predicted for each auction it showed, and later the price
// the auction really ended at, so every prediction method can be scored on live auctions with the same
// numbers as the backtest (median miss, within 25%, lean, range coverage).
//
// Kept: the eBay item number and end time (to find the result), the photo check's grade, the PKMNPrices
// sold value, the prediction, and at each sighting the bidding (current bid, bid count, next bid, minutes
// left), which the end-game model (shared/auctions/endgame.ts) learns from. Andrew chose on Dec 21 2026 to
// build that model despite the eBay API License's line on modeling prices from eBay content, pending
// review. No seller, title, photo or shipping is kept. The final price comes from PKMNPrices' sold sales,
// which carry the eBay item number, when a later search of the same card reads them; no extra calls.
//
// Stored through the app cache (a file locally, the database when hosted), one record per catalog card.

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
    /** The bidding at each sighting, oldest first (at most OBSERVATION_LIMIT). */
    observations: BiddingObservation[];
    final: { price: number; soldOn: string; saleType: string | null } | null;
    status: "pending" | "settled" | "unmatched";
}
export interface Bidding { currentBid: number; bids: number; nextBid: number; minutesLeft: number }
export interface BiddingObservation extends Bidding { at: string }
export type AuctionSighting = Omit<AuctionSnapshot, "seenAt" | "sightings" | "method" | "observations" | "final" | "status"> & { bidding: Bidding; method?: string };
export interface SoldResult { itemId: string | null; price: number; soldOn: string; saleType: string | null }

interface Saved { version: 1; snapshots: AuctionSnapshot[] }
interface Index { version: 1; catalogIds: string[] }
export interface SnapshotStore { read(key: string): Promise<Saved | null>; write(key: string, value: Saved): Promise<void>; readIndex(): Promise<Index | null>; writeIndex(value: Index): Promise<void> }

export const SNAPSHOT_LIMIT = 500;
/** An auction with no sale this long after its end is left unscored: it went unsold, or PKMNPrices never collected it. */
export const UNMATCHED_AFTER_DAYS = 21;
export const CURRENT_METHOD = "factor-0.91";
export const OBSERVATION_LIMIT = 20;
/** Every catalog card with a snapshot log, so the end-game model can read them all. */
export const INDEX_KEY = "auction-snapshots:v1:index";
const DAY = 86_400_000;

export const snapshotKey = (catalogId: string) => `auction-snapshots:v1:${catalogId}`;
/** The item number inside a Browse id ("v1|123456789012|0"); variation listings have none. */
export const legacyItemId = (browseId: string) => /^v1\|(\d{9,15})\|0$/.exec(browseId)?.[1] ?? null;

const cacheStore: SnapshotStore = { read: key => readCache<Saved>(key, Infinity), write: (key, value) => writeCache(key, value),
    readIndex: () => readCache<Index>(INDEX_KEY, Infinity), writeIndex: value => writeCache(INDEX_KEY, value) };

export function createSnapshotLog(store: SnapshotStore = cacheStore, now = () => new Date()) {
    const locked = createKeyedLock();
    const load = async (key: string) => (await store.read(key))?.snapshots ?? [];
    return {
        read: async (catalogId: string) => (await store.read(snapshotKey(catalogId)))?.snapshots ?? null,
        /** Every snapshot of every card. */
        async all(): Promise<AuctionSnapshot[]> {
            const ids = (await store.readIndex())?.catalogIds ?? [];
            return (await Promise.all(ids.map(id => load(snapshotKey(id))))).flat();
        },
        /** Adds auctions a search showed. One snapshot per auction: the first prediction shown is the one scored. */
        record(catalogId: string, sightings: readonly AuctionSighting[]): Promise<void> {
            if (!sightings.length) return Promise.resolve();
            const key = snapshotKey(catalogId);
            return locked(key, async () => {
                const rows = await load(key), byItem = new Map(rows.map(row => [row.itemId, row]));
                const seenAt = now().toISOString();
                for (const { bidding, method, ...sighting } of sightings) {
                    const observation = { at: seenAt, ...bidding };
                    const known = byItem.get(sighting.itemId);
                    if (known) { known.sightings++; known.observations = [...known.observations, observation].slice(-OBSERVATION_LIMIT); continue; }
                    const row: AuctionSnapshot = { ...sighting, seenAt, sightings: 1, method: method ?? CURRENT_METHOD, observations: [observation], final: null, status: "pending" };
                    rows.push(row); byItem.set(row.itemId, row);
                }
                await store.write(key, { version: 1, snapshots: rows.slice(-SNAPSHOT_LIMIT) });
                await locked(INDEX_KEY, async () => {
                    const index = (await store.readIndex())?.catalogIds ?? [];
                    if (!index.includes(catalogId)) await store.writeIndex({ version: 1, catalogIds: [...index, catalogId] });
                });
            });
        },
        /** Fills in the final price of ended auctions from sold sales; returns how many settled. */
        settle(catalogId: string, sales: readonly SoldResult[]): Promise<number> {
            const key = snapshotKey(catalogId);
            return locked(key, async () => {
                const rows = await load(key);
                if (!rows.length) return 0;
                const sold = new Map(sales.filter(sale => sale.itemId && sale.price > 0).map(sale => [sale.itemId!, sale]));
                const time = now().getTime();
                let settled = 0, changed = false;
                for (const row of rows) {
                    if (row.status !== "pending") continue;
                    const ended = Date.parse(row.endTime);
                    if (!(ended <= time)) continue;
                    const sale = sold.get(row.itemId);
                    if (sale) { row.final = { price: sale.price, soldOn: sale.soldOn, saleType: sale.saleType }; row.status = "settled"; settled++; changed = true; }
                    else if (time - ended > UNMATCHED_AFTER_DAYS * DAY) { row.status = "unmatched"; changed = true; }
                }
                if (changed) await store.write(key, { version: 1, snapshots: rows });
                return settled;
            });
        },
    };
}
export const snapshotLog = createSnapshotLog();

const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** The backtest's numbers on settled snapshots: misses and lean as shares of the real price. */
export function scoreSnapshots(rows: readonly AuctionSnapshot[]) {
    const done = rows.filter(row => row.status === "settled" && row.final);
    if (!done.length) return { settled: 0, medianMiss: null, within25: null, bias: null, inRange: null };
    const lean = done.map(row => (row.predicted - row.final!.price) / row.final!.price), miss = lean.map(Math.abs);
    const ranged = done.filter(row => row.range);
    return {
        settled: done.length, medianMiss: median(miss), within25: miss.filter(value => value <= 0.25 + 1e-12).length / done.length, bias: median(lean),
        inRange: ranged.length ? ranged.filter(row => row.final!.price >= row.range!.low && row.final!.price <= row.range!.high).length / ranged.length : null,
    };
}

/** Each sighting of a settled auction as a training row for the end-game model. */
export function settledObservations(rows: readonly AuctionSnapshot[]): EndgameObservation[] {
    return rows.filter(row => row.status === "settled" && row.final && row.soldValue > 0).flatMap(row => (row.observations ?? []).map(observation => ({
        usual: row.soldValue * AUCTION_FACTOR, currentBid: observation.currentBid, bids: observation.bids, minutesLeft: observation.minutesLeft,
        nextBid: observation.nextBid, final: row.final!.price, seenAt: observation.at,
    })));
}
