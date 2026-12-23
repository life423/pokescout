// Names the first current-pipeline rule that keeps a saved assessment out of the final
// comparison. Each check calls the pipeline's own exported predicate; only the order is
// restated here, and the scorer cross-checks the verdict against passesPhotoChecks.
import type { CardSearchRequest } from "../../shared/card-search.ts";
import { supportedQuality, hasUnresolvedIdentityConflict, supportedReview, unresolvedRefreshReasons } from "../../shared/deals.ts";
import { photosShowNoStamp, variantStampState, type ListingReview } from "../../shared/listing-review.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import { listedAsDamaged, sellerDisclosesCardCrease, sellerDisclosesCardInk, sellerDisclosesCardPeel, sellerDisclosesCardTape,
    sellerDisclosesDamagedCondition, sellerDisclosesMintConflict, sellerDisclosesSevereDamage, unresolvedEdgeMark } from "../../server/ebay/card-damage.ts";
import { passesPhotoChecks, recommendable } from "../../server/search/deal-evaluation.ts";
import { inspectDetailsForReview } from "../../server/search/card-search.ts";
import { observedCrease } from "../../server/search/listing-condition.ts";

/** Assessments saved before the stamp check (16f8d70, December 20) carry no stamp observation at all. */
export const STALE_STAMP_REASON = "no variant-stamp observation (assessment predates the stamp check)";

/** Why a saved review does not count as a finished assessment (supportedReview with final=true). */
export function unsupportedReason(review: ListingReview, criteria: Required<CardSearchRequest>): string | null {
    if (supportedReview(review, criteria, true)) return null;
    const stamp = criteria.grader === "raw" ? variantStampState(review.printingAssessment, review.photos) : "absent";
    if (stamp === "present") return "a variant stamp is present";
    if (stamp !== "absent") return review.printingAssessment?.observations.some(item => item.feature === "variant-stamp")
        ? "variant stamp unreadable in the photos" : STALE_STAMP_REASON;
    if (review.analysisOutcome !== "assessed") return `assessment outcome ${review.analysisOutcome ?? "missing"}`;
    if (review.verdict !== "likely-match") return `identity verdict ${review.verdict ?? "missing"}`;
    if (review.eligibleForComparison !== true) return "not eligible for comparison";
    if (review.reviewStatus !== "complete") return `review ${review.reviewStatus ?? "unfinished"}`;
    if (!["supported", "not-required"].includes(review.printingStatus ?? "")) return `printing ${review.printingStatus ?? "unconfirmed"}`;
    if (!Array.isArray(review.unresolvedFields) || review.unresolvedFields.length) return `unresolved ${(review.unresolvedFields ?? []).join(", ") || "fields"}`;
    if (hasUnresolvedIdentityConflict(review)) return "unresolved identity conflict";
    if (review.mode !== "deep" || review.reviewStage !== "condition" || review.identityStatus !== "confirmed" || review.conditionStatus !== "complete")
        return "no full photo condition assessment";
    if (!Number.isInteger(review.reviewedPhotoCount) || !review.reviewedPhotoCount || review.photos.length !== review.reviewedPhotoCount) return "not every selected photo was reviewed";
    if (!review.sourceFingerprint) return "no listing fingerprint";
    if (supportedQuality(review, criteria) === null) return "no supported condition grade";
    return "unsupported review (other)";
}

/** The first photo or seller check that fails, or null when passesPhotoChecks accepts the copy. */
export function photoCheckReason(details: ListingDetails, review: ListingReview, criteria: Required<CardSearchRequest>, now: number): string | null {
    if (passesPhotoChecks(details, review, criteria, now)) return null;
    const assessment = review.conditionAssessment;
    if (criteria.grader === "raw") {
        if (!recommendable(review)) {
            if (!assessment) return "not recommendable: no condition assessment";
            if (assessment.confidence === "low") return "not recommendable: low-confidence grade";
            if (!assessment.coverage.front || !assessment.coverage.back) return "not recommendable: front or back not covered";
            return "not recommendable: unresolved fold line or no assessable corner/edge finding";
        }
        if (unresolvedEdgeMark(review, details.title, details.cardCondition)) return "unresolved edge mark";
        if ((listedAsDamaged(details.title, details.cardCondition) || sellerDisclosesDamagedCondition(details.conditionNotes)) && assessment?.condition !== "damaged")
            return "seller lists it as damaged but the photo grade is not damaged";
        const notes = [details.title, ...details.conditionNotes];
        if ((assessment?.condition === "near-mint" || assessment?.condition === "mint") && sellerDisclosesMintConflict(notes)) return "seller wording conflicts with a near-mint grade";
        const crease = assessment?.findings.some(observedCrease);
        if (crease && ((assessment?.grade ?? 10) > 3 || (assessment?.cgcGrade ?? 10) > 3)) return "observed crease graded above 3";
        if (sellerDisclosesCardCrease(notes) && !crease) return "seller discloses a crease the photos do not show";
        if (sellerDisclosesSevereDamage(notes)) return "seller discloses severe damage";
        if (sellerDisclosesCardTape(notes)) return "seller discloses tape";
        if (sellerDisclosesCardPeel(notes)) return "seller discloses peeling";
        if (sellerDisclosesCardInk(notes)) return "seller discloses ink";
    }
    const unsupported = unsupportedReason(review, criteria);
    if (unsupported) return unsupported;
    if (details.id !== review.listingId) return "details belong to another listing";
    const checked = inspectDetailsForReview(details, criteria, now, review.resolvedIdentity, photosShowNoStamp(review.printingAssessment, review.photos));
    if (checked.excluded) return `listing check: ${checked.reasons[0] ?? "excluded"}`;
    const blocking = unresolvedRefreshReasons(review, checked.reasons).find(reason =>
        /below 95|disagree|special printing|qualifier|premium grading|availability|printing is not confirmed|requested year is not confirmed/i.test(reason));
    return blocking ? `listing check: ${blocking}` : "photo or seller check (other)";
}
