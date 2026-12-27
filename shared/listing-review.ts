import type { CardSearchRequest, SearchListing } from "./card-search.ts";
import type { CatalogChoice } from "./search-plan.ts";
import { describesSetCode } from "./sets.ts";

export type IdentityField = "name" | "number" | "set" | "language" | "finish" | "edition" | "year" | "grader" | "grade";
/** verify: a second, more careful grade check of an already graded copy (used for the top picks). */
export type ListingReviewMode = "initial" | "deep" | "verify";
export interface PrintingAssessment {
    release: "original-base-set" | "celebrations" | "base-set-2" | "evolutions" | "other" | "unknown";
    edition: "first-edition" | "shadowless" | "unlimited" | null;
    confidence: "high" | "medium" | "low";
    observations: { feature: "anniversary-mark" | "expansion-symbol" | "copyright-line" | "edition-stamp" | "artwork-shadow" | "front-layout" | "variant-stamp";
        value: "present" | "absent" | "unreadable"; photoIndices: number[]; evidence: string }[];
}
export interface ListingReviewRequest { listingId: string; searchId: string; criteria: CardSearchRequest; mode?: ListingReviewMode }
export type AiCardCondition = "mint" | "near-mint" | "lightly-played" | "moderately-played" | "heavily-played" | "damaged";
export interface ConditionAssessment {
    condition: AiCardCondition | null;
    /** Canonical integer PSA-style photo estimate used for comparison; never a certified slab grade. */
    grade: number | null;
    /** Independently assessed CGC-style estimate in half-point steps. Absent on legacy evidence. */
    cgcGrade?: number | null;
    /** The neighboring condition the photos fit nearly as well, when they put the copy on the line. */
    closeTo?: AiCardCondition | null;
    summary: string;
    confidence: "high" | "medium" | "low";
    coverage: { front: boolean; back: boolean; surface: boolean };
    findings: { area: "front" | "back" | "corners" | "edges" | "surface" | "centering"; detail: string;
        photoIndices: number[]; severity: "none-visible" | "trace" | "minor" | "moderate" | "major" | "unassessable" }[];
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
    /** The pictured printing has only one cataloged finish, and this visual guess disagreed. */
    supersededByCatalog?: boolean;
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
    source: IdentityObservation["source"] | "catalog";
    photoIndex: number | null;
    evidence: string;
}
export const PRICE_OUTSIDE_SEARCH = "The refreshed total is outside your selected price range.";
/** The right card, turned away only because its photographed condition isn't the one searched for. */
export const CONDITION_OUTSIDE_SEARCH = "The visible condition does not meet your selected condition.";

export interface ListingReview {
    listingId: string;
    /** Visibility signal only. It cannot establish damage or lower a grade. */
    backBorderRisk?: "unresolved" | "interrupted";
    /** The condition comes from the stronger AI's grade, not from the full check's own. */
    strongGrade?: boolean;
    /** The photos behind that grade: the front, the back, then any others. */
    strongGradePhotos?: number[];
    /** What the photos show by our own rules, kept when the listing's words changed the condition shown. */
    photoAssessment?: ConditionAssessment;
    /** The AI's own answer, exactly as it came. Every condition shown is worked out from it again, so no rule is ever applied to its own result. */
    readAssessment?: ConditionAssessment;
    /** The strong grade's photos were cropped inside the card's border, so its corners and edges weren't seen. */
    cornersCropped?: true;
    /** Internal mark, never shown: what this copy's full check still leaves open, and which extra checks were tried. */
    unsettled?: { question: "answer" | "printing" | "wear"; closerLook: boolean; sellerPage: boolean };
    /** The full check settled the card and its offer but could not grade it, so only the stronger AI's grade can make it a pick. */
    gradeOpen?: true;
    /** The photos can't be graded, so the condition is the best they prove (server/search/cautious-grade.ts). */
    cautiousGrade?: true;
    /** Authoritative getItem snapshot, independent of the AI's inspected photos. */
    listingSnapshot?: SearchListing;
    /** Fresh seller/structure/condition/quote checks stopped this row before AI. */
    preflightExcluded?: boolean;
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
    /** Lightweight first-photo admission; full-photo assessment establishes the final identity. */
    identityTriage?: "plausible" | "rejected";
    /** Actual printing established from independent seller-photo observations
     * joined to catalog evidence, never inferred from the wanted card. */
    identifiedCard?: CatalogChoice;
    /** Original constraints with only missing identity fields filled from the
     * photographed printing. Selecting this group requires no new extraction. */
    resolvedCriteria?: CardSearchRequest;
    /** Stronger full-gallery identity evidence takes precedence over an ordinary
     * reading of the same unchanged listing; it is not a confidence score. */
    identityAnalysis?: "standard" | "full-photo-reasoning" | "full-photo-assessment";
    /** Certificate records describe the number. They cannot authenticate the physical holder. */
    certificate?: {
        number: string;
        source: "photo" | "seller";
        status: "matched" | "unavailable" | "conflict" | "inconclusive";
        checkedAt?: string;
    };
    /** Standard label read on the same seller photo. This is not an authentication check. */
    /** A graded label check that failed only because the photos left something
     * unsettled, never because they showed a wrong copy. The queue may give it
     * one second look. Absent on a pass and on a rejection with positive proof. */
    labelUnsure?: "label" | "printing" | "photos";
    slabLabel?: {
        grader: "PSA" | "CGC" | "BGS";
        grade: string;
        photoIndex: number;
        text?: string;
        editionLine?: "printed" | "blank" | "unreadable";
        finish: "holo" | "reverse-holo" | "non-holo";
        edition: "first-edition" | "shadowless" | "unlimited";
        /** Advisory only. Cosmetic holder wear does not alter the printed grade or price. */
        holderWarning?: string;
    };
    conditionStatus?: "not-reviewed" | "not-required" | "complete" | "insufficient-evidence" | "failed";
    /** A partial photo screen can advance a copy, never recommend it. */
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
    /** Everything about this copy checks out except that eBay gave no delivery cost for it. */
    awaitingDelivery?: boolean;
    /** Authoritative refreshed quote; null totals must not fall back to old prices. */
    refreshedTerms?: {
        price: number | null;
        shipping: number | null;
        total: number | null;
        shippingDestination: string | null;
        checkedAt: string;
        availability: "ACTIVE" | "UNAVAILABLE" | "UNKNOWN";
        seller?: import("./types.ts").Seller | null;
        authenticityGuarantee?: boolean;
    };
}

export interface ListingOfferRefresh {
    listingId: string;
    sourceFingerprint: string;
    offerAvailable: boolean;
    refreshedTerms: NonNullable<ListingReview["refreshedTerms"]>;
    reasons: string[];
}

/** A note that only describes wear, such as "deep fold creases cross the card front", names no stamp. */
const describesWear = (evidence: string) => /\b(?:creas\w*|fold\w*|crumpl\w*|bend\w*|bent|dent\w*|scratch\w*|scuff\w*|whitening|wear|tears?|torn|stains?)\b/i.test(evidence) &&
    !/\b(?:stamp\w*|logo|emblem|staff|winner|prerelease|league|promo\w*|symbol|print\w*|text|letter\w*|foil)\b/i.test(evidence);
/** A seller's price sticker, tag, handwriting or condition note, such as a turquoise "MP-" sticker on the holder. A note that also names an event keeps its stamp. */
const describesSellerMark = (evidence: string) => (/\b(?:stickers?|price tags?|post-?its?|handwrit\w*|marker|(?:on|over) the (?:holder|sleeve|case|top ?loader))\b/i.test(evidence) || /(?:^|[^A-Za-z])(?:NM|LP|MP|HP|DMG)(?![A-Za-z])/.test(evidence)) &&
    !/\b(?:logo|emblem|staff|winner|pre-?release|league|promo\w*|championships?|anniversary|celebrations?|edition|gold|foil)\b/i.test(evidence);
/** The energy symbol every copy has beside its weakness, resistance or retreat cost. A quoted word or a named event is still a stamp. */
const describesEnergySymbol = (evidence: string) => /\b(?:weakness|resistance|retreat)\b/i.test(evidence) && /\b(?:circ\w*|round|symbol|mark\w*|icon|dot)\b/i.test(evidence) &&
    !/["\u201c\u201d]|\b(?:stamp\w*|logo|emblem|staff|winner|pre-?release|league|promo\w*|championships?|anniversary|celebrations?|edition|gold|foil)\b/i.test(evidence);
/** A stamp added to the card, not wear, a seller's sticker, an energy symbol or the set code every copy has beside its number. */
export const isAddedStamp = ({ feature, value, evidence }: PrintingAssessment["observations"][number]) =>
    feature === "variant-stamp" && value === "present" && !describesSetCode(evidence) && !describesWear(evidence) && !describesSellerMark(evidence) && !describesEnergySymbol(evidence);
/** One legible close-up can clear glare in another view. A positive stamp
 * always wins, including on a resumed or previously ranked review. */
export function variantStampState(assessment: PrintingAssessment | undefined, photos: ListingReview["photos"]) {
    const marks = assessment?.observations.filter(item => item.feature === "variant-stamp") ?? [];
    if (marks.some(isAddedStamp)) return "present";
    return marks.some(item => item.value !== "unreadable" && item.evidence.trim() && item.photoIndices.length &&
        item.photoIndices.every(index => photos.some(photo => photo.index === index))) ? "absent" : "unreadable";
}
/** The photos show the stamp area clearly and nothing is stamped there, whatever the seller's words say. */
export const photosShowNoStamp = (assessment: PrintingAssessment | undefined, photos: ListingReview["photos"]) =>
    assessment !== undefined && assessment.confidence !== "low" && variantStampState(assessment, photos) === "absent";
