import type { CardSearchRequest } from "./card-search.ts";

export type IdentityField = "name" | "number" | "set" | "language" | "finish" | "edition" | "year" | "grader" | "grade";
export type ListingReviewMode = "initial" | "deep";
export interface ListingReviewRequest { listingId: string; searchId: string; criteria: CardSearchRequest; mode?: ListingReviewMode }
export type AiCardCondition = "mint" | "near-mint" | "lightly-played" | "moderately-played" | "heavily-played" | "damaged";
export interface ConditionAssessment {
    condition: AiCardCondition | null;
    /** A photo-based estimate, separate from a certified slab grade. */
    grade: number | null;
    summary: string;
    confidence: "high" | "medium" | "low";
    coverage: { front: boolean; back: boolean; surface: boolean };
    findings: { area: "front" | "back" | "corners" | "edges" | "surface" | "centering"; detail: string;
        photoIndices: number[]; severity: "none-visible" | "minor" | "moderate" | "major" | "unassessable" }[];
}
export interface IdentityObservation {
    field: IdentityField;
    value: string;
    source: "photo" | "title" | "item-specifics";
    photoIndex: number | null;
    evidence: string;
    relation: "supports" | "conflicts" | "inconclusive" | "unrequested";
}
export interface ResolvedListingQuestion {
    field: IdentityField;
    /** Exact original missing-metadata reason, for replacing only that warning. */
    question: string;
    answer: string;
    source: IdentityObservation["source"];
    photoIndex: number | null;
    evidence: string;
}
export interface ListingReview {
    listingId: string;
    checkedAt: string;
    verdict: "likely-match" | "conflicting-evidence" | "unclear";
    summary: string;
    observations: IdentityObservation[];
    warnings: string[];
    photos: { index: number; url: string }[];
    limitations: string;
    mode?: ListingReviewMode;
    reviewStatus?: "complete" | "insufficient-evidence";
    conditionAssessment?: ConditionAssessment;
    availablePhotoCount?: number;
    sourceFingerprint?: string;
    resolvedQuestions?: ResolvedListingQuestion[];
    remainingQuestions?: string[];
    unresolvedFields?: IdentityField[];
    /** AI-supported comparison only; never authentication or a verified deal. */
    eligibleForComparison?: boolean;
    /** Authoritative refreshed quote; null totals must not fall back to old prices. */
    refreshedTerms?: {
        price: number | null;
        shipping: number | null;
        total: number | null;
        shippingDestination: string | null;
        checkedAt: string;
        availability: "ACTIVE" | "UNAVAILABLE" | "UNKNOWN";
    };
}

export interface ListingOfferRefresh {
    listingId: string;
    sourceFingerprint: string;
    offerAvailable: boolean;
    refreshedTerms: NonNullable<ListingReview["refreshedTerms"]>;
    reasons: string[];
}
