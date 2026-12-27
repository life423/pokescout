import { createHash } from "node:crypto";
import { matchesRawCondition, type CardSearchRequest } from "../../shared/card-search.ts";
import { CONDITION_OUTSIDE_SEARCH, type ConditionAssessment, type ListingReview } from "../../shared/listing-review.ts";
import { agreeingNotes, knownBox, withinSellerCeiling, withoutListingNotes } from "../../shared/condition-wording.ts";
import { anyCondition } from "../../shared/deals.ts";
import { readRecentCache, writeRecentCache } from "../lib/cache.ts";
import { StorageUnavailableError } from "../storage/index.ts";
import { createKeyedLock } from "../lib/keyed-lock.ts";
import { parseCardSearch } from "./card-search.ts";
import { compareCardNumbers } from "../../shared/card-number.ts";
import { setKey } from "../../shared/sets.ts";
import { sameCatalogName } from "../identity/catalog-name.ts";
import { normalizedPhoto } from "../../shared/listing-evidence.ts";
import { identityEvidenceStrength } from "./identity-receipt.ts";
import { withWearLimits } from "../grading/photo-grade.ts";
import { withoutCorners } from "./cropped-photos.ts";
import { validateConditionAssessment } from "./listing-condition.ts";

/** Private proof of downloaded bytes, separate from the AI's inspected sample. */
export interface ReviewPhotoEvidence { version: 1; photos: { url: string; hash: string }[] }
export interface ReviewContext { criteria: CardSearchRequest; review: ListingReview; photoEvidence?: ReviewPhotoEvidence }

/** A completed full-gallery assessment withheld the grade. A weaker receipt,
 * a missing download or a repeat of the same photos cannot resolve it. */
export function withheldFullReview(review: ListingReview): boolean {
    return review.mode === "deep" && review.identityAnalysis === "full-photo-assessment" &&
        review.analysisOutcome === "assessed" && review.reviewStage === "condition" &&
        review.conditionStatus === "insufficient-evidence" && review.reviewStatus === "insufficient-evidence" &&
        !review.eligibleForComparison && review.conditionAssessment?.condition === null;
}

export function repeatsWithheldReview(previous: ReviewContext, criteria: CardSearchRequest, fingerprint: string,
    evidence: ReviewPhotoEvidence | undefined): boolean {
    if (!fingerprint || previous.review.sourceFingerprint !== fingerprint || !previous.photoEvidence?.photos.length ||
        !withheldFullReview(previous.review) || JSON.stringify(previous.criteria) !== JSON.stringify(criteria)) return false;
    const prior = new Map(previous.photoEvidence.photos.map(p => [normalizedPhoto(p.url), p.hash]));
    return !evidence || evidence.photos.every(p => prior.get(normalizedPhoto(p.url)) === p.hash);
}
/** A selected photographed group can narrow an existing search; it cannot
 * silently change its budget, condition or explicit printing constraints. */
export function reviewCriteriaCompatible(original: CardSearchRequest, narrowed: CardSearchRequest, review: ListingReview, forFullAssessment = false): boolean {
    const from = parseCardSearch(original), next = parseCardSearch(narrowed);
    if (JSON.stringify(from) === JSON.stringify(next)) return true;
    if (forFullAssessment && review.identityTriage === "plausible" && review.identityAnalysis !== "full-photo-assessment" &&
        !review.preflightExcluded && review.identityStatus !== "conflicting" && review.verdict !== "conflicting-evidence" &&
        review.printingStatus !== "conflicting" && !review.conditionConcerns?.length) {
        // This authorizes stronger inspection, not eligibility. A provisional
        // catalog assignment cannot veto another printing within broad intent.
        return sameCatalogName(from.name, next.name) && Boolean(next.set && next.number) &&
            ["condition", "grader", "grade", "minPrice", "maxPrice"].every(key => from[key as keyof typeof from] === next[key as keyof typeof next]) &&
            (!from.number || compareCardNumbers(from.number, next.number) === true) && (!from.set || setKey(from.set) === setKey(next.set)) &&
            (!from.year || from.year === next.year) && (["finish", "edition"] as const).every(field => from[field] === "any" || from[field] === next[field]);
    }
    const resolved = review.resolvedCriteria && parseCardSearch(review.resolvedCriteria);
    if (!resolved || !review.identifiedCard || review.preflightExcluded || review.identityTriage === "rejected" ||
        review.identityStatus === "conflicting" || review.verdict === "conflicting-evidence" || review.printingStatus === "conflicting" ||
        review.conditionConcerns?.length || review.identityStatus !== "confirmed" && review.identityTriage !== "plausible") return false;
    // A plausible initial reading can choose a catalog group, but cannot invent
    // its identity. The saved catalog join must agree with the resolved target.
    if (!sameCatalogName(review.identifiedCard.name, resolved.name) || compareCardNumbers(review.identifiedCard.number, resolved.number) !== true ||
        setKey(review.identifiedCard.set) !== setKey(resolved.set)) return false;
    if (!sameCatalogName(from.name, next.name) || !sameCatalogName(resolved.name, next.name)) return false;
    if (["condition", "grader", "grade", "minPrice", "maxPrice"].some(key => from[key as keyof typeof from] !== next[key as keyof typeof next])) return false;
    if (from.number && compareCardNumbers(from.number, next.number) !== true || compareCardNumbers(resolved.number, next.number) !== true ||
        from.set && setKey(from.set) !== setKey(next.set) || setKey(resolved.set) !== setKey(next.set) ||
        from.year && from.year !== next.year || next.year && next.year !== resolved.year) return false;
    return (["finish", "edition"] as const).every(field =>
        (from[field] === "any" || from[field] === next[field]) && (next[field] === "any" || next[field] === resolved[field]));
}
const key = (searchId: string, listingId: string) => `private-listing-review:v1:${createHash("sha256").update(JSON.stringify([searchId, listingId])).digest("hex")}`;
const locked = createKeyedLock();
function identityFacts(review: ListingReview): string {
    return JSON.stringify({ fields: (review.resolvedIdentity ?? []).map(item => [item.field, item.value]).sort((a, b) => a[0]!.localeCompare(b[0]!)),
        release: review.printingAssessment?.release ?? null, edition: review.printingAssessment?.edition ?? null });
}
/** Owner-scoped cache, deliberately outside the cross-user public analysis namespace. */
export async function saveReviewContext(searchId: string, criteria: CardSearchRequest, review: ListingReview, photoEvidence?: ReviewPhotoEvidence): Promise<ListingReview> {
    return locked(key(searchId, review.listingId), async () => {
        const previous = await readReviewContext(searchId, review.listingId);
        // Recheck under the write lock in case an older deep read finishes
        // after the verification that rejected this same evidence.
        // The stronger AI's answer about a copy the full check could not grade is new evidence, from the same photos.
        // So is a delivered price for one that still waited for it.
        const answered = previous?.review.gradeOpen && (review.strongGrade || review.identityTriage === "rejected" || previous.review.awaitingDelivery && !review.awaitingDelivery);
        if (previous && !answered && repeatsWithheldReview(previous, criteria, review.sourceFingerprint ?? "", photoEvidence)) {
            // Report a transient offer failure for this request without erasing
            // the photographic rejection when the price later comes back down.
            return review.preflightExcluded ? review : previous.review;
        }
        const sameSource = previous && JSON.stringify(previous.criteria) === JSON.stringify(criteria) &&
            Boolean(previous.review.sourceFingerprint) && previous.review.sourceFingerprint === review.sourceFingerprint;
        // Even different bytes can be stale when the earlier request finishes
        // last. Reopening a verified rejection needs a later gallery check.
        if (sameSource && !answered && withheldFullReview(previous.review) &&
            !(Date.parse(review.checkedAt) > Date.parse(previous.review.checkedAt))) return previous.review;
        const previousPhotos = new Map(previous?.photoEvidence?.photos.map(photo => [normalizedPhoto(photo.url), photo.hash]));
        // A URL can serve replacement bytes. Never carry an old grade across an
        // observed change, or authorize a legacy grade without byte proof. A
        // download failure alone does not invalidate previously accepted views.
        const sameEvidence = sameSource && !review.preflightExcluded && !previous?.review.preflightExcluded && (!photoEvidence || Boolean(previous?.photoEvidence) &&
            photoEvidence.photos.every(photo => !previousPhotos.has(normalizedPhoto(photo.url)) || previousPhotos.get(normalizedPhoto(photo.url)) === photo.hash));
        if (sameEvidence && previous.review.conditionConcerns?.length && review.reviewStage === "identity") return previous.review;
        const incomingStronger = sameEvidence && review.identityStatus === "confirmed" &&
            identityEvidenceStrength(review.identityAnalysis) > identityEvidenceStrength(previous.review.identityAnalysis);
        // Reasoning effort never waives concrete contradictory photos. A known
        // conflicting unchanged copy is not eligible for a retry into a match.
        const correctsTriage = previous && review.identityAnalysis === "full-photo-assessment" && previous.review.reviewStage === "identity" &&
            previous.review.identityAnalysis !== "full-photo-assessment" && !previous.review.conditionConcerns?.length;
        if (incomingStronger && !correctsTriage && (previous.review.verdict === "conflicting-evidence" || previous.review.printingStatus === "conflicting" ||
            previous.review.conditionConcerns?.length)) return previous.review;
        // A slow identity task can finish after condition. If both establish the
        // same identity, advance its provenance without throwing away condition.
        if (incomingStronger && review.reviewStage === "identity" && previous.review.reviewStage === "condition" && previous.review.reviewStatus === "complete" &&
            identityFacts(previous.review) === identityFacts(review)) review = { ...previous.review, identityAnalysis: review.identityAnalysis };
        const strongerAlreadyConfirmed = sameEvidence && previous.review.identityStatus === "confirmed" &&
            identityEvidenceStrength(previous.review.identityAnalysis) > identityEvidenceStrength(review.identityAnalysis);
        // Condition can advance independently. When it agrees on every resolved
        // identity fact, retain the established stronger identity provenance;
        // never discard useful condition just because its identity cache missed.
        if (strongerAlreadyConfirmed && review.reviewStage === "condition" && review.identityStatus === "confirmed" &&
            review.reviewStatus === "complete" && review.verdict !== "conflicting-evidence" && review.printingStatus !== "conflicting" &&
            identityFacts(previous.review) === identityFacts(review)) review = { ...review, identityAnalysis: previous.review.identityAnalysis };
        // An ordinary later pass must not resurrect weaker uncertainty after
        // a supported full-gallery reasoning pass. Keep real new conflicts and
        // changed listing evidence material; never choose whichever says match.
        if (strongerAlreadyConfirmed && identityEvidenceStrength(review.identityAnalysis) < identityEvidenceStrength(previous.review.identityAnalysis)) return previous.review;
        // A stronger pass can start earlier but finish after a quick ordinary
        // request. Timestamp ordering alone must not choose weaker evidence.
        // An earlier request may invalidate a grade when it sees different
        // bytes. It cannot replace a newer, byte-backed grade with its own.
        const invalidatesChangedGallery = sameSource && photoEvidence && !sameEvidence &&
            (review.reviewStatus !== "complete" || review.reviewStage !== "condition" || !previous.photoEvidence?.photos.length);
        if (previous && !review.preflightExcluded && Date.parse(previous.review.checkedAt) > Date.parse(review.checkedAt) && !incomingStronger &&
            !invalidatesChangedGallery) return previous.review;
        // A later initial pass of unchanged evidence cannot erase the fuller
        // accepted analysis. A genuine conflict or changed copy still invalidates it.
        if (sameEvidence && !incomingStronger &&
            (previous.review.reviewStage === "condition" && review.reviewStage === "identity" || previous.review.mode === "deep" && review.mode !== "deep") &&
            previous.review.reviewStatus === "complete" &&
            review.verdict !== "conflicting-evidence" && review.printingStatus !== "conflicting") return previous.review;
        const retainedPhotos = sameEvidence ? previous?.photoEvidence?.photos ?? [] : [];
        const mergedPhotos = new Map([...retainedPhotos, ...(photoEvidence?.photos ?? [])].map(photo => [normalizedPhoto(photo.url), photo]));
        const acceptedPhotoEvidence: ReviewPhotoEvidence | undefined = mergedPhotos.size ? { version: 1, photos: [...mergedPhotos.values()] } : undefined;
        await writeRecentCache(key(searchId, review.listingId), { version: 1, searchId, criteria, review,
            ...(acceptedPhotoEvidence && { photoEvidence: acceptedPhotoEvidence }) });
        return review;
    });
}
export async function readReviewContext(searchId: string, listingId: string): Promise<ReviewContext | null> {
    const saved = await readRecentCache<ReviewContext & { version: number; searchId: string }>(key(searchId, listingId), 12);
    if (!saved) return null;
    if (saved.version !== 1 || saved.searchId !== searchId || saved.review?.listingId !== listingId || !saved.criteria ||
        !Array.isArray(saved.review.photos) || !Array.isArray(saved.review.observations) || saved.photoEvidence &&
        (saved.photoEvidence.version !== 1 || !Array.isArray(saved.photoEvidence.photos) || !saved.photoEvidence.photos.length ||
            saved.photoEvidence.photos.some(photo => typeof photo.url !== "string" || !/^[a-f0-9]{64}$/.test(photo.hash))))
        throw new StorageUnavailableError("Saved listing analysis is invalid. Its evidence was retained.", { scope: "listing" });
    return { criteria: saved.criteria, review: normalizeSavedCondition(saved.criteria, saved.review), ...(saved.photoEvidence && { photoEvidence: saved.photoEvidence }) };
}

/** What the photos show, worked out again from the AI's own answer. Copies checked before that answer was kept start from their saved
 * photo condition, without what our rules had added to its notes. A copy whose photos showed no condition stays that way. */
function photoCondition(review: ListingReview): ConditionAssessment {
    const saved = review.photoAssessment ?? review.conditionAssessment!;
    if (review.cautiousGrade) return saved;
    const read = review.conditionAssessment!.condition && review.readAssessment;
    const checked = validateConditionAssessment(read || { ...saved, summary: withoutListingNotes(saved.summary) || saved.summary }, review.photos.length, [], "search");
    const limited = read && review.strongGrade ? withWearLimits(checked) : checked;
    return agreeingNotes(read && review.cornersCropped ? withoutCorners(limited) : limited);
}

/** The condition this copy counts as today, from saved photo findings and the seller's current words, without buying a new reading. A copy left out
 * for its condition comes back when it now fits the search, and one that no longer fits is left out. */
export function normalizeSavedCondition(criteria: CardSearchRequest, review: ListingReview): ListingReview {
    const parsed = parseCardSearch(criteria);
    if (parsed.grader !== "raw" || !review.conditionAssessment) return review;
    const photos = photoCondition(review), held = withinSellerCeiling(photos, review.listingSnapshot?.title ?? "", knownBox([review.listingSnapshot?.condition], review.conditionAssessment.summary));
    const conditionAssessment = held === photos ? photos : agreeingNotes(held);
    const { photoAssessment: _, ...open } = anyCondition(review), known = Boolean(conditionAssessment.condition);
    const matches = matchesRawCondition(parsed.condition, conditionAssessment), outside = known && !matches && (open.eligibleForComparison || Boolean(review.awaitingDelivery) || (review.warnings ?? []).includes(CONDITION_OUTSIDE_SEARCH));
    return { ...open, conditionAssessment, eligibleForComparison: open.eligibleForComparison && known && matches, ...(conditionAssessment !== photos && { photoAssessment: photos }),
        ...(outside && { warnings: [...open.warnings ?? [], CONDITION_OUTSIDE_SEARCH], remainingQuestions: [...open.remainingQuestions ?? [], CONDITION_OUTSIDE_SEARCH] }) };
}
