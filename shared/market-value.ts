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
    | "not-usd" | "duplicate" | "foreign-seller" | "unpaid-relist" | "outlier-high" | "outlier-low" | "outside-window";

export const DROP_LABELS: Record<DropReason, string> = {
    "wrong-card": "A different card or printing", "unclear-printing": "Printing unclear: priced like another printing",
    "other-grade": "A different grade", lot: "A lot or several cards",
    "special-printing": "A special or error printing", "other-language": "Not an English card", altered: "Signed, altered, trimmed or a proxy",
    "graded-as-raw": "Graded or slabbed", "not-usd": "Not a US dollar sale", duplicate: "The same sale listed twice",
    "foreign-seller": "Seller outside the US", "unpaid-relist": "Probably unpaid: relisted for less soon after",
    "outlier-high": "Far above the other sales", "outlier-low": "Far below the other sales", "outside-window": "Older than the sales used",
};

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
}

export type ValueTarget =
    | { kind: "raw"; condition: ConditionCode | "any" }
    | { kind: "graded"; grader: "PSA" | "CGC" | "BGS" | "SGC"; grade: string; qualifier: "Pristine" | "Black Label" | null };

export interface ConditionPrice { condition: ConditionCode; price: number; asOf: string }

export interface ValueEstimate {
    price: number | null;
    /** True when few sales were listed in the chosen condition, so the number mostly comes from other conditions. */
    estimated: boolean;
    /** One plain line under the number, e.g. "From 212 sales in the last 30 days: 9 listed as Near Mint, the rest adjusted to it". */
    basis: string;
    salesUsed: number;
    /** Sales whose own condition is the chosen one (raw cards). */
    inCondition: number;
    windowDays: number | null;
    /** What a raw sale of mixed condition is worth in the chosen condition: the eBay line's multiplier. 1 for "any". */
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
export interface ConditionEstimate { condition: ConditionCode | "any"; price: number | null; estimated: boolean; salesUsed: number }

export interface CardValue {
    printing: CardPrinting;
    target: ValueTarget;
    estimate: ValueEstimate;
    sales: CheckedSale[];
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
