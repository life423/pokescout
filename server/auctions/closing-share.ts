import { auctionedPrintingSales } from "../db/predictions.ts";
import { DEFAULT_SHARES, type AuctionShare, type AuctionShares } from "../../shared/auctions/predict.ts";
import type { SoldSale } from "../../shared/market-value.ts";
import { createDailyFit, fitStore, type DailyFitDeps } from "./daily-fit.ts";
import { cleanSeries, valueOn } from "./past-auctions.ts";

// How much of a card's worth its auctions close at, measured daily from our own saved PKMNPrices sales: each auction of
// the last SHARE_DAYS against what the card was worth the day it ended. Slabs and ungraded cards are measured apart,
// because ungraded copies close further under. On past sales neither a share per card nor one per number of sales did
// better than these two. With too few auctions of a kind, DEFAULT_SHARES stands.

export const SHARE_DAYS = 90;
/** Fewer auctions than this, or from fewer cards, say more about those cards than about auctions. */
export const MIN_AUCTIONS = 100;
export const MIN_CARDS = 10;

export interface PrintingSale { printing: string; sale: SoldSale }
const DAY = 86_400_000;
const quantile = (sorted: readonly number[], q: number) => sorted[Math.floor(q * (sorted.length - 1))]!;

/** One kind's shares: the middle auction, and the range the middle half of them fell in. */
function shareOf(auctions: readonly { card: string; share: number }[], usual: AuctionShare): AuctionShare {
    if (auctions.length < MIN_AUCTIONS || new Set(auctions.map(row => row.card)).size < MIN_CARDS) return usual;
    const sorted = auctions.map(row => row.share).sort((a, b) => a - b);
    return { middle: quantile(sorted, 0.5), low: quantile(sorted, 0.25), high: quantile(sorted, 0.75) };
}

export async function measureShares(rows: readonly PrintingSale[], today: string): Promise<AuctionShares> {
    const series = new Map<string, { printing: string; scope: string; sales: SoldSale[] }>();
    for (const { printing, sale } of rows) {
        // A sale PKMNPrices didn't tie to one printing could be of another edition, and a qualified grade is its own market.
        if (sale.attribution !== "exact" || sale.qualifier) continue;
        const scope = sale.grader ? `${sale.grader}-${sale.grade}` : "raw", key = JSON.stringify([printing, scope]);
        const found = series.get(key);
        if (found) found.sales.push(sale); else series.set(key, { printing, scope, sales: [sale] });
    }
    const from = new Date(Date.parse(today) - SHARE_DAYS * DAY).toISOString().slice(0, 10);
    const graded: { card: string; share: number }[] = [], raw: typeof graded = [];
    for (const { printing, scope, sales } of series.values()) {
        // Searches go on while this runs.
        await new Promise(resolve => setImmediate(resolve));
        const clean = cleanSeries(scope, sales);
        for (const sale of clean) {
            if (sale.saleType !== "auction" || sale.soldOn < from || sale.soldOn >= today || sale.condition === "unknown") continue;
            const { price } = valueOn(scope, clean, sale.soldOn, sale.condition);
            if (price) (scope === "raw" ? raw : graded).push({ card: printing, share: sale.price / price });
        }
    }
    return { graded: shareOf(graded, DEFAULT_SHARES.graded), raw: shareOf(raw, DEFAULT_SHARES.raw) };
}

export type ShareDeps = Omit<DailyFitDeps<AuctionShares>, "make"> & { sales(): Promise<PrintingSale[]> };
export function createClosingShares({ sales, ...deps }: ShareDeps) {
    return createDailyFit<AuctionShares>({
        ...deps,
        async make() {
            const rows = await sales();
            return rows.length ? measureShares(rows, deps.now().toISOString().slice(0, 10)) : null;
        },
    }, () => DEFAULT_SHARES, { background: true });
}
export const closingShares = createClosingShares({ ...fitStore<AuctionShares>("auction-shares:v1"), sales: () => auctionedPrintingSales() });
