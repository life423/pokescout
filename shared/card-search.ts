import type { Seller } from "./types.ts";

export interface CardSearchRequest {
    name: string;
    year?: number;
    number?: string;
    set?: string;
    finish?: "any" | "holo" | "reverse-holo" | "non-holo";
    condition?: "near-mint" | "lightly-played" | "any";
    grader?: "raw" | "PSA" | "CGC" | "BGS";
    grade?: string;
    edition?: "any" | "unlimited" | "first-edition" | "shadowless";
    /** Inclusive USD item price plus quoted shipping, before tax. Null means no bound. */
    minPrice?: number | null;
    maxPrice?: number | null;
}

export interface SearchListing {
    id: string;
    title: string;
    url: string;
    image: string | null;
    price: number | null;
    shipping: number | null;
    total: number | null;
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
    detailChecks: number;
    excluded: number;
    verified: SearchListing[];
    candidates: SearchListing[];
    best: SearchListing | null;
    notice: string;
    /** Detail checks ended early; completed quotes remain usable within this sample. */
    partialReason?: "detail-time-limit" | "provider-unavailable";
    priceRange?: { minPrice: number | null; maxPrice: number | null };
    /** Rows omitted because their total is unknown or outside the applied range. */
    priceExcluded?: number;
}
