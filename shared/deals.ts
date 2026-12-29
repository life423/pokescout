import { matchesRawCondition, labelGrades, type CardSearchRequest } from "./card-search.ts";
import { CONDITION_OUTSIDE_SEARCH, variantStampState, type ListingOfferRefresh, type ListingReview } from "./listing-review.ts";
import { setKey } from "./sets.ts";
import { cents } from "./money.ts";
import { normalizedPhoto } from "./listing-evidence.ts";
import type { ConditionCode } from "./photo-grade.ts";

type Slab = NonNullable<ListingReview["slabLabel"]>;
export const GRADED_PICK_LIMIT = 3;
export function sameSlabPrinting(a: Slab, b: Slab) {
    return a.grader === b.grader && a.grade === b.grade && a.edition === b.edition && a.finish === b.finish;
}

/** Any edition broadens eligibility. Compare only equivalents of the cheapest
 * supported copy, using the same tie order for scheduling and final results. */
export function leadingGradedOffers(reviews: ListingReview[]): ListingReview[] {
    const ordered = [...reviews].sort((a, b) => cents(a.refreshedTerms!.total!) - cents(b.refreshedTerms!.total!) ||
        // At one price, the case without a known scratch goes first.
        Number(Boolean(a.slabLabel?.holderWarning)) - Number(Boolean(b.slabLabel?.holderWarning)) ||
        Number(Boolean(b.refreshedTerms?.authenticityGuarantee)) - Number(Boolean(a.refreshedTerms?.authenticityGuarantee)) ||
        (b.refreshedTerms?.seller?.feedbackScore ?? 0) - (a.refreshedTerms?.seller?.feedbackScore ?? 0) ||
        a.listingId.localeCompare(b.listingId));
    const lead = ordered[0]?.slabLabel;
    return lead ? ordered.filter(row => row.slabLabel && sameSlabPrinting(lead, row.slabLabel)) : [];
}

/** Buyer-facing wording on new raw recommendations. Older saves and slabs omit it. */
export interface PickWording {
    headline: string;
    points: string[];
    /** Runners-up only. The client adds the price difference separately. */
    difference?: string;
}
export interface DealRecommendation extends Partial<PickWording> {
    /** Fresh seller label for display only, kept out of grading and ranking. */
    sellerCondition?: string;
    listingId: string;
    label: "best-overall" | "good-deal";
    alternative?: "next" | "third" | "tie" | "tie-second";
    /** Built from validated comparisons, never a model-generated monetary appraisal. */
    reason: string;
    sourceFingerprint: string;
    total: number;
}
export interface DealEvidenceSnapshot { listingId: string; key: string }
export interface MarketSale {
    id: number; title: string; price: number; currency: "USD"; soldAt: string; url: string;
    saleType: "auction" | "fixed_price" | "best_offer_accepted";
    /** The condition an ungraded sale's title states, null when it states none. */
    condition?: ConditionCode | null;
}
export interface MarketComparison {
    originalPhotosChecked?: true;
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
    /** Final eBay quotes used to rank graded copies, including withdrawals. */
    gradedOffers?: ListingOfferRefresh[];
    /** Reviews whose grade the second-opinion check made stricter; the page replaces its copies. */
    verifiedReviews?: ListingReview[];
    verificationLimited?: boolean;
    marketComparisons: MarketComparison[];
    notice: string;
}

/** Canonical private search identity; never used as a cross-user evidence key. */
export function dealCriteriaKey(criteria: CardSearchRequest | null): string {
    const norm = (value: string | undefined) => (value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    const price = (value: unknown) => value == null || typeof value === "string" && !value.trim() ? null : Number(value);
    return JSON.stringify([norm(criteria?.name), criteria?.year || 0, norm(criteria?.number), norm(criteria?.set),
        criteria?.finish ?? "any", criteria?.condition ?? "any", criteria?.grader ?? "raw",
        criteria?.grader && criteria.grader !== "raw" ? criteria.grade ?? "" : "", criteria?.edition ?? "any",
        price(criteria?.minPrice), price(criteria?.maxPrice)]);
}

export const conditionOrder = { damaged: 0, "heavily-played": 1, "moderately-played": 2, "lightly-played": 3, "near-mint": 4, mint: 5 };
// On these CGC slabs a finish observation can be glare on an ordinary e-Reader card.
// Check the actual transcript both when reading the slab and when ranking saved reviews.
const readerSets = new Set(["Expedition Base Set", "Aquapolis", "Skyridge"].map(setKey));
export function needsReverseLabel(set: string, label: Slab): boolean {
    return label.grader === "CGC" && label.finish === "reverse-holo" && readerSets.has(setKey(set)) &&
        !/\b(?:reverse|rev\.?)[\s-]*(?:holo(?:foil|graphic)?|foil)\b/i.test(label.text ?? "");
}

export function supportedQuality(review: ListingReview, criteria: CardSearchRequest | null): number | null {
    if (criteria?.grader && criteria.grader !== "raw") {
        const label = review.slabLabel;
        if (review.certificate?.status === "conflict" || !label || needsReverseLabel(criteria.set || review.identifiedCard?.set || "", label) ||
            label.grader !== criteria.grader || label.grade !== criteria.grade || !labelGrades(label.grader).includes(label.grade) ||
            review.conditionStatus !== "not-required" || review.identityTriage === "rejected" ||
            criteria.finish && criteria.finish !== "any" && label.finish !== criteria.finish ||
            criteria.edition && criteria.edition !== "any" && label.edition !== criteria.edition ||
            !review.photos.some(photo => photo.index === label.photoIndex) ||
            !(["grader", "grade"] as const).every(field => review.resolvedIdentity?.some(item =>
                item.field === field && item.source === "photo" && item.value === label[field] && item.photoIndices.includes(label.photoIndex)))) return null;
        return Number(label.grade);
    }
    const c = review.conditionAssessment;
    if (!matchesRawCondition(criteria?.condition, c)) return null;
    if (!c?.condition || !Object.hasOwn(conditionOrder, c.condition) || c.grade === null || !Number.isInteger(c.grade) || c.grade < 1 || c.grade > 10 ||
        review.identityAnalysis === "full-photo-assessment" && !review.cautiousGrade && !c.findings.some(finding => finding.severity !== "unassessable" && finding.photoIndices.length > 0)) return null;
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

/** Coverage flags on older cautious grades can be synthetic. Use cited seller views. */
export function assessedSides(review: Pick<ListingReview, "conditionAssessment" | "conditionConcerns" | "remainingQuestions" | "photos">) {
    const a = review.conditionAssessment;
    const stock = review.conditionConcerns?.filter(issue => issue.kind === "stock-photo") ?? [];
    const unknownStock = !stock.length && review.remainingQuestions?.some(q => /^A photo may be a stock image/.test(q));
    const views = (side: "front" | "back") => {
        if (unknownStock || !a?.coverage?.[side]) return [];
        return (a.findings ?? []).flatMap(f => {
            if (f.area !== side || !["none-visible", "trace", "minor", "moderate", "major"].includes(f.severity)) return [];
            return (f.photoIndices ?? []).flatMap(i => {
                if (!Number.isSafeInteger(i) || i < 1 || stock.some(c => !c.photoIndices.length || c.photoIndices.includes(i))) return [];
                const url = review.photos?.find(p => p.index === i)?.url?.trim();
                return url ? [normalizedPhoto(url)] : [];
            });
        });
    };
    const front = views("front");
    return { front: front.length > 0, back: views("back").some(url => !front.includes(url)) };
}

export function hasAssessedSides(review: ListingReview): boolean {
    const sides = assessedSides(review);
    return sides.front && sides.back;
}

export function supportedReview(review: ListingReview, criteria: CardSearchRequest | null, final = false): boolean {
    if (final && (!criteria?.grader || criteria.grader === "raw") && !hasAssessedSides(review)) return false;
    if (criteria?.grader === "raw" && variantStampState(review.printingAssessment, review.photos) !== "absent") return false;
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

export const DELIVERY_UNKNOWN = "Delivery cost is not confirmed for your destination.";
/** The same finished photo check once delivery is known, when that was all it lacked. */
export function withDelivery(review: ListingReview, terms: NonNullable<ListingReview["refreshedTerms"]>): ListingReview {
    if (!review.awaitingDelivery || terms.total === null) return review;
    const { awaitingDelivery: _, ...rest } = review;
    const open = (questions: string[]) => questions.filter(question => question !== DELIVERY_UNKNOWN);
    return { ...rest, refreshedTerms: terms, eligibleForComparison: !review.warnings.includes(CONDITION_OUTSIDE_SEARCH), warnings: open(review.warnings),
        ...(review.remainingQuestions && { remainingQuestions: open(review.remainingQuestions) }) };
}

export const STOCK_PHOTO = /^A photo may be a stock image|^Some photos are too unclear/;
/** The same finished check with the searched condition left out, for a copy whose grade isn't settled yet. */
export function anyCondition(review: ListingReview): ListingReview {
    if (review.eligibleForComparison || !review.warnings.includes(CONDITION_OUTSIDE_SEARCH)) return review;
    const open = (questions: string[]) => questions.filter(question => question !== CONDITION_OUTSIDE_SEARCH);
    const remainingQuestions = open(review.remainingQuestions ?? review.warnings);
    return { ...review, warnings: open(review.warnings), remainingQuestions, eligibleForComparison: review.verdict === "likely-match" &&
        review.refreshedTerms?.availability === "ACTIVE" && review.refreshedTerms.total !== null && remainingQuestions.every(question => STOCK_PHOTO.test(question)) };
}

/** A decision is obsolete after any change to assessed quality, identity or money. */
export function dealEvidenceKey(review: ListingReview): string {
    const terms = review.refreshedTerms;
    return JSON.stringify([review.listingId, review.sourceFingerprint, review.checkedAt, review.mode, review.analysisOutcome,
        review.verdict, review.eligibleForComparison, review.reviewStatus, review.reviewStage, review.identityStatus, review.conditionStatus, review.printingStatus, review.printingAssessment,
        review.unresolvedFields, ...(review.slabLabel ? [review.slabLabel, review.certificate, terms?.seller, terms?.authenticityGuarantee] : []), review.resolvedIdentity, review.observations, review.conditionAssessment, review.reviewedPhotoCount, review.availablePhotoCount, review.photoCoverage,
        terms?.price, terms?.shipping, terms?.total,
        terms?.shippingDestination, terms?.availability]);
}

/** Seller gaps resolved by unchanged evidence must not return after a price check. */
export function applyOfferRefresh(review: ListingReview, refresh: ListingOfferRefresh): { offerChecked: boolean; result: ListingReview } {
    const sameEvidence = review.listingId === refresh.listingId && Boolean(review.sourceFingerprint) && review.sourceFingerprint === refresh.sourceFingerprint;
    const concerns = !sameEvidence ? ["Seller details changed. Check this listing again before comparing this offer."] : unresolvedRefreshReasons(review, refresh.reasons);
    return { offerChecked: sameEvidence && refresh.offerAvailable, result: { ...review, refreshedTerms: refresh.refreshedTerms,
        ...(!sameEvidence && { conditionAssessment: undefined, reviewStatus: "insufficient-evidence" as const, photos: [] }),
        eligibleForComparison: review.eligibleForComparison === true && sameEvidence && refresh.offerAvailable,
        warnings: [...new Set([...review.warnings, ...concerns])], remainingQuestions: [...new Set([...(review.remainingQuestions ?? []), ...concerns])] } };
}

export function unresolvedRefreshReasons(review: ListingReview, reasons: string[]): string[] {
    const missingMetadata = /^(?:The exact card name is not confirmed in item specifics\.|English language is not confirmed in item specifics\.|The requested year is not confirmed in item specifics\.|The exact card number is not confirmed\.|The set is not confirmed in item specifics\.|The finish is not confirmed in item specifics\.|The selected printing is not confirmed\.|The grading company is not confirmed in item specifics\.|The exact grade is not confirmed in item specifics\.|The seller has not confirmed that the card is ungraded\.)$/;
    const resolved = new Set((review.resolvedQuestions ?? []).filter(answer => missingMetadata.test(answer.question) &&
        (answer.source !== "photo" || answer.photoIndex !== null && review.photos.some(photo => photo.index === answer.photoIndex))).map(answer => answer.question));
    return [...new Set(reasons.filter(reason => !resolved.has(reason)))];
}
