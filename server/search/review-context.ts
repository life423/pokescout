import { createHash } from "node:crypto";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { readCache, writeCache } from "../lib/cache.ts";
import { StorageUnavailableError } from "../storage/index.ts";
import { createKeyedLock } from "../lib/keyed-lock.ts";

export interface ReviewContext { criteria: CardSearchRequest; review: ListingReview }
const key = (searchId: string, listingId: string) => `private-listing-review:v1:${createHash("sha256").update(JSON.stringify([searchId, listingId])).digest("hex")}`;
const locked = createKeyedLock();
/** Owner-scoped cache, deliberately outside the cross-user public analysis namespace. */
export async function saveReviewContext(searchId: string, criteria: CardSearchRequest, review: ListingReview): Promise<ListingReview> {
    return locked(key(searchId, review.listingId), async () => {
        const previous = await readReviewContext(searchId, review.listingId);
        if (previous && Date.parse(previous.review.checkedAt) > Date.parse(review.checkedAt)) return previous.review;
        // A later initial pass of unchanged evidence cannot erase the fuller
        // accepted analysis. A genuine conflict or changed copy still invalidates it.
        if (previous && JSON.stringify(previous.criteria) === JSON.stringify(criteria) &&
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
