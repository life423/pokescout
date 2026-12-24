import type { SoldSale } from "../../shared/market-value.ts";
import { buyCeiling, ceilingFits, ceilingFromGuide, type BuyCeiling } from "../../shared/calculators/ceiling.ts";
import { FLIP_DEFAULTS, rawPicks, wantsGraded, type FlipSettings } from "../../shared/calculators/market.ts";
import type { ResaleEstimate } from "../../shared/calculators/flip.ts";
import { readCache } from "../lib/cache.ts";
import { checkSales } from "../value/clean.ts";
import { estimateValue } from "../value/estimate.ts";
import { storeKey } from "../value/sales-store.ts";
import { MIN_SALES, resalePrices, type ResaleKey, type ResalePrices } from "./price.ts";
import type { FlipKind, FlipPrinting } from "./match.ts";
import type { FlipCandidate } from "./search.ts";

// Buy ceilings from PokéScout's saved sales and the catalog prices already in
// hand. Nothing here calls PKMNPrices or eBay.

export interface CeilingRow extends BuyCeiling {
    cardId: number;
    condition: ResaleKey;
    source: "saved" | "guide";
}

interface SavedSales { version: 1; sales: SoldSale[] }

export type PeekSales = (cardId: number, variant: string | null, target: FlipKind) => Promise<SoldSale[] | null>;

/** Sales already bought for this card, or null when none are saved. Never spends a credit. */
export const peekSavedSales: PeekSales = async (cardId, variant, target) => {
    try {
        const saved = await readCache<SavedSales>(storeKey({ cardId, variant, target: target.kind === "raw" ? { kind: "raw", condition: "any" } : target }), Infinity);
        return saved?.version === 1 && Array.isArray(saved.sales) ? saved.sales : null;
    } catch {
        return null;
    }
};

function fromSaved(printing: FlipPrinting["printing"], sales: SoldSale[], target: FlipKind, today: string): ResalePrices {
    const checked = checkSales(sales, printing, target.kind === "raw" ? { kind: "raw", condition: "any" } : target);
    if (target.kind === "graded") {
        const estimate = estimateValue(checked.map(sale => ({ ...sale })), target, today);
        return estimate.price === null || estimate.salesUsed < MIN_SALES ? {} : { slab: { cents: Math.round(estimate.price * 100), source: "pokescout", sales: estimate.salesUsed, windowDays: estimate.windowDays ?? 180 } };
    }
    const conditions = (["any", "NM", "LP", "MP", "HP", "DMG"] as const).map(condition => {
        const copy = checked.map(sale => ({ ...sale }));
        const each = estimateValue(copy, { kind: "raw", condition }, today);
        return { condition, price: each.price, estimated: each.estimated, salesUsed: each.salesUsed, windowDays: each.windowDays };
    });
    return resalePrices({ target: { kind: "raw", condition: "NM" }, conditions, sales: checked, salesCoverage: { sampled: sales.length, complete: true }, checkedAt: `${today}T00:00:00.000Z` } as never, today);
}

function guidePrices(entry: FlipPrinting, target: FlipKind, settings: FlipSettings): ResalePrices {
    if (target.kind === "graded") {
        const guide = entry.guide.NM ?? Math.max(0, ...Object.values(entry.guide));
        return guide ? { slab: { cents: Math.round(guide * 100), source: "guide", sales: 5, windowDays: 30 } } : {};
    }
    const prices: ResalePrices = {};
    for (const condition of rawPicks(settings.conditions)) {
        const guide = entry.guide[condition];
        if (guide) prices[condition] = { cents: Math.round(guide * 100), source: "guide", sales: 10, windowDays: 30 };
    }
    return prices;
}

function rowsFor(cardId: number, prices: ResalePrices, source: CeilingRow["source"], target: FlipKind, settings: FlipSettings): CeilingRow[] {
    const kind = target.kind === "graded" ? "graded" as const : "raw" as const;
    return (Object.entries(prices) as [ResaleKey, ResaleEstimate][]).flatMap(([condition, resale]) => {
        if (target.kind === "raw" && !(rawPicks(settings.conditions) as readonly string[]).includes(condition)) return [];
        if (target.kind === "graded" && condition !== "slab") return [];
        const ceiling = buyCeiling(resale, kind, settings.costs, settings.targets);
        return ceilingFits(ceiling, settings.targets) ? [{ ...ceiling, cardId, condition, source }] : [];
    });
}

/** One printing's ceilings: saved PokéScout sales first, catalog guide prices when none are saved. */
export async function printingCeilings(entry: FlipPrinting, target: FlipKind, settings: FlipSettings = FLIP_DEFAULTS, peek: PeekSales = peekSavedSales, today = new Date().toISOString().slice(0, 10)): Promise<CeilingRow[]> {
    const saved = await peek(entry.printing.cardId, entry.printing.variant, target);
    if (saved?.length) {
        const prices = fromSaved(entry.printing, saved, target, today);
        if (Object.keys(prices).length) return rowsFor(entry.printing.cardId, prices, "saved", target, settings);
        // Saved sales that never reach a price still tell us the card is too quiet to flip.
        return [];
    }
    return rowsFor(entry.printing.cardId, guidePrices(entry, target, settings), "guide", target, settings);
}

export async function cardCeilings(card: FlipCandidate, target: FlipKind, settings: FlipSettings = FLIP_DEFAULTS, peek: PeekSales = peekSavedSales, today?: string): Promise<CeilingRow[]> {
    const printings = card.printings.filter(({ printing }) => card.only?.includes(printing.variant) ?? true);
    return (await Promise.all(printings.map(entry => printingCeilings(entry, target, settings, peek, today)))).flat();
}

/** Cards that can still clear the goals in at least one chosen condition. */
export async function liquidCards(cards: readonly FlipCandidate[], target: FlipKind, settings: FlipSettings = FLIP_DEFAULTS, peek: PeekSales = peekSavedSales, today?: string): Promise<{ cards: FlipCandidate[]; ceilings: Map<number, CeilingRow[]> }> {
    const ceilings = new Map<number, CeilingRow[]>();
    const kept: FlipCandidate[] = [];
    for (const card of cards) {
        const rows = await cardCeilings(card, target, settings, peek, today);
        if (!rows.length) continue;
        ceilings.set(card.cardId, rows);
        kept.push(card);
    }
    return { cards: kept, ceilings };
}

export function bestCeiling(rows: readonly CeilingRow[]): CeilingRow | null {
    return rows.reduce<CeilingRow | null>((best, row) => !best || (row.maxBuyCents ?? 0) > (best.maxBuyCents ?? 0) ? row : best, null);
}

export function ceilingFor(rows: readonly CeilingRow[] | undefined, condition: ResaleKey): CeilingRow | null {
    return rows?.find(row => row.condition === condition) ?? null;
}

/** Catalog-guide ceiling used when a test or the watch has no saved sales. */
export function guideCeiling(guideDollars: number, target: FlipKind, settings: FlipSettings = FLIP_DEFAULTS): BuyCeiling {
    return ceilingFromGuide(guideDollars, target.kind === "graded" ? "graded" : "raw", settings.costs, settings.targets);
}

export { wantsGraded };
