import type { FlipMarket } from "../../../../shared/calculators/market.ts";
import { popularBatch, popularQuery } from "../../../../shared/flips.ts";

/** Searches one press of "Keep looking" may run. Each one can use the server's whole budget for a search. */
export const HUNT_SEARCHES = 5;

/** `next` is the batch to carry on from, or null once every fast-selling card has been checked. */
export type HuntEnd = { found: string } | { found: null; next: number | null; /** A search ended early, so later ones would too. */ cutShort: boolean };

/** Checks fast-selling cards batch by batch, starting at `from`, until one has a flip. */
export async function keepLooking({ from, load, hasFlip, onSearch }: { from: number; load: (query: string) => Promise<FlipMarket>; hasFlip: (market: FlipMarket) => boolean; onSearch: (done: number) => void }): Promise<HuntEnd> {
    let batch = from;
    for (let done = 0; done < HUNT_SEARCHES; done++) {
        onSearch(done);
        const query = popularQuery(batch), market = await load(query);
        if (hasFlip(market)) return { found: query };
        if (market.partial) return { found: null, next: batch, cutShort: true };
        const next = market.next ? popularBatch(market.next) : null;
        if (next === null) return { found: null, next, cutShort: false };
        batch = next;
    }
    return { found: null, next: batch, cutShort: false };
}
