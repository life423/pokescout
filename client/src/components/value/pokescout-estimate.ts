import { CONDITION_NAMES, type ConditionCode } from "../../../../shared/photo-grade.ts";
import type { CheckedSale, DailyPrice, NearbyPrice, PokescoutPrice, ValueTarget } from "../../../../shared/market-value.ts";
import type { PriceRange } from "../../../../shared/price-range.ts";
import { pokescoutPrice, salesBehind } from "../../../../shared/pokescout-price.ts";

// Pokescout's line on the Value graph and the words for what each day rests on. The price itself is shared with the
// server (shared/pokescout-price.ts).

export interface PokescoutDay extends DailyPrice { /** "followed": before our sales start, from TCGplayer's price. */ basis: PokescoutPrice["basis"] | "followed"; salesUsed: number; lastSale: string | null }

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
 * A price moved to stay in order with the other conditions moves its earlier days as much, so the line has no jump at its end.
 * `salesFrom`: the first day with enough saved sales to price. Days before it follow TCGplayer (followBack). */
export function pokescoutLine(target: ValueTarget, sales: readonly CheckedSale[], today: PokescoutPrice, tcgplayer: readonly DailyPrice[], days: readonly string[], salesFrom?: string): PokescoutDay[] {
    const moves = marketMoves(tcgplayer), inOrder = today.price / (today.alone ?? today.price);
    const point = (date: string, { price, basis, salesUsed, lastSale }: PokescoutPrice) => ({ date, price, basis, salesUsed, lastSale });
    // A sale held out of today's price stays out of the earlier days too, which may have too few sales to tell.
    const { held } = salesBehind(target, sales, days.at(-1) ?? ""), rest = sales.filter(sale => !held.has(sale));
    const nearby = new Map(today.nearby?.days?.map(({ date, price }) => [date, price]));
    const line: PokescoutDay[] = [];
    days.forEach((date, index) => {
        if (salesFrom && date < salesFrom) return;
        if (index === days.length - 1) { line.push(point(date, today)); return; }
        const move = moves.get(date), known = move !== undefined;
        const beside = nearby.get(date), market = today.market === null ? null : today.market * (move ?? 1);
        const price = pokescoutPrice(target, rest, date, market, beside === undefined ? null : { ...today.nearby!, price: beside });
        // Nothing sold yet and no price on record for the day: today's says nothing about it.
        if (price && (price.salesUsed > 0 || price.nearby || known)) line.push(point(date, { ...price, price: Math.round(price.price * inOrder * 100) / 100 }));
    });
    return salesFrom ? [...followBack(line, moves, days).map(day => ({ ...day, basis: "followed" as const, salesUsed: 0, lastSale: null })), ...line] : line;
}

/** How many of the line's first days say how our price compares with TCGplayer's, how many days before the line its first day's
 * own difference takes to fade, and how much of TCGplayer's move ours makes: with older sales hidden, half of it came closer
 * to them than all of it. */
export const LEVEL_DAYS = 30, SETTLE_DAYS = 14, MOVE_SHARE = 0.5;
/** The days before a line of ours starts: half of TCGplayer's move, from how our price compared with it over the line's
 * first weeks. A slab follows its card's Near Mint price. The last of them meets the line's first day, so there's no jump. A day TCGplayer has no price for gets none. */
export function followBack(line: readonly DailyPrice[], market: ReadonlyMap<string, number>, days: readonly string[]): DailyPrice[] {
    const both = line.slice(0, LEVEL_DAYS).flatMap(day => { const price = market.get(day.date); return price ? [day.price / price ** MOVE_SHARE] : []; });
    if (!both.length || !market.has(line[0]!.date)) return [];
    const ordered = [...both].sort((a, b) => a - b), middle = ordered.length >> 1;
    const level = ordered.length % 2 ? ordered[middle]! : (ordered[middle - 1]! + ordered[middle]!) / 2, start = Date.parse(line[0]!.date);
    return days.flatMap(date => {
        const price = market.get(date), before = (start - Date.parse(date)) / 86_400_000;
        return price && before > 0 ? [{ date, price: Math.round(price ** MOVE_SHARE * level * (both[0]! / level) ** Math.exp(-before / SETTLE_DAYS) * 100) / 100 }] : [];
    });
}

const KINDS = { "buy-it-now": "Buy It Now ", "all-sales": "eBay ", market: "", nearby: "", followed: "" } as const;
/** "37 Buy It Now sales · newest Dec 22": what a price rests on, naming what counted beside the sales when asked. */
export function basisText({ basis, salesUsed, lastSale }: Pick<PokescoutDay, "basis" | "salesUsed" | "lastSale">, dayLabel: (date: string) => string, beside = "", slab = false): string {
    return basis === "followed" ? `from ${slab ? "the ungraded card's" : "TCGplayer's"} price, before our eBay sales start` : basis === "nearby" ? "Nearby conditions, no sales yet" : basis === "market" || !lastSale ? "TCGplayer market price, no sales yet"
        : `${salesUsed.toLocaleString("en-US")} ${KINDS[basis]}${salesUsed === 1 ? "sale" : "sales"}${beside && ` and ${beside}`} · newest ${dayLabel(lastSale)}`;
}

/** "$112–$138": both ends rounded outward, so the range shown is never narrower than the one that was checked. Cents only under ten dollars. */
export function rangeText({ low, high }: PriceRange): string {
    const step = low < 10 ? 100 : 1, end = (value: number) => (value / step).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: step === 100 ? 2 : 0 });
    return `${end(Math.floor(low * step))}–${end(Math.ceil(high * step))}`;
}
const EVIDENCE = { strong: "Strong evidence", fair: "Fair evidence", limited: "Limited evidence" } as const;
/** "Based on 18 comparable sales, newest Dec 22. Strong evidence.": what a price with a range rests on, and how much that says. */
export function evidenceText({ basis, salesUsed, lastSale, nearby, ranges }: PokescoutPrice, label: string, dayLabel: (date: string) => string, beside = ""): string {
    const rests = basis === "nearby" ? `${nearbyText(nearby!)}, newest ${dayLabel(nearby!.lastSale)}. No recent ${label} sales`
        : basis === "market" || !lastSale ? "TCGplayer's market price. No sales yet"
        : `${salesUsed.toLocaleString("en-US")} comparable ${salesUsed === 1 ? "sale" : "sales"}, newest ${dayLabel(lastSale)}${beside && `, and ${beside}`}`;
    return `Based on ${rests}. ${EVIDENCE[ranges!.evidence]}.`;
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
