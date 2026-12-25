import { createHash } from "node:crypto";
import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import { SEARCH_POOL_SIZE } from "../../shared/search-candidates.ts";
import { usesGradedQueue } from "../../shared/graded-queue.ts";
import { readCache, writeCache } from "../lib/cache.ts";
import { createKeyedLock } from "../lib/keyed-lock.ts";
import { queuedWrites } from "../lib/queued-writes.ts";
import { StorageUnavailableError, storageBackend } from "../storage/config.ts";
import { parseCardSearch, searchByCardNumber, SearchInputError } from "./card-search.ts";
import { readReviewContext, reviewCriteriaCompatible } from "./review-context.ts";
import type { ReviewEntry } from "../../shared/search-pipeline.ts";
import { searchSummaryDetails } from "../ebay/listings.ts";
import { listingSourceFingerprint } from "./listing-source.ts";
import { UnresolvedPhotoCheck } from "../../shared/search-failure.ts";

interface SearchWorkPlan {
    version: 1;
    searchId: string;
    criteria: Required<CardSearchRequest>;
    identityCandidateIds: string[];
    identityAdmittedIds: string[];
    conditionAdmittedIds: string[];
    gradedRetryIds?: string[];
}
type Store = {
    read: (key: string) => Promise<SearchWorkPlan | null>;
    write: (key: string, value: SearchWorkPlan) => Promise<void>;
    review: typeof readReviewContext;
};
const validSearchId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const validListingId = (value: unknown): value is string => typeof value === "string" && /^v1\|\d{9,15}\|0$/.test(value);
const key = (searchId: string) => `private-search-work:v1:${createHash("sha256").update(searchId).digest("hex")}`;

/** The plan is read before every check of a search, and only the process running that search changes it, always by saving
 * it first. So file storage is read once, and then the plan as last saved is used. A database can have other writers. */
const PLANS_AT_HAND = 20, AT_HAND_MS = 3_600_000;
export function planAtHand(read: Store["read"], write: Store["write"], shared = () => storageBackend() !== "file", now = Date.now): Pick<Store, "read" | "write"> {
    const plans = new Map<string, { plan: SearchWorkPlan; until: number }>();
    // Callers get and give copies, so nothing they change later counts as saved.
    const keep = (key: string, plan: SearchWorkPlan) => {
        plans.delete(key); plans.set(key, { plan: structuredClone(plan), until: now() + AT_HAND_MS });
        if (plans.size > PLANS_AT_HAND) plans.delete(plans.keys().next().value!);
    };
    return {
        async read(key) {
            const known = shared() ? undefined : plans.get(key);
            if (known && now() < known.until) return structuredClone(known.plan);
            const plan = await read(key);
            if (plan) keep(key, plan);
            return plan;
        },
        async write(key, plan) {
            // After a failed save nobody knows what is stored, so the next read asks.
            plans.delete(key);
            await write(key, plan);
            keep(key, plan);
        },
    };
}

/** One durable allocation per listing/stage. Retrying accepted work reuses its allocation. */
export function createSearchWorkPlans(store: Store = {
    ...planAtHand(cacheKey => readCache<SearchWorkPlan>(cacheKey, 12), writeCache), review: readReviewContext,
}) {
    const locked = createKeyedLock();
    type Admission = { listingId: string; criteria: Required<CardSearchRequest>; signal?: AbortSignal;
        stage: "conditionAdmittedIds" | "identityAdmittedIds"; onlyUnstarted: boolean; failure?: { error: unknown } };
    const admissions = queuedWrites<Admission>(32);
    function checked(value: SearchWorkPlan | null, searchId: string): SearchWorkPlan {
        if (!value) throw new SearchInputError("This search is no longer available. Start a new search before reviewing listings.");
        const idsValid = (ids: unknown, max: number): ids is string[] => Array.isArray(ids) && ids.length <= max && ids.every(validListingId) && new Set(ids).size === ids.length;
        if (value.version !== 1 || value.searchId !== searchId || !value.criteria ||
            !idsValid(value.identityCandidateIds, SEARCH_POOL_SIZE) || !idsValid(value.identityAdmittedIds, SEARCH_POOL_SIZE) ||
            !idsValid(value.conditionAdmittedIds, SEARCH_POOL_SIZE) ||
            value.identityAdmittedIds.some(id => !value.identityCandidateIds.includes(id)) ||
            value.conditionAdmittedIds.some(id => !value.identityAdmittedIds.includes(id)))
            throw new StorageUnavailableError("The saved search work plan is invalid. No additional AI work was authorized.");
        return value;
    }
    async function save(result: CardSearchResponse, criteria: CardSearchRequest, append = false) {
        if (!validSearchId(result.searchId)) throw new SearchInputError("The search did not return a valid work plan.");
        const ids = result.identityCandidateIds ?? [];
        const listingIds = new Set([...result.verified, ...result.candidates].map(listing => listing.id));
        const plan: SearchWorkPlan = { version: 1, searchId: result.searchId, criteria: parseCardSearch(criteria),
            identityCandidateIds: ids, identityAdmittedIds: [], conditionAdmittedIds: [] };
        checked(plan, result.searchId);
        if (ids.some(id => !listingIds.has(id))) throw new SearchInputError("The search work plan contains an unavailable listing.");
        admissions.seal(key(result.searchId));
        await locked(key(result.searchId), async () => {
            const previous = await store.read(key(result.searchId));
            if (previous) {
                checked(previous, result.searchId);
                if (JSON.stringify(previous.criteria) !== JSON.stringify(plan.criteria) || (append ? previous.identityCandidateIds.some((id, index) => ids[index] !== id) : JSON.stringify(previous.identityCandidateIds) !== JSON.stringify(ids)))
                    throw new SearchInputError("A saved search cannot be replaced with different listing work.");
                if (append && ids.length > previous.identityCandidateIds.length) await store.write(key(result.searchId), { ...previous, identityCandidateIds: ids });
                return;
            }
            await store.write(key(result.searchId), plan);
        });
    }
    async function admit(input: unknown, signal?: AbortSignal, onlyUnstarted = false) {
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new SearchInputError("Choose a listing from the current search.");
        const body = input as Record<string, unknown>;
        if (!validSearchId(body.searchId) || !validListingId(body.listingId) || body.mode !== undefined && !["initial", "deep"].includes(String(body.mode)))
            throw new SearchInputError("Choose a listing from the current search.");
        const searchId = body.searchId, listingId = body.listingId, criteria = parseCardSearch(body.criteria);
        const stage = body.mode === "deep" ? "conditionAdmittedIds" : "identityAdmittedIds";
        const item: Admission = { listingId, criteria, stage, signal, onlyUnstarted };
        signal?.throwIfAborted();
        const target = key(searchId);
        await admissions.enqueue(target, item, take => locked(target, async () => {
            const plan = checked(await store.read(target), searchId);
            const batch = take();
            // Validate both stages against the same committed snapshot. A deep
            // request cannot use an identity first admitted in this batch.
            await Promise.all(batch.map(row => validate(plan, row).catch(error => { row.failure = { error }; })));
            const admitted = {
                identityAdmittedIds: new Set(plan.identityAdmittedIds),
                conditionAdmittedIds: new Set(plan.conditionAdmittedIds),
            };
            for (const row of batch) {
                if (row.signal?.aborted) row.failure = { error: row.signal.reason };
                if (!row.failure && row.onlyUnstarted && admitted[row.stage].has(row.listingId))
                    row.failure = { error: new UnresolvedPhotoCheck(row.stage === "conditionAdmittedIds" ? "deep" : "initial") };
                if (!row.failure) admitted[row.stage].add(row.listingId);
            }
            if (admitted.identityAdmittedIds.size !== plan.identityAdmittedIds.length ||
                admitted.conditionAdmittedIds.size !== plan.conditionAdmittedIds.length) {
                await store.write(target, { ...plan, identityAdmittedIds: [...admitted.identityAdmittedIds],
                    conditionAdmittedIds: [...admitted.conditionAdmittedIds] });
            }
        }));
        if (item.failure) throw item.failure.error;
        signal?.throwIfAborted();
    }
    async function validate(plan: SearchWorkPlan, { listingId, criteria, stage, signal }: Admission) {
        signal?.throwIfAborted();
        if (!plan.identityCandidateIds.includes(listingId)) throw new SearchInputError("This listing is outside the search's automatic analysis plan.");
        if (usesGradedQueue(plan.criteria))
            throw new SearchInputError("Continue the graded search to check labels in price order.");
        const originalCriteria = JSON.stringify(criteria) === JSON.stringify(plan.criteria);
        // The original identity request is authorized by the saved search
        // plan. A review is needed only to narrow that target or advance
        // to condition; avoid a redundant serialized SQL read otherwise.
        const saved = !originalCriteria || stage === "conditionAdmittedIds" ? await store.review(plan.searchId, listingId) : null;
        if (!originalCriteria && (!saved || !reviewCriteriaCompatible(plan.criteria, criteria, saved.review, stage === "conditionAdmittedIds")))
            throw new SearchInputError("The selected card differs from this search. Start a new search for changed filters.");
        const review = saved?.review;
        const mayAssess = review && !review.preflightExcluded && review.identityTriage !== "rejected" &&
            review.identityStatus !== "conflicting" && review.verdict !== "conflicting-evidence" && review.printingStatus !== "conflicting" &&
            !review.conditionConcerns?.length && (review.identityStatus === "confirmed" || review.identityTriage === "plausible");
        if (stage === "conditionAdmittedIds" && (!plan.identityAdmittedIds.includes(listingId) || !mayAssess))
            throw new SearchInputError("Identify this card before assessing its condition.");
    }
    // Only the server's price planner can reserve a batch. Record its IDs once,
    // even if the request is interrupted while the public evidence is saving.
    async function graded(searchId: string) {
        if (!validSearchId(searchId)) throw new SearchInputError("Choose a current graded search.");
        const plan = checked(await store.read(key(searchId)), searchId);
        if (!usesGradedQueue(plan.criteria) || plan.gradedRetryIds?.some(id => !plan.identityAdmittedIds.includes(id)))
            throw new SearchInputError("This search has no graded comparison.");
        return plan;
    }
    async function schedule(searchId: string, ids: string[], changed: string[]) {
        admissions.seal(key(searchId));
        await locked(key(searchId), async () => {
            const plan = await graded(searchId);
            if (!ids.length || ids.length > 4 || ids.some(id => !plan.identityCandidateIds.includes(id)) ||
                changed.some(id => !ids.includes(id) || !plan.identityAdmittedIds.includes(id) || plan.gradedRetryIds?.includes(id)))
                throw new SearchInputError("This batch is outside the graded search plan.");
            const admitted = [...new Set([...plan.identityAdmittedIds, ...ids])];
            if (admitted.length !== plan.identityAdmittedIds.length || changed.length)
                await store.write(key(searchId), { ...plan, identityAdmittedIds: admitted, gradedRetryIds: [...(plan.gradedRetryIds ?? []), ...changed] });
        });
    }
    async function lookup(searchId: string) {
        if (!validSearchId(searchId)) throw new SearchInputError("Choose a current search.");
        return checked(await store.read(key(searchId)), searchId);
    }
    return { save, admit, graded, schedule, lookup };
}

const plans = createSearchWorkPlans();
export const saveSearchWorkPlan = plans.save;
export const admitSearchReview = plans.admit;
export const scheduleGradedBatch = plans.schedule;

// Keep the immutable Browse snapshot separate from the small admission log.
// The browser submits only a search ID, never prices, filters or candidate IDs.
export async function saveSearchInventory(result: CardSearchResponse) {
    await writeCache(key(result.searchId) + ":inventory", result);
}
/** A raw continuation reloads only the inventory admitted by its saved plan. */
export async function loadSearchInventory(searchId: string, activeCriteria?: CardSearchRequest) {
    const plan = await plans.lookup(searchId);
    if (usesGradedQueue(plan.criteria)) return loadGradedInventory(searchId);
    const data = await readCache<CardSearchResponse>(key(searchId) + ":inventory", 12);
    if (!data || data.searchId !== searchId || !Array.isArray(data.candidates) || !Array.isArray(data.verified) ||
        !Array.isArray(data.identityCandidateIds) || data.identityCandidateIds.some((id, index) => id !== plan.identityCandidateIds[index]))
        throw new SearchInputError("These listings have expired. Run the search again.");
    // A deployment can land between appending a Browse page to the plan and
    // committing its inventory. Only the fully saved prefix was published to workers.
    if (data.identityCandidateIds.length < plan.identityCandidateIds.length) {
        const published = new Set(data.identityCandidateIds);
        if (plan.identityAdmittedIds.some(id => !published.has(id)))
            throw new SearchInputError("The listing inventory for a started photo check is missing.");
        data.partialReason ??= "stream-ended-early";
    }
    const criteria = activeCriteria ? parseCardSearch(activeCriteria) : plan.criteria;
    return { data, criteria, seed: await restoreRawReviews({ ...plan, criteria }, data) };
}

/** A durable admission is the dispatch boundary. A missing or stale receipt
 * quarantines that copy, even if the provider never actually billed it. */
export async function restoreRawReviews(plan: SearchWorkPlan, data: CardSearchResponse,
    read: typeof readReviewContext = readReviewContext, summary: typeof searchSummaryDetails = searchSummaryDetails): Promise<Record<string, ReviewEntry>> {
    const listings = new Map([...data.verified, ...data.candidates].map(row => [row.id, row]));
    const seed: Record<string, ReviewEntry> = {};
    const conditions = new Set(plan.conditionAdmittedIds);
    async function restore(id: string): Promise<ReviewEntry> {
        const unresolvedStage = conditions.has(id) ? "deep" : "initial";
        const listing = listings.get(id);
        const saved = await read(plan.searchId, id).catch(error => {
            if (error instanceof SearchInputError || error instanceof StorageUnavailableError && error.scope === "listing") return null;
            throw error;
        });
        if (!listing || !saved || saved.review.listingId !== id || saved.review.analysisOutcome !== "assessed") return { unresolvedStage };
        try {
            if (JSON.stringify(parseCardSearch(saved.criteria)) !== JSON.stringify(plan.criteria)) return { unresolvedStage };
        } catch (error) {
            if (error instanceof SearchInputError) return { unresolvedStage };
            throw error;
        }
        const held = !listing.sourceFingerprint ? await summary(id) : null;
        const fingerprint = listing.sourceFingerprint ?? (held ? listingSourceFingerprint(held) : undefined);
        const review = saved.review;
        if (!fingerprint || review.sourceFingerprint !== fingerprint) return { unresolvedStage };
        if (conditions.has(id) && !(review.mode === "deep" && review.identityAnalysis === "full-photo-assessment" &&
            (review.reviewStatus === "complete" && review.reviewStage !== "identity" ||
                review.reviewStatus === "insufficient-evidence" && review.reviewStage === "condition")))
            return { ...(review.mode === "initial" || review.reviewStage === "identity" ? { result: review } : {}), unresolvedStage };
        // A completed reading can also establish a conflict or insufficient evidence.
        return { result: review };
    }
    for (let start = 0; start < plan.identityAdmittedIds.length; start += 12) {
        const ids = plan.identityAdmittedIds.slice(start, start + 12);
        const entries = await Promise.all(ids.map(restore));
        ids.forEach((id, i) => { seed[id] = entries[i]!; });
    }
    return seed;
}
export async function loadGradedInventory(searchId: string) {
    const plan = await plans.graded(searchId);
    const data = await readCache<CardSearchResponse>(key(searchId) + ":inventory", 12);
    const fallbackKey = key(searchId) + ":number-fallback";
    let rows = await readCache<SearchListing[]>(fallbackKey, 12);
    const permitted = [...(data?.identityCandidateIds ?? []), ...(rows ?? []).map(row => row.id)];
    if (!data || data.searchId !== searchId || !Array.isArray(data.candidates) || !Array.isArray(data.verified) ||
        !(JSON.stringify(data.identityCandidateIds) === JSON.stringify(plan.identityCandidateIds) || JSON.stringify(permitted) === JSON.stringify(plan.identityCandidateIds)))
        throw new SearchInputError("These listings have expired. Run the search again.");
    const inventory = data;
    const defaultIds = inventory.identityCandidateIds ?? [];
    async function fallback(signal: AbortSignal) {
        if (!rows) {
            rows = await searchByCardNumber(plan.criteria, inventory, signal);
            await writeCache(fallbackKey, rows);
        }
        await plans.save({ ...inventory, candidates: [...inventory.candidates, ...rows],
            identityCandidateIds: [...defaultIds, ...rows.map(row => row.id)] }, plan.criteria, true);
        return rows;
    }
    return { data, fallback, criteria: plan.criteria, admitted: plan.identityAdmittedIds, retried: plan.gradedRetryIds ?? [] };
}
