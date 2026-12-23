import type { ListingReview } from "../../shared/listing-review.ts";

const hour = 3_600_000;
export const listingFreshness = 6 * hour;
export const listingCacheKeyPattern = /^(?:private-listing-review|private-search-work|ebay:item|browse-page|raw-search-summaries|listing-identity-receipt):/;
type ReviewCopy = { review?: ListingReview; firstCheckedAt?: string; knownEnd?: number };

// One end invalidates the whole duplicate payload, including nested price and
// ID arrays. A malformed supplied end cannot prove continued availability.
export function knownEnd(data: unknown): number {
    if (!data || typeof data !== "object") return Infinity;
    const row = data as Record<string, unknown>;
    if (row.availability === "UNAVAILABLE") return 0;
    let end = Infinity;
    for (const [field, value] of Object.entries(row)) {
        if (value == null) continue;
        if (field === "endTime" || field === "itemEndDate") {
            const at = typeof value === "string" ? Date.parse(value) : NaN;
            if (!Number.isFinite(at)) return 0;
            end = Math.min(end, at);
        } else if (typeof value === "object") end = Math.min(end, knownEnd(value));
    }
    return end;
}

// A review key is scoped to one search and one copy. Retries may update the
// proof of activity but cannot move the original cap or erase an earlier end.
export function retainReview(data: unknown, previous: unknown, now: number) {
    const saved = previous as ReviewCopy | null, next = data as ReviewCopy | null;
    if (!next?.review) return null;
    const firstCheckedAt = saved?.firstCheckedAt ?? saved?.review?.checkedAt ?? next.firstCheckedAt ?? next.review.checkedAt;
    const end = Math.min(saved?.knownEnd ?? Infinity, next.knownEnd ?? Infinity, knownEnd(saved), knownEnd(next));
    if (end <= now) return { firstCheckedAt, knownEnd: 0 };
    const copy = { ...next, firstCheckedAt, ...(Number.isFinite(end) && { knownEnd: end }) };
    return reviewExpired(copy, now) ? { firstCheckedAt, knownEnd: copy.knownEnd } : copy;
}

function reviewExpired(copy: ReviewCopy, now: number) {
    const review = copy.review, terms = review?.refreshedTerms, snapshot = review?.listingSnapshot;
    if (!review || terms?.availability !== "ACTIVE" ||
        snapshot && (snapshot.id !== review.listingId || snapshot.detailStatus === "unavailable")) return true;
    const first = Date.parse(copy.firstCheckedAt ?? review.checkedAt), checked = Date.parse(terms.checkedAt);
    return !(first <= now && checked <= now && now < Math.min(first + 24 * hour,
        checked + listingFreshness, copy.knownEnd ?? Infinity, knownEnd(copy)));
}

export function expiredListingCopy(key: string, data: unknown, savedAt: string, now: number) {
    if (!data || !listingCacheKeyPattern.test(key)) return false;
    if (key.startsWith("private-listing-review:")) return reviewExpired(data as ReviewCopy, now);
    const row = data as { retrievedAt?: string; firstCheckedAt?: string };
    const at = Date.parse(row.retrievedAt ?? row.firstCheckedAt ?? savedAt);
    return !(at <= now && now < at + listingFreshness && now < knownEnd(data));
}

// A terminal detail can arrive after separate inventory and review writes.
// Remember only process-local vetoes for the maximum reuse window. Never
// serialize an item index into analytics or request a recheck.
export function createEndGuard() {
    const ended = new Map<string, number>();
    let pruneAt = 0;
    function observe(key: string, data: unknown, now: number) {
        if (!key.startsWith("ebay:item:") && !key.startsWith("private-listing-review:")) return;
        const row = data as { id?: string; review?: ListingReview } | null;
        const id = row?.id ?? row?.review?.listingId;
        if (!id || knownEnd(data) > now) return;
        if (now >= pruneAt) {
            for (const [item, until] of ended) if (until <= now) ended.delete(item);
            pruneAt = now + hour;
        }
        if (!ended.has(id) || ended.get(id)! <= now) ended.set(id, now + listingFreshness);
    }
    function blocked(data: unknown, now: number): boolean {
        if (!ended.size || !data) return false;
        if (typeof data === "string") return (ended.get(data) ?? 0) > now;
        if (typeof data !== "object") return false;
        return Object.values(data).some(child => blocked(child, now));
    }
    return { observe, blocked };
}
export const activeEnds = createEndGuard();
