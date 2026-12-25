import type { Seller } from "./types.ts";

export const rawConditionFilters = ["any", "mint-or-near-mint", "exclude-damaged",
    "mint", "near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged",
    "lightly-played-or-better", "moderately-played-or-better"] as const;
export type RawConditionFilter = typeof rawConditionFilters[number];
export const conditionNames: Record<RawConditionFilter, string> = {
    any: "Any condition", "exclude-damaged": "Any but damaged", mint: "Mint", "near-mint": "Near mint",
    "mint-or-near-mint": "Mint or near mint", "lightly-played": "Lightly played",
    "moderately-played": "Moderately played", "heavily-played": "Heavily played", damaged: "Damaged",
    "lightly-played-or-better": "Lightly played or better", "moderately-played-or-better": "Moderately played or better",
};

/** Apply to the final, wear-capped assessment, including on restored searches. */
export function matchesRawCondition(filter: RawConditionFilter = "any", assessment?: {
    grade: number | null; condition: string | null;
} | null): boolean {
    if (filter === "any") return true;
    if (!assessment?.condition || assessment.grade === null) return false;
    const { grade, condition } = assessment;
    if (filter === "exclude-damaged") return condition !== "damaged";
    if (filter === "lightly-played" || filter === "moderately-played" || filter === "heavily-played" || filter === "damaged") return condition === filter;
    // Better copies count too. Heavy play and damage never do.
    if (filter === "lightly-played-or-better") return ["mint", "near-mint", "lightly-played"].includes(condition);
    if (filter === "moderately-played-or-better") return ["mint", "near-mint", "lightly-played", "moderately-played"].includes(condition);
    const mint = grade >= 9 && condition === "mint";
    const near = grade >= 7 && grade < 9 && condition === "near-mint";
    // A Mint copy is more than a Near Mint search asked for, so it counts there too.
    return filter === "mint" ? mint : (filter === "near-mint" || filter === "mint-or-near-mint") && (mint || near);
}

export interface CardSearchRequest {
    name: string;
    year?: number;
    number?: string;
    set?: string;
    finish?: "any" | "holo" | "reverse-holo" | "non-holo";
    condition?: RawConditionFilter;
    grader?: "raw" | "PSA" | "CGC" | "BGS";
    grade?: string;
    edition?: "any" | "unlimited" | "first-edition" | "shadowless";
    /** Inclusive USD item price plus quoted shipping, before tax. Null means no bound. */
    minPrice?: number | null;
    maxPrice?: number | null;
}

// PSA awards half points through 8.5. CGC and BGS searches also accept 9.5.
const halfPointGrades = Array.from({ length: 19 }, (_, i) => String(10 - i / 2));
const psaGrades = halfPointGrades.filter(value => value !== "9.5");
export const labelGrades = (grader: string): readonly string[] => grader === "PSA" ? psaGrades : halfPointGrades;
/** The words that name a slab in typed text. */
export const SLAB_TEXT = /\b(psa|cgc|bgs|beckett)\s*(?:gem\s*(?:mint|mt)|mint|nm[- ]?mt)?\s*(10|[1-9](?:\.5)?)(?![\d.])/i;
/** A grader and grade typed in a free-text search ("Charizard PSA 9", "beckett 9.5"),
 * so the page can show a graded search while the AI is still reading the request.
 * The server's interpretation stays the authority on what is searched. */
export function typedSlab(text: string): { grader: "PSA" | "CGC" | "BGS"; grade: string } | null {
    const match = SLAB_TEXT.exec(text);
    if (!match) return null;
    const grader = match[1]!.toLowerCase() === "beckett" ? "BGS" : match[1]!.toUpperCase() as "PSA" | "CGC" | "BGS";
    return labelGrades(grader).includes(match[2]!) ? { grader, grade: match[2]! } : null;
}

export interface SearchListing {
    id: string;
    title: string;
    url: string;
    image: string | null;
    /** Every distinct seller image supplied by eBay, independent of AI sampling. */
    images?: string[];
    /** Legacy saved rows may omit these fields; a summary is never a refreshed offer. */
    detailStatus?: "summary" | "refreshed" | "timed-out" | "unavailable";
    /** Before a label check, the offer must be active with a destination quote. */
    gradedQuote?: "available" | "unavailable";
    detailsCheckedAt?: string | null;
    /** Public seller evidence version; excludes price, destination and user criteria. */
    sourceFingerprint?: string;
    price: number | null;
    shipping: number | null;
    total: number | null;
    /** eBay's delivery estimate to the shipping destination, as dates. Only a listing's own page gives it. */
    arrives?: { from: string | null; to: string };
    /** Days to send it back; 0 when the seller takes no returns. */
    returnDays?: number;
    condition: string | null;
    seller: Seller | null;
    checkedAt: string;
    match: "verified" | "candidate";
    reasons: string[];
}

export interface CardSearchResponse {
    mode?: "discovery" | "comparison";
    searchId: string;
    query: string;
    checkedAt: string;
    shippingDestination: string | null;
    totalFound: number;
    searched: number;
    /** Completed same-listing detail responses, including subsequently excluded copies. */
    detailChecks: number;
    detailAttempts?: number;
    /** Server-owned discovery pool: each ID requires fresh detail preflight before identity AI. */
    identityCandidateIds?: string[];
    searchesCompleted?: number;
    searchesAttempted?: number;
    /** Measured server phase time; includes provider admission and storage waits. */
    timings?: { summariesMs: number; detailsMs: number; totalMs: number };
    excluded: number;
    verified: SearchListing[];
    candidates: SearchListing[];
    best: SearchListing | null;
    notice: string;
    /** Detail checks ended early; completed quotes remain usable within this sample. */
    partialReason?: "detail-time-limit" | "provider-unavailable" | "ebay-page-failed" | "ebay-rate-limited" | "ebay-budget" | "timeout" | "storage" | "unknown" | "stream-ended-early";
    priceRange?: { minPrice: number | null; maxPrice: number | null };
    /** Rows omitted because their total is unknown or outside the applied range. */
    priceExcluded?: number;
}
