import type { CardPrinting } from "./market-value.ts";
import type { ConditionCode } from "./photo-grade.ts";

export type { ConditionCode };
export type Grader = "PSA" | "CGC" | "BGS" | "SGC";
export type ValueBand =
    | { kind: "raw"; condition: "any" | ConditionCode }
    | { kind: "graded"; grader: Grader; grade: string };

/** Money is in whole US cents unless explicitly named USD. Times are ISO 8601. */
export interface CheckedCopy {
    itemId: string;
    title: string;
    url: string;
    photoUrl: string | null;
    seller: { name: string; feedbackPct: number; feedbackScore: number };
    itemCents: number;
    /** Always quoted. Missing shipping disqualifies a copy. */
    shippingCents: number;
    /** Null only for a domestic copy without import charges. */
    importCents: number | null;
    deliveredCents: number;
    band: ValueBand;
    conditionSource: "photo" | "label";
    acceptsOffers: boolean;
    checkedAt: string;
    /** Destination-specific quote, no more than five minutes old at final selection. */
    quotedAt: string;
}

/** Value and shop comparison only. The deal finder ranks by condition and value. */
export interface ActiveMarket {
    status: "checking" | "final" | "partial" | "paused" | "none";
    band: ValueBand;
    destinationZip: string;
    /** Null while checking. Never promote an unverified price. */
    buyNow: CheckedCopy | null;
    lowestSoFarCents: number | null;
    /** Lower quartile of three or more delivered totals. Estimated for fewer than five. */
    typical: { cents: number; estimated: boolean; count: number } | null;
    copies: CheckedCopy[];
    otherBands: { band: ValueBand; buyNowCents: number | null; count: number }[];
    checkedAt: string;
    cachedAt: string | null;
    usage: { ebayCalls: number; aiUsd: number; freshReviews: number };
}

export interface SoldSummary {
    source: "pkmnprices" | "justtcg";
    cents: number | null;
    estimated: boolean;
    salesUsed: number;
    windowDays: number;
    change24hCents?: number | null;
}

export type ValueStreamEvent =
    | { type: "identified"; printing: CardPrinting; band: ValueBand; conditionRange: [ConditionCode, ConditionCode] | null }
    | { type: "sold"; sold: SoldSummary[] }
    | { type: "active"; market: ActiveMarket }
    | { type: "done" }
    | { type: "error"; code: string; message: string };
