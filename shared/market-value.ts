import type { ConditionCode } from "./photo-grade.ts";

// The card value: one number from eBay sold sales, and every source behind it.
// The server computes all of it; the client only shows what it returns.

export type SaleType = "auction" | "fixed_price" | "best_offer_accepted";
export const CONDITION_ORDER: ConditionCode[] = ["NM", "LP", "MP", "HP", "DMG"];
/** A raw sale's condition: one of the five, or unknown when neither the title rules nor the title read could tell. */
export type ConditionClass = ConditionCode | "unknown";

/** One eBay sale as PKMNPrices records it. */
export interface SoldSale {
    id: number;
    title: string;
    price: number;
    currency: string;
    /** The sale date (a day, no time). */
    soldOn: string;
    saleType: SaleType | null;
    grader: string | null;
    grade: string | null;
    qualifier: string | null;
    /** PKMNPrices' printing label, or null when the title didn't pin one down (its Unlimited sales on cards with a 1st Edition). */
    variant: string | null;
    attribution: "exact" | "shared" | "unknown";
    sellerCountry: string | null;
    url: string | null;
    itemId: string | null;
}

/** Why a sale was left out of the value. One reason per sale, set where it is decided. */
export type DropReason =
    | "wrong-card" | "unclear-printing" | "other-grade" | "lot" | "special-printing" | "other-language" | "altered" | "graded-as-raw"
    | "not-usd" | "duplicate" | "foreign-seller" | "other-condition" | "outlier-high" | "outlier-low" | "outside-window";

/** A sale after the checks. `graph` is false only for sales that aren't this card at all. */
export interface CheckedSale extends SoldSale {
    counted: boolean;
    reason: DropReason | null;
    note: string | null;
    graph: boolean;
    /** A raw sale's condition, and where it came from: the title's own words, or a read of the title. Null on graded cards. */
    condition: ConditionClass | null;
    conditionFrom: "title" | "read" | null;
    /** The sale's share of the value, 0 to 1; 0 when it was not counted. */
    weight: number;
    /** How much a counted sale counts before its age (sale-price.ts). */
    trust?: number;
}

export type ValueTarget =
    | { kind: "raw"; condition: ConditionCode | "any" }
    | { kind: "graded"; grader: "PSA" | "CGC" | "BGS" | "SGC"; grade: string; qualifier: "Pristine" | "Black Label" | null };

export interface ConditionPrice { condition: ConditionCode; price: number; asOf: string }

export interface ValueEstimate {
    price: number | null;
    /** True when the number is based on only a few matching sales. */
    estimated: boolean;
    /** One plain line explaining the sales behind the number. */
    basis: string;
    salesUsed: number;
    /** Sales whose own condition is the chosen one (raw cards). */
    inCondition: number;
    windowDays: number | null;
    /** Retained for compatibility with older saved value responses. */
    scale: number | null;
}

export interface CardPrinting {
    catalogId: string;
    cardId: number;
    name: string;
    number: string;
    set: string;
    finish: "holo" | "reverse-holo" | "non-holo";
    edition: "unlimited" | "first-edition" | "shadowless" | null;
    variant: string;
    image: string | null;
}

export interface DailyVolume { date: string; sales: number; median: number | null }
/** One day of TCGplayer's market price for a condition. */
export interface DailyPrice { date: string; price: number }

/** Our eBay estimate for one raw condition (or every condition mixed), for the price-by-condition table. */
export interface ConditionEstimate { condition: ConditionCode | "any"; price: number | null; estimated: boolean; salesUsed: number; windowDays: number | null }

/** What sold in one window: how many, and at what prices. A null count means the source didn't say. */
export interface SalesWindow { days: number; sales: number | null; average: number | null; low: number | null; high: number | null }
/** Sale totals for one raw condition. No source gives the individual sales. */
export interface ConditionSales { condition: ConditionCode; windows: SalesWindow[] }

export interface SoldSummary {
    source: "pkmnprices" | "justtcg";
    cents: number | null;
    estimated: boolean;
    salesUsed: number;
    /** Zero when no sold window applies. */
    windowDays: number;
    /** The chosen condition's or grade's sales; for any condition, every condition's together. */
    periods?: SalesWindow[];
    /** Raw cards: every condition's sale totals, whichever condition is chosen. */
    conditions?: ConditionSales[];
}

/** UTC observation of Pokescout's item-price estimate for one printing and raw condition. */
export type EstimateDay = { date: string; price: number } &
    ({ evidence: "sales"; salesUsed?: number; lastSale?: string; limited?: boolean } | { evidence: "offers"; offers: number });

/** Pokescout's own price for one condition or grade (pokescout-price.ts). */
export interface PokescoutPrice {
    price: number;
    /** What it rests on: Buy It Now sales alone, every counted sale, or only the market price when nothing has sold. */
    basis: "buy-it-now" | "all-sales" | "market";
    salesUsed: number;
    lastSale: string | null;
    estimated: boolean;
    /** What it goes for at auction, once enough auctions have closed. */
    auction: { price: number; sales: number } | null;
    /** The day's TCGplayer-side market price that counted as one more sale. */
    market: number | null;
}

export interface CardValue {
    /** Absent for any condition, and null when nothing has sold and no market price is known. */
    pokescout?: PokescoutPrice | null;
    pokescoutDays?: EstimateDay[];
    sold?: SoldSummary[];
    printing: CardPrinting;
    target: ValueTarget;
    estimate: ValueEstimate;
    sales: CheckedSale[];
    /** IDs used by the separate Any condition estimate for this same printing. */
    anyConditionSaleIds?: number[];
    /** Whether the saved provider sample exhausted its 180-day result set. */
    salesCoverage?: { sampled: number; complete: boolean };
    tcgplayer: ConditionPrice[];
    /** Raw cards: our estimate for every condition, from the same sales. Empty for a graded card. */
    conditions: ConditionEstimate[];
    /** Raw cards: each stated condition's share of the sales used, so TCGplayer's prices can be weighted like them for "any condition". */
    mix: Partial<Record<ConditionCode, number>>;
    checkedAt: string;
    notes: string[];
}

/** TCGplayer's side alone, which comes back at once while the eBay sales are read. */
export interface CardPrices { printing: CardPrinting; tcgplayer: ConditionPrice[] }

/** The conditions whose price looks wrong. Real cards never cost four times the next condition down (46 checked stay under
 * three), while a condition nobody lists can hold a price many times off. The larger group of agreeing prices is taken as
 * right, and of two equal groups the cheaper one, since a stray listing is usually too high. */
export function wrongPrices(prices: readonly { condition: ConditionCode; price: number }[]): ConditionCode[] {
    const ordered = CONDITION_ORDER.flatMap(condition => prices.find(row => row.condition === condition) ?? []);
    const gap = ordered.findIndex((row, index) => index > 0 && ordered[index - 1]!.price > 4 * row.price);
    if (gap < 0) return [];
    return (gap <= ordered.length - gap ? ordered.slice(0, gap) : ordered.slice(gap)).map(row => row.condition);
}

/** TCGplayer's prices weighted by a condition mix: "any condition" compared like for like. Null without the prices to do it. */
export function mixedPrice(prices: readonly { condition: ConditionCode; price: number }[], mix: Partial<Record<ConditionCode, number>>): number | null {
    const entries = Object.entries(mix).filter(([, share]) => (share ?? 0) > 0) as [ConditionCode, number][];
    if (!entries.length) return null;
    let total = 0, weight = 0;
    for (const [condition, share] of entries) {
        const row = prices.find(item => item.condition === condition);
        // A condition the sales hold that TCGplayer doesn't price: no like-for-like price, rather than one over the rest.
        if (!row) return null;
        total += share * row.price; weight += share;
    }
    return Math.round(total / weight * 100) / 100;
}

export function targetLabel(target: ValueTarget): string {
    if (target.kind === "raw") return ({ any: "Any condition", NM: "Near Mint", LP: "Lightly Played", MP: "Moderately Played", HP: "Heavily Played", DMG: "Damaged" } as const)[target.condition];
    return `${target.grader} ${target.grade}${target.qualifier ? " " + target.qualifier : ""}`;
}
