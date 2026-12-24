import type { CheckedSale, DailyPrice, PokescoutPrice, ValueTarget } from "../../../shared/market-value.ts";
import { pokescoutPrice } from "../../../shared/pokescout-price.ts";

// Pokescout's line on the Value graph and the words for what each day rests on. The price itself is shared with the
// server (shared/pokescout-price.ts).

export interface PokescoutDay extends DailyPrice { basis: PokescoutPrice["basis"]; salesUsed: number; lastSale: string | null }

/** One price for every day from the first one that can be priced to today, so the line never breaks; it ends on the price
 * the server gave. The market price behind each earlier day is today's, moved the way TCGplayer's daily price moved. */
export function pokescoutLine(target: ValueTarget, counted: readonly CheckedSale[], today: PokescoutPrice, tcgplayer: readonly DailyPrice[], days: readonly string[]): PokescoutDay[] {
    const daily = new Map(tcgplayer.map(day => [day.date, day.price])), latest = tcgplayer.at(-1)?.price;
    const point = (date: string, { price, basis, salesUsed, lastSale }: PokescoutPrice) => ({ date, price, basis, salesUsed, lastSale });
    const line: PokescoutDay[] = [];
    days.forEach((date, index) => {
        if (index === days.length - 1) { line.push(point(date, today)); return; }
        const then = daily.get(date), known = then !== undefined && !!latest;
        const market = today.market === null ? null : known ? today.market * then / latest : today.market;
        const price = pokescoutPrice(target, counted, date, market);
        // Nothing sold yet and no price on record for the day: today's market price says nothing about it.
        if (price && (price.basis !== "market" || known)) line.push(point(date, price));
    });
    return line;
}

const KINDS = { "buy-it-now": "Buy It Now ", "all-sales": "eBay ", market: "" } as const;
/** "37 Buy It Now sales · newest Dec 22": what a price rests on. */
export function basisText({ basis, salesUsed, lastSale }: Pick<PokescoutPrice, "basis" | "salesUsed" | "lastSale">, dayLabel: (date: string) => string): string {
    return basis === "market" || !lastSale ? "TCGplayer market price, no sales yet"
        : `${salesUsed.toLocaleString("en-US")} ${KINDS[basis]}${salesUsed === 1 ? "sale" : "sales"} · newest ${dayLabel(lastSale)}`;
}

/** Moves labels that would overlap apart, keeping their order and staying between `top` and `bottom`. */
export function spreadLabels<T extends { y: number }>(labels: T[], gap: number, top: number, bottom: number): T[] {
    const placed = [...labels].sort((a, b) => a.y - b.y).map(label => ({ ...label }));
    placed.forEach((label, index) => { label.y = Math.max(label.y, index ? placed[index - 1]!.y + gap : top); });
    for (let index = placed.length - 1, limit = bottom; index >= 0; index--, limit -= gap) placed[index]!.y = Math.min(placed[index]!.y, limit);
    return placed;
}
