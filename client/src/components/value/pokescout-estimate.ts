import { CONDITION_NAMES, type ConditionCode } from "../../../../shared/photo-grade.ts";
import type { CheckedSale, DailyPrice, NearbyPrice, PokescoutPrice, ValueTarget } from "../../../../shared/market-value.ts";
import { pokescoutPrice, salesBehind } from "../../../../shared/pokescout-price.ts";

// Pokescout's line on the Value graph and the words for what each day rests on. The price itself is shared with the
// server (shared/pokescout-price.ts).

export interface PokescoutDay extends DailyPrice { basis: PokescoutPrice["basis"]; salesUsed: number; lastSale: string | null }

/** A market price more than this many times the day before's is a wrong listing or its correction, not a move in value. In
 * a year of daily prices for 46 cards it happened once. */
const WRONG_JUMP = 2.5;
/** Each day's market price as a share of the latest one, stepping over days when it jumped too far to be real. */
function marketMoves(daily: readonly DailyPrice[]): Map<string, number> {
    const moves = new Map<string, number>();
    let share = 1;
    for (let index = daily.length - 1; index >= 0; index--) {
        const day = daily[index]!, next = daily[index + 1];
        const step = next ? day.price / next.price : 1;
        if (step <= WRONG_JUMP && step >= 1 / WRONG_JUMP) share *= step;
        moves.set(day.date, share);
    }
    return moves;
}

/** One price for every day from the first one that can be priced to today, so the line never breaks; it ends on the price
 * the server gave. The market price behind each earlier day is today's, moved the way TCGplayer's daily price moved; a price from
 * nearby conditions is what those conditions sold for by then.
 * A price moved to stay in order with the other conditions moves its earlier days as much, so the line has no jump at its end. */
export function pokescoutLine(target: ValueTarget, sales: readonly CheckedSale[], today: PokescoutPrice, tcgplayer: readonly DailyPrice[], days: readonly string[]): PokescoutDay[] {
    const moves = marketMoves(tcgplayer), inOrder = today.price / (today.alone ?? today.price);
    const point = (date: string, { price, basis, salesUsed, lastSale }: PokescoutPrice) => ({ date, price, basis, salesUsed, lastSale });
    // A sale held out of today's price stays out of the earlier days too, which may have too few sales to tell.
    const { held } = salesBehind(target, sales, days.at(-1) ?? ""), rest = sales.filter(sale => !held.has(sale));
    const nearby = new Map(today.nearby?.days?.map(({ date, price }) => [date, price]));
    const line: PokescoutDay[] = [];
    days.forEach((date, index) => {
        if (index === days.length - 1) { line.push(point(date, today)); return; }
        const move = moves.get(date), known = move !== undefined;
        const beside = nearby.get(date), market = today.market === null ? null : today.market * (move ?? 1);
        const price = pokescoutPrice(target, rest, date, market, beside === undefined ? null : { ...today.nearby!, price: beside });
        // Nothing sold yet and no price on record for the day: today's says nothing about it.
        if (price && (price.salesUsed > 0 || price.nearby || known)) line.push(point(date, { ...price, price: Math.round(price.price * inOrder * 100) / 100 }));
    });
    return line;
}

const KINDS = { "buy-it-now": "Buy It Now ", "all-sales": "eBay ", market: "", nearby: "" } as const;
/** "37 Buy It Now sales · newest Dec 22": what a price rests on, naming what counted beside the sales when asked. */
export function basisText({ basis, salesUsed, lastSale }: Pick<PokescoutPrice, "basis" | "salesUsed" | "lastSale">, dayLabel: (date: string) => string, beside = ""): string {
    return basis === "nearby" ? "Nearby conditions, no sales yet" : basis === "market" || !lastSale ? "TCGplayer market price, no sales yet"
        : `${salesUsed.toLocaleString("en-US")} ${KINDS[basis]}${salesUsed === 1 ? "sale" : "sales"}${beside && ` and ${beside}`} · newest ${dayLabel(lastSale)}`;
}

/** "15 Lightly Played and 9 Moderately Played sales". */
export function nearbyText({ from }: NearbyPrice): string {
    const last = from.at(-1)!;
    return `${from.map(({ condition, sales }) => `${sales.toLocaleString("en-US")} ${CONDITION_NAMES[condition]}`).join(" and ")} ${last.sales === 1 ? "sale" : "sales"}`;
}

/** Moves labels that would overlap apart, keeping their order and staying between `top` and `bottom`. */
export function spreadLabels<T extends { y: number }>(labels: T[], gap: number, top: number, bottom: number): T[] {
    const placed = [...labels].sort((a, b) => a.y - b.y).map(label => ({ ...label }));
    placed.forEach((label, index) => { label.y = Math.max(label.y, index ? placed[index - 1]!.y + gap : top); });
    for (let index = placed.length - 1, limit = bottom; index >= 0; index--, limit -= gap) placed[index]!.y = Math.min(placed[index]!.y, limit);
    return placed;
}

/** Each condition's daily prices with today's price as the last one. */
export function endOn(histories: Partial<Record<ConditionCode, DailyPrice[]>>, prices: readonly { condition: ConditionCode; price: number }[], today: string): Partial<Record<ConditionCode, DailyPrice[]>> {
    return Object.fromEntries(Object.entries(histories).map(([condition, days]) => {
        const price = prices.find(row => row.condition === condition)?.price;
        return [condition, days.length && price ? [...days.filter(day => day.date < today), { date: today, price }] : days];
    }));
}
