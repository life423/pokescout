import type { CardSearchRequest } from "./card-search.ts";

export type IdentityField = "name" | "number" | "set" | "language" | "finish" | "edition" | "year" | "grader" | "grade";
export type ListingReviewMode = "initial" | "deep";
export interface PrintingAssessment {
    release: "original-base-set" | "celebrations" | "base-set-2" | "evolutions" | "other" | "unknown";
    edition: "first-edition" | "shadowless" | "unlimited" | null;
    confidence: "high" | "medium" | "low";
    observations: { feature: "anniversary-mark" | "expansion-symbol" | "copyright-line" | "edition-stamp" | "artwork-shadow" | "front-layout";
        value: "present" | "absent" | "unreadable"; photoIndices: number[]; evidence: string }[];
}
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
    /** A clear, agreeing seller photo resolved this incorrect seller-text claim. */
    supersededByPhoto?: boolean;
}
export interface ResolvedListingIdentity {
    field: IdentityField;
    value: string;
    source: "photo" | "catalog";
    photoIndices: number[];
    evidence: string;
    /** Original contradicted seller text, retained for provenance rather than as a veto. */
    sellerCorrections: string[];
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
    /** Technical failures must not replace an older usable assessment of unchanged evidence. */
    analysisOutcome?: "assessed" | "invalid-response" | "no-usable-photos";
    reviewStage?: "identity" | "condition";
    identityStatus?: "confirmed" | "conflicting" | "unresolved";
    /** Stronger full-gallery identity evidence takes precedence over an ordinary
     * reading of the same unchanged listing; it is not a confidence score. */
    identityAnalysis?: "standard" | "full-photo-reasoning";
    conditionStatus?: "not-reviewed" | "not-required" | "complete" | "insufficient-evidence" | "failed";
    conditionConcerns?: { kind: "different-card" | "different-release" | "multiple-copies" | "stock-photo"; photoIndices: number[]; evidence: string }[];
    printingAssessment?: PrintingAssessment;
    printingStatus?: "supported" | "conflicting" | "unresolved" | "not-required";
    /** An initial review may need more views before it can be recommended. */
    needsFullReview?: boolean;
    /** Number of distinct seller views actually supplied to this analysis. */
    reviewedPhotoCount?: number;
    photoCoverage?: { attempted: number; failed: number; omitted: number; duplicates: number };
    /** Byte-identical supplied URLs point to the one actually sent to the model. */
    duplicatePhotos?: { url: string; duplicateOf: string }[];
    conditionAssessment?: ConditionAssessment;
    availablePhotoCount?: number;
    sourceFingerprint?: string;
    resolvedQuestions?: ResolvedListingQuestion[];
    resolvedIdentity?: ResolvedListingIdentity[];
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
