import type { CheckedSale } from "./market-value.ts";
import { median } from "./median.ts";
import { MARKET_LEVEL } from "./pokescout-price.ts";
import { daysBetween, priceOn } from "./sale-price.ts";
import type { ConditionCode } from "./photo-grade.ts";

// How sure an ungraded price is, as two ranges:
//  - market: where the middle of the next five sales lands 8 times in 10. This is the one shoppers see.
//  - sale: where one later Buy It Now sale or accepted offer lands 8 times in 10. Always at least as wide.
// Every number here was learned from past sales, each card checked by ranges learned without it.

export interface PriceRange { low: number; high: number }
/** How the market range compares with all the others: the narrowest third is strong, the widest third limited. */
export type Evidence = "strong" | "fair" | "limited";
export interface PriceRanges { market: PriceRange; sale: PriceRange; evidence: Evidence;
    /** The likely size of the error, as a share of the price in log steps, for chances (copy-worth.ts). */
    errors: { market: number; sale: number } }

/** What is known about a price on its day. */
export interface PriceSigns {
    condition: ConditionCode; price: number; modern: boolean; holo: boolean;
    /** The sales the price rests on (salesBehind). */
    used: readonly CheckedSale[]; day: string;
    /** TCGplayer's market price for the condition, whether or not it counted in the price. */
    market: number | null;
}

/** Raise it each time the numbers below are learned again, so a saved range says which ones made it. */
export const RANGE_VERSION = 1;

type Weights = readonly [saleLow: number, saleHigh: number, marketError: number, saleScatter: number];
const LEARNED = {
    base: [0.1071, 0.3187, -3.3018, -2.3297],
    LP: [0.0499, 0.0675, 0.549, -0.1457],
    MP: [0.084, -0.0201, 0.2247, -0.2839],
    HP: [-0.1384, -0.0271, 0.224, -0.0389],
    DMG: [0.1333, 0.1276, 0.4609, 0.0431],
    older: [-0.1246, 0.0169, 0.2167, 0.2039],
    olderHolo: [-0.0869, 0.0739, -0.3633, 0.4177],
    fewSales: [-0.1686, 0.0665, 0.4967, 0.6955],
    spreadUnknown: [-0.0314, 0.0325, 0.2841, 0.0316],
    spread: [-0.3338, 0.1134, 1.4307, 0.27],
    marketAbove: [-0.0406, 0.551, 1.7287, 0.8505],
    marketBelow: [-0.3236, 0.051, 1.3386, 0.124],
    noMarket: [-0.2543, 0.176, -0.156, 0.6929],
    noSales: [-0.0777, 0.062, 0.1141, -0.0165],
    age: [-0.3613, 0.0516, 0.182, 0.4526],
    auctions: [0.1624, -0.0105, 0.2814, -0.2011],
    price: [-0.1343, -0.2143, -0.3386, -0.1796],
} satisfies Record<string, Weights>;
type Sign = keyof typeof LEARNED;

/** The likely error's size turned into the low and high end of the market range. */
const MARKET_LOW = -1.4933, MARKET_HIGH = 1.6151;
/** Widths of the market range, in log steps, that split past prices into thirds. */
const STRONG_BELOW = 0.3053, LIMITED_FROM = 0.4769;
/** The market range speaks about the middle of this many sales. */
const MIDDLE_OF = 5;
/** Beyond these no past price says more. */
const MOST_SPREAD = 0.8, MOST_GAP = 1.2;

function signsOf({ condition, price, modern, holo, used, day, market }: PriceSigns): Partial<Record<Sign, number>> {
    const count = used.length, logs = used.map(sale => Math.log(sale.price)), middle = count ? median(logs) : 0;
    const spread = count > 2 ? 1.4826 * median(logs.map(value => Math.abs(value - middle))) : null;
    const sold = priceOn(used, day)?.price ?? null, quoted = market !== null && market > 0 ? market * MARKET_LEVEL[condition] : null;
    const gap = sold !== null && quoted !== null ? Math.max(-MOST_GAP, Math.min(MOST_GAP, Math.log(quoted / sold))) : 0;
    const newest = Math.min(...used.map(sale => daysBetween(sale.soldOn, day)));
    return {
        base: 1, ...(condition !== "NM" && { [condition]: 1 }), older: modern ? 0 : 1, olderHolo: !modern && holo ? 1 : 0,
        fewSales: 1 / Math.sqrt(count + 1), spreadUnknown: spread === null ? 1 : 0, spread: Math.min(spread ?? 0, MOST_SPREAD),
        marketAbove: Math.max(0, gap), marketBelow: Math.max(0, -gap), noMarket: quoted === null ? 1 : 0, noSales: count ? 0 : 1,
        age: count ? Math.log1p(Math.max(0, newest)) / 5 : 0, auctions: count ? used.filter(sale => sale.saleType === "auction").length / count : 0,
        price: Math.log(price) / 5,
    };
}

/** Both ranges around a price. The market range always holds the price, and the sale range always holds the market range. */
export function priceRanges(known: PriceSigns): PriceRanges {
    const signs = Object.entries(signsOf(known)) as [Sign, number][];
    const sum = (column: 0 | 1 | 2 | 3) => signs.reduce((total, [sign, value]) => total + LEARNED[sign][column] * value, 0);
    const marketError = Math.exp(2 * sum(2)), scatter = Math.exp(2 * sum(3)), error = Math.sqrt(marketError + scatter / MIDDLE_OF);
    const low = Math.min(0, error * MARKET_LOW), high = Math.max(0, error * MARKET_HIGH), ends = [sum(0), sum(1)];
    const at = (from: number, to: number): PriceRange => ({ low: known.price * Math.exp(from), high: known.price * Math.exp(to) });
    return {
        market: at(low, high), sale: at(Math.min(low, ...ends), Math.max(high, ...ends)),
        evidence: high - low < STRONG_BELOW ? "strong" : high - low < LIMITED_FROM ? "fair" : "limited",
        errors: { market: error, sale: Math.sqrt(marketError + scatter) },
    };
}
