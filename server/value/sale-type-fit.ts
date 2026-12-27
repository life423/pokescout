import type { CheckedSale, SaleType } from "../../shared/market-value.ts";
import { kindPrice, offerShare, SELLING_KINDS, type Era, type KindRule, type KindRules, type OfferRule } from "../../shared/sale-type-prices.ts";
import { weightedMedian } from "../../shared/sale-price.ts";

// Learns how far each kind of sale lands from our market value, from past sales and the price we would have given the day before.

export interface PastSale {
    card: string;
    era: Era;
    kind: SaleType;
    day: string;
    actual: number;
    /** Our market value from what was known before that day. */
    market: number;
    /** The same condition's sales from before that day. */
    before: readonly CheckedSale[];
}

/** Every card counts the same, however many of its sales were saved. */
export function cardWeights(rows: readonly Pick<PastSale, "card">[]): number[] {
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(row.card, (counts.get(row.card) ?? 0) + 1);
    return rows.map(row => 1 / counts.get(row.card)!);
}
const middle = (values: number[], weights: number[]) => weightedMedian(values.map((price, index) => ({ price, weight: weights[index]! })));
const mean = (values: number[], weights: number[]) => values.reduce((sum, value, index) => sum + value * weights[index]!, 0) / weights.reduce((sum, weight) => sum + weight, 0);

/** The numbers of own sales tried for counting half; the sales choose between them. Null never uses the card's own. */
const HALVES = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, null];
const PLAIN: KindRule = { usual: { older: 0, modern: 0 }, half: null };
export const PLAIN_RULES: KindRules = { fixed_price: PLAIN, best_offer_accepted: PLAIN, auction: PLAIN };

export function fitKinds(rows: readonly PastSale[]): KindRules {
    return Object.fromEntries(SELLING_KINDS.map(kind => {
        const mine = rows.filter(row => row.kind === kind);
        const usual = {} as Record<Era, number>;
        for (const era of ["older", "modern"] as const) {
            const part = mine.filter(row => row.era === era);
            usual[era] = part.length ? middle(part.map(row => Math.log(row.actual / row.market)), cardWeights(part))! : 0;
        }
        const weights = cardWeights(mine);
        const miss = (half: number | null) => mean(mine.map(row => Math.abs(Math.log(row.actual / predict(row, { ...PLAIN, usual, half })))), weights);
        const half = mine.length ? HALVES.map(value => ({ value, miss: miss(value) })).reduce((a, b) => b.miss < a.miss ? b : a).value : null;
        return [kind, { usual, half }];
    })) as unknown as KindRules;
}
const predict = (row: PastSale, rule: KindRule) => kindPrice(row.kind, row.market, row.era, row.before, row.day, { ...PLAIN_RULES, [row.kind]: rule }).price;

/** How often a Buy It Now listing ends in an accepted offer, and how fast a card's own record takes over from that. */
export function fitOffers(rows: readonly PastSale[]): OfferRule {
    const mine = rows.filter(row => row.kind !== "auction"), ended = (row: PastSale) => row.kind === "best_offer_accepted" ? 1 : 0;
    const usual = {} as Record<Era, number>;
    for (const era of ["older", "modern"] as const) {
        const part = mine.filter(row => row.era === era);
        usual[era] = part.length ? mean(part.map(ended), cardWeights(part)) : 0;
    }
    const weights = cardWeights(mine), miss = (half: number | null) => mean(mine.map(row => (ended(row) - offerShare(row.before, row.day, row.era, { usual, half })) ** 2), weights);
    // Half zero has no answer for a card without sales, so the trials start at one.
    return { usual, half: mine.length ? HALVES.filter(value => value !== 0).map(value => ({ value, miss: miss(value) })).reduce((a, b) => b.miss < a.miss ? b : a).value : null };
}

export interface KindScore { kind: SaleType; sales: number; cards: number; /** Shares of the price, every card equal. */ typical: number; logMiss: number; lean: number; over25: number; ninetieth: number; dollars: number }

const quantile = (values: number[], weights: number[], share: number) => {
    const order = values.map((value, index) => ({ value, weight: weights[index]! })).sort((a, b) => a.value - b.value);
    const total = order.reduce((sum, item) => sum + item.weight, 0);
    let running = 0;
    for (const item of order) if ((running += item.weight) >= share * total - 1e-9) return item.value;
    return NaN;
};

/** The plan's measurements for one kind of sale. */
export function scoreKind(rows: readonly PastSale[], kind: SaleType, rules: KindRules): KindScore | null {
    const mine = rows.filter(row => row.kind === kind), weights = cardWeights(mine);
    if (!mine.length) return null;
    const guesses = mine.map(row => predict(row, rules[kind])), off = mine.map((row, index) => guesses[index]! / row.actual - 1);
    return { kind, sales: mine.length, cards: new Set(mine.map(row => row.card)).size,
        typical: quantile(off.map(Math.abs), weights, 0.5), logMiss: mean(mine.map((row, index) => Math.abs(Math.log(guesses[index]! / row.actual))), weights),
        lean: quantile(off, weights, 0.5), over25: mean(off.map(value => value >= 0.25 ? 1 : 0), weights), ninetieth: quantile(off.map(Math.abs), weights, 0.9),
        dollars: quantile(mine.map((row, index) => Math.abs(guesses[index]! - row.actual)), weights, 0.5) };
}

/** The average of something about each sale, every card equal, and the range it stays in for 95 of 100 redraws of the cards. */
export function averageRange<Row extends Pick<PastSale, "card">>(rows: readonly Row[], of: (row: Row) => number, redraws = 2000): { average: number; low: number; high: number } {
    const perCard = new Map<string, number[]>();
    for (const row of rows) perCard.set(row.card, [...perCard.get(row.card) ?? [], of(row)]);
    const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
    const each = [...perCard.values()].map(average);
    // A fixed start, so the same sales always give the same range.
    let state = 0x9e3779b9;
    const random = () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
    const drawn = Array.from({ length: redraws }, () => average(each.map(() => each[Math.floor(random() * each.length)]!))).sort((a, b) => a - b);
    return { average: average(each), low: drawn[Math.floor(redraws * 0.025)]!, high: drawn[Math.floor(redraws * 0.975)]! };
}

/** How much lower the average log miss gets, and its range. */
export function gain(rows: readonly PastSale[], kind: SaleType, from: KindRules, to: KindRules, redraws = 2000): { gain: number; low: number; high: number } {
    const miss = (row: PastSale, rules: KindRules) => Math.abs(Math.log(row.actual / predict(row, rules[kind])));
    const { average, low, high } = averageRange(rows.filter(row => row.kind === kind), row => miss(row, from) - miss(row, to), redraws);
    return { gain: average, low, high };
}

/** What auctions bring on average, as a share of our price. One share for all cards: one per age predicted unseen cards no better. A few
 * auctions close far above the usual, so this is higher than the typical one, and it is the one that says what to expect in dollars. */
export function fitAuctionAverage(rows: readonly PastSale[]): number {
    const mine = rows.filter(row => row.kind === "auction");
    if (!mine.length) throw new Error("No auction to learn the average from.");
    return mean(mine.map(row => row.actual / row.market), cardWeights(mine));
}
