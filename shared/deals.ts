import type { CardSearchRequest } from "./card-search.ts";
import type { ListingReview } from "./listing-review.ts";

export interface DealEvaluationRequest { searchId: string; criteria: CardSearchRequest; listingIds: string[] }
export interface DealRecommendation {
    listingId: string;
    label: "best-overall" | "good-deal";
    /** Built from validated comparisons, never a model-generated monetary appraisal. */
    reason: string;
    sourceFingerprint: string;
    total: number;
}
export interface DealEvidenceSnapshot { listingId: string; key: string }
export interface MarketSale {
    id: number; title: string; price: number; currency: "USD"; soldAt: string; url: string;
    saleType: "auction" | "fixed_price" | "best_offer_accepted";
}
export interface MarketComparison {
    source: "PKMNPrices";
    basis: "recorded-sales";
    identity: { name: string; number: string; set: string; finish: Exclude<CardSearchRequest["finish"], "any" | undefined>;
        edition: Exclude<CardSearchRequest["edition"], "any" | undefined> };
    attribution: "exact";
    /** A raw photo estimate never makes certified sales a valuation of that copy. */
    applicability: "certified-grade" | "reference-only";
    label: string;
    grader: "raw" | "PSA" | "CGC" | "BGS";
    grade: string | null;
    /** Ungraded sales do not establish the condition of the photographed offer. */
    condition: null;
    gradeQualifier: null;
    currency: "USD";
    median: number;
    sampleSize: number;
    periodDays: 90;
    checkedAt: string;
    sales: MarketSale[];
    note: string;
}
export interface DealEvaluation {
    status: "complete" | "insufficient-evidence";
    searchId: string;
    criteriaKey: string;
    shippingDestination: string | null;
    checkedAt: string;
    basis: "current-offer-comparison";
    recommendations: DealRecommendation[];
    /** Diagnostics only: unsupported optional model choices are not shown. */
    omittedAlternativeCount?: number;
    evaluatedListingIds: string[];
    excludedListingIds: string[];
    evidence: DealEvidenceSnapshot[];
    marketComparisons: MarketComparison[];
    notice: string;
}

/** Canonical private search identity; never used as a cross-user evidence key. */
export function dealCriteriaKey(criteria: CardSearchRequest | null): string {
    const norm = (value: string | undefined) => (value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    const price = (value: unknown) => value == null || typeof value === "string" && !value.trim() ? null : Number(value);
    return JSON.stringify([norm(criteria?.name), criteria?.year || 0, norm(criteria?.number), norm(criteria?.set),
        criteria?.finish ?? "any", criteria?.condition ?? "near-mint", criteria?.grader ?? "raw",
        criteria?.grader && criteria.grader !== "raw" ? criteria.grade ?? "" : "", criteria?.edition ?? "any",
        price(criteria?.minPrice), price(criteria?.maxPrice)]);
}

export const conditionOrder = { damaged: 0, "heavily-played": 1, "moderately-played": 2, "lightly-played": 3, "near-mint": 4, mint: 5 };
export function supportedQuality(review: ListingReview, criteria: CardSearchRequest | null): number | null {
    if (criteria?.grader && criteria.grader !== "raw") {
        const grade = Number(criteria.grade);
        return Number.isFinite(grade) && grade >= 1 && grade <= 10 ? grade : null;
    }
    const c = review.conditionAssessment;
    if (!c?.condition || !Object.hasOwn(conditionOrder, c.condition) || c.grade === null || !Number.isInteger(c.grade) || c.grade < 1 || c.grade > 10 ||
        review.identityAnalysis === "full-photo-assessment" && !c.findings.some(finding => finding.severity !== "unassessable" && finding.photoIndices.length > 0)) return null;
    if (review.identityAnalysis === "full-photo-assessment" && (typeof c.cgcGrade !== "number" || c.cgcGrade < 1 || c.cgcGrade > 10 || !Number.isInteger(c.cgcGrade * 2))) return null;
    return conditionOrder[c.condition] * 11 + c.grade;
}

/** A seller-text correction never suppresses contradictory photographed facts. */
export function hasUnresolvedIdentityConflict(review: ListingReview): boolean {
    return review.observations.some(observation => observation.relation === "conflicts" &&
        !(observation.source !== "photo" && observation.supersededByPhoto === true &&
            review.resolvedIdentity?.some(identity => identity.field === observation.field && identity.value.trim() &&
                (identity.source === "photo" || ["set", "year"].includes(identity.field) && identity.source === "catalog") && identity.photoIndices.length > 0 &&
                identity.photoIndices.every(index => review.photos.some(photo => photo.index === index)))));
}

export function supportedReview(review: ListingReview, criteria: CardSearchRequest | null, final = false): boolean {
    const fullCoverage = review.mode === "deep" && review.reviewStage === "condition" && review.identityStatus === "confirmed" &&
        (criteria?.grader && criteria.grader !== "raw" ? ["complete", "not-required"].includes(review.conditionStatus ?? "") : review.conditionStatus === "complete") &&
        Number.isInteger(review.reviewedPhotoCount) && review.reviewedPhotoCount! > 0 &&
        review.photos.length === review.reviewedPhotoCount;
    return review.analysisOutcome === "assessed" && review.verdict === "likely-match" && review.eligibleForComparison === true &&
        review.reviewStatus === "complete" && ["supported", "not-required"].includes(review.printingStatus ?? "") &&
        Array.isArray(review.unresolvedFields) && review.unresolvedFields.length === 0 &&
        !hasUnresolvedIdentityConflict(review) &&
        (!final || fullCoverage) && Boolean(review.sourceFingerprint) && supportedQuality(review, criteria) !== null;
}

/** A decision is obsolete after any change to assessed quality, identity or money. */
export function dealEvidenceKey(review: ListingReview): string {
    const terms = review.refreshedTerms;
    return JSON.stringify([review.listingId, review.sourceFingerprint, review.checkedAt, review.mode, review.analysisOutcome,
        review.verdict, review.eligibleForComparison, review.reviewStatus, review.reviewStage, review.identityStatus, review.conditionStatus, review.printingStatus, review.printingAssessment,
        review.unresolvedFields, review.resolvedIdentity, review.observations, review.conditionAssessment, review.reviewedPhotoCount, review.availablePhotoCount, review.photoCoverage,
        terms?.price, terms?.shipping, terms?.total,
        terms?.shippingDestination, terms?.availability]);
}

/** Seller gaps resolved by unchanged evidence must not return after a price check. */
export function unresolvedRefreshReasons(review: ListingReview, reasons: string[]): string[] {
    const missingMetadata = /^(?:The exact card name is not confirmed in item specifics\.|English language is not confirmed in item specifics\.|The requested year is not confirmed in item specifics\.|The exact card number is not confirmed\.|The set is not confirmed in item specifics\.|The finish is not confirmed in item specifics\.|The selected printing is not confirmed\.|The grading company is not confirmed in item specifics\.|The exact grade is not confirmed in item specifics\.|The seller has not confirmed that the card is ungraded\.)$/;
    const resolved = new Set((review.resolvedQuestions ?? []).filter(answer => missingMetadata.test(answer.question) &&
        (answer.source !== "photo" || answer.photoIndex !== null && review.photos.some(photo => photo.index === answer.photoIndex))).map(answer => answer.question));
    const conditionGap = "The card condition is not confirmed by the seller.";
    // Reconciliation already applied the requested condition. This replaces only
    // an absent seller field, never damage, conflicting wear or a price warning.
    if (review.eligibleForComparison && supportedQuality(review, { name: "", grader: "raw" }) !== null &&
        !(review.remainingQuestions ?? []).includes(conditionGap)) resolved.add(conditionGap);
    return [...new Set(reasons.filter(reason => !resolved.has(reason)))];
}
