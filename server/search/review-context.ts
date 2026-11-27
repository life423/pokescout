import { createHash } from "node:crypto";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { readCache, writeCache } from "../lib/cache.ts";
import { StorageUnavailableError } from "../storage/index.ts";
import { createKeyedLock } from "../lib/keyed-lock.ts";

export interface ReviewContext { criteria: CardSearchRequest; review: ListingReview }
const key = (searchId: string, listingId: string) => `private-listing-review:v1:${createHash("sha256").update(JSON.stringify([searchId, listingId])).digest("hex")}`;
const locked = createKeyedLock();
function identityFacts(review: ListingReview): string {
    return JSON.stringify({ fields: (review.resolvedIdentity ?? []).map(item => [item.field, item.value]).sort((a, b) => a[0]!.localeCompare(b[0]!)),
        release: review.printingAssessment?.release ?? null, edition: review.printingAssessment?.edition ?? null });
}
/** Owner-scoped cache, deliberately outside the cross-user public analysis namespace. */
export async function saveReviewContext(searchId: string, criteria: CardSearchRequest, review: ListingReview): Promise<ListingReview> {
    return locked(key(searchId, review.listingId), async () => {
        const previous = await readReviewContext(searchId, review.listingId);
        const sameEvidence = previous && JSON.stringify(previous.criteria) === JSON.stringify(criteria) &&
            Boolean(previous.review.sourceFingerprint) && previous.review.sourceFingerprint === review.sourceFingerprint;
        const incomingStronger = sameEvidence && review.identityAnalysis === "full-photo-reasoning" &&
            review.identityStatus === "confirmed" && previous.review.identityAnalysis !== "full-photo-reasoning";
        // Reasoning effort never waives concrete contradictory photos. A known
        // conflicting unchanged copy is not eligible for a retry into a match.
        if (incomingStronger && (previous.review.verdict === "conflicting-evidence" || previous.review.printingStatus === "conflicting" ||
            previous.review.conditionConcerns?.length)) return previous.review;
        // A slow identity task can finish after condition. If both establish the
        // same identity, advance its provenance without throwing away condition.
        if (incomingStronger && review.reviewStage === "identity" && previous.review.reviewStage === "condition" && previous.review.reviewStatus === "complete" &&
            identityFacts(previous.review) === identityFacts(review)) review = { ...previous.review, identityAnalysis: "full-photo-reasoning" };
        const strongerAlreadyConfirmed = sameEvidence && previous.review.identityAnalysis === "full-photo-reasoning" &&
            previous.review.identityStatus === "confirmed" && review.identityAnalysis !== "full-photo-reasoning";
        // Condition can advance independently. When it agrees on every resolved
        // identity fact, retain the established stronger identity provenance;
        // never discard useful condition just because its identity cache missed.
        if (strongerAlreadyConfirmed && review.reviewStage === "condition" && review.identityStatus === "confirmed" &&
            review.reviewStatus === "complete" && review.verdict !== "conflicting-evidence" && review.printingStatus !== "conflicting" &&
            identityFacts(previous.review) === identityFacts(review)) review = { ...review, identityAnalysis: "full-photo-reasoning" };
        // An ordinary later pass must not resurrect weaker uncertainty after
        // a supported full-gallery reasoning pass. Keep real new conflicts and
        // changed listing evidence material; never choose whichever says match.
        if (strongerAlreadyConfirmed && review.identityAnalysis !== "full-photo-reasoning" &&
            review.verdict !== "conflicting-evidence" && review.printingStatus !== "conflicting") return previous.review;
        // A stronger pass can start earlier but finish after a quick ordinary
        // request. Timestamp ordering alone must not choose weaker evidence.
        if (previous && Date.parse(previous.review.checkedAt) > Date.parse(review.checkedAt) && !incomingStronger) return previous.review;
        // A later initial pass of unchanged evidence cannot erase the fuller
        // accepted analysis. A genuine conflict or changed copy still invalidates it.
        if (previous && !incomingStronger && JSON.stringify(previous.criteria) === JSON.stringify(criteria) &&
            (previous.review.reviewStage === "condition" && review.reviewStage === "identity" || previous.review.mode === "deep" && review.mode === "initial") &&
            previous.review.sourceFingerprint === review.sourceFingerprint && previous.review.reviewStatus === "complete" &&
            review.verdict !== "conflicting-evidence" && review.printingStatus !== "conflicting") return previous.review;
        await writeCache(key(searchId, review.listingId), { version: 1, searchId, criteria, review });
        return review;
    });
}
export async function readReviewContext(searchId: string, listingId: string): Promise<ReviewContext | null> {
    const saved = await readCache<ReviewContext & { version: number; searchId: string }>(key(searchId, listingId), 12);
    if (!saved) return null;
    if (saved.version !== 1 || saved.searchId !== searchId || saved.review?.listingId !== listingId || !saved.criteria ||
        !Array.isArray(saved.review.photos) || !Array.isArray(saved.review.observations))
        throw new StorageUnavailableError("Saved listing analysis is invalid. Its evidence was retained.");
    return { criteria: saved.criteria, review: saved.review };
}
