import path from "node:path";
import { listKey, MOVER_DIRECTIONS, MOVER_WINDOWS } from "../../shared/movers/types.ts";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { DATA_DIR } from "../lib/paths.ts";
import { readDataFile } from "../storage/data-file.ts";
import { createMoversStore } from "./store.ts";

// The cards that sell most often, from the daily scan of every English card. Flip searches start
// from these: a card that sells every day is easy to resell, whichever card it is.

/** What a flip search needs to know about a card; its prices are read fresh. */
export interface PopularCard { tcgplayerId: string; printing: string; price: number; sales30d: number }
export const KEEP_POPULAR = 220;
/** After fees, postage and room for a wrong estimate, a cheaper card would have to sell at a third of its price to make $20. */
export const MIN_POPULAR_PRICE = 75;

/** One entry per card, its busiest printing, most sales first. */
export function mostPopular(rows: readonly PopularCard[]): PopularCard[] {
    const best = new Map<string, PopularCard>();
    for (const { tcgplayerId, printing, price, sales30d } of rows) {
        if (price < MIN_POPULAR_PRICE || sales30d <= 0 || (best.get(tcgplayerId)?.sales30d ?? 0) >= sales30d) continue;
        best.set(tcgplayerId, { tcgplayerId, printing, price, sales30d });
    }
    return [...best.values()].sort((a, b) => b.sales30d - a.sales30d || b.price - a.price || a.tcgplayerId.localeCompare(b.tcgplayerId)).slice(0, KEEP_POPULAR);
}

export interface PopularStore { load(): Promise<PopularCard[]>; save(cards: readonly PopularCard[]): Promise<void> }
export function createPopularStore(directory = path.join(DATA_DIR, "movers")): PopularStore {
    const file = path.join(directory, "popular.json");
    return {
        async load() {
            try {
                const value = JSON.parse(await readDataFile(file, "utf8")) as { version?: unknown; cards?: unknown };
                return value?.version === 1 && Array.isArray(value.cards) ? mostPopular(value.cards as PopularCard[]) : [];
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return [];
                throw error;
            }
        },
        async save(cards) { await writeJsonAtomic(file, { version: 1, cards }); },
    };
}

/** The saved list, or until the next scan writes one, the busiest cards in the Movers lists. */
export async function popularCards(store = createPopularStore(), movers = createMoversStore()): Promise<PopularCard[]> {
    const saved = await store.load();
    if (saved.length) return saved;
    const snapshot = await movers.load();
    return snapshot ? mostPopular(MOVER_WINDOWS.flatMap(window => MOVER_DIRECTIONS.flatMap(direction => snapshot.lists[listKey(window, direction)]))) : [];
}
