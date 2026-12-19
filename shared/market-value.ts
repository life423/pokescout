import type { ConditionCode } from "./photo-grade.ts";

// The card value: one number from recent eBay sold sales, and every source behind it.
// The server computes all of it; the client only shows what it returns.

export type SaleType = "auction" | "fixed_price" | "best_offer_accepted";
export const CONDITION_ORDER: ConditionCode[] = ["NM", "LP", "MP", "HP", "DMG"];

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
    variant: string;
    attribution: "exact" | "shared" | "unknown";
    sellerCountry: string | null;
    url: string | null;
    itemId: string | null;
}

/** Why a sale was left out of the value. */
export type DropReason =
    | "wrong-card" | "other-grade" | "lot" | "special-printing" | "other-language" | "altered" | "graded-as-raw"
    | "not-usd" | "duplicate" | "no-sale-type" | "foreign-seller"
    | "unpaid-relist" | "unconfirmed-spike" | "runaway-auction" | "outlier-high" | "outlier-low"
    | "outside-window" | "other-condition" | "condition-unstated";

export const DROP_LABELS: Record<DropReason, string> = {
    "wrong-card": "A different card or printing", "other-grade": "A different grade", lot: "A lot or several cards",
    "special-printing": "A special or error printing", "other-language": "Not an English card", altered: "Signed, altered or a proxy",
    "graded-as-raw": "Graded or slabbed", "not-usd": "Not a US dollar sale", duplicate: "The same sale listed twice",
    "no-sale-type": "Sold price not confirmed", "foreign-seller": "Seller outside the US",
    "unpaid-relist": "Probably unpaid: relisted for less soon after", "unconfirmed-spike": "A price jump no later sale confirms",
    "runaway-auction": "An auction far above Buy It Now prices", "outlier-high": "Far above the other sales",
    "outlier-low": "Far below the other sales", "outside-window": "Older than the sales used",
    "other-condition": "Seller listed another condition", "condition-unstated": "Seller didn't state a condition",
};

/** A sale after the checks. `graph` is false only for sales of a different card, which never plot. */
export interface CheckedSale extends SoldSale {
    counted: boolean;
    reason: DropReason | null;
    note: string | null;
    graph: boolean;
    /** The condition the seller's title states, raw cards only. */
    statedCondition: ConditionCode | null;
    /** The sale's share of the value, 0 to 1; 0 when it was not counted. */
    weight: number;
}

export type ValueTarget =
    | { kind: "raw"; condition: ConditionCode }
    | { kind: "graded"; grader: "PSA" | "CGC" | "BGS" | "SGC"; grade: string; qualifier: "Pristine" | "Black Label" | null };

export interface ConditionPrice { condition: ConditionCode; price: number; asOf: string }

export interface ValueEstimate {
    price: number | null;
    method: "ebay" | "ebay-calibrated" | "tcgplayer" | null;
    confidence: "high" | "medium" | "low" | "none";
    /** One plain line under the number, e.g. "Based on 14 sales in the last 30 days". */
    basis: string;
    salesUsed: number;
    windowDays: number | null;
    /** TCGplayer's price for the same condition, as a check; raw cards only. */
    check: { price: number; differencePct: number } | null;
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

export interface CardValue {
    printing: CardPrinting;
    target: ValueTarget;
    estimate: ValueEstimate;
    sales: CheckedSale[];
    tcgplayer: ConditionPrice[];
    checkedAt: string;
    notes: string[];
}

export function targetLabel(target: ValueTarget): string {
    if (target.kind === "raw") return ({ NM: "Near Mint", LP: "Lightly Played", MP: "Moderately Played", HP: "Heavily Played", DMG: "Damaged" } as const)[target.condition];
    return `${target.grader} ${target.grade}${target.qualifier ? " " + target.qualifier : ""}`;
}
