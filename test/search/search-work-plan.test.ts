import assert from "node:assert/strict";
import test from "node:test";
import { createSearchWorkPlans } from "../../server/search/search-work-plan.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { StorageUnavailableError } from "../../server/storage/config.ts";
import { identityCandidateIds, SEARCH_POOL_SIZE } from "../../shared/search-candidates.ts";

const searchId = "22c5c8e0-2d2e-4804-b365-59892495a92b";
const id = (n: number) => `v1|${120000000000 + n}|0`;
const criteria = parseCardSearch({ name: "Shining Magikarp", condition: "any" });
const narrowed = parseCardSearch({ ...criteria, number: "66/64", set: "Neo Revelation", finish: "holo" });
const card = (n: number, feedback = 100) => ({ id: id(n), detailStatus: "refreshed", total: n + 1, image: "https://i.ebayimg.com/fixture.jpg",
    seller: { feedbackPercentage: feedback } });
function fixture() {
    const cache = new Map<string, any>(), reviews = new Map<string, any>(); let writes = 0, reviewReads = 0;
    const plans = createSearchWorkPlans({ read: async key => structuredClone(cache.get(key) ?? null),
        write: async (key, value) => { writes++; cache.set(key, structuredClone(value)); }, review: async (_search, listingId) => { reviewReads++; return reviews.get(listingId) ?? null; } });
    const result: any = { searchId, verified: [], candidates: Array.from({ length: SEARCH_POOL_SIZE }, (_, n) => card(n)), identityCandidateIds: Array.from({ length: SEARCH_POOL_SIZE }, (_, n) => id(n)) };
    const identity = (n: number) => reviews.set(id(n), { criteria, review: { listingId: id(n), identityStatus: "confirmed", resolvedCriteria: narrowed,
        resolvedIdentity: [], identifiedCard: { name: "Shining Magikarp", number: "66/64", set: "Neo Revelation", finishes: ["holo"] } } });
    return { plans, result, cache, reviews, identity, writes: () => writes, reviewReads: () => reviewReads };
}

test("discovery plan preserves relevance and admits missing summary photos or quotes for fresh preflight", () => {
    const rows: any[] = [card(0), card(1, 94.9), { ...card(2), seller: null }, { ...card(3), detailStatus: "summary" },
        { ...card(4), total: null }, { ...card(5), image: null }, card(6, 95)];
    assert.deepEqual(identityCandidateIds(rows, [id(6), id(1), id(2), id(0), id(3), id(4), id(5), id(0)], criteria), [id(6), id(2), id(0), id(3), id(4), id(5)]);
    assert.deepEqual(identityCandidateIds(rows, ["untrusted", id(4), id(5)], { ...criteria, minPrice: 200, maxPrice: 400 }), [id(4), id(5)],
        "Summary price and missing photos cannot veto fresh detail preflight; arbitrary IDs still cannot enter");
});

test("every eligible listing in the retrieved pool can reach identity beyond forty", () => {
    const rows = Array.from({ length: SEARCH_POOL_SIZE }, (_, n) => card(n));
    const ids = rows.map(row => row.id);
    assert.deepEqual(identityCandidateIds(rows as any, ids, criteria), ids);
    const unknown = { ...card(0), seller: { feedbackPercentage: null } };
    assert.deepEqual(identityCandidateIds([unknown] as any, [id(0)], criteria), [id(0)]);
    assert.equal(unknown.seller.feedbackPercentage, null, "Unknown feedback is never upgraded to the threshold");
});

test("known graded plans admit only server batches and remember the single listing change retry", async () => {
    const f = fixture();
    const graded = parseCardSearch({ ...narrowed, grader: "PSA", grade: "9" });
    await f.plans.save(f.result, graded);
    const manual = () => f.plans.admit({ searchId, listingId: id(0), criteria: graded, mode: "initial" });
    await assert.rejects(manual, /graded search/);
    await assert.rejects(f.plans.schedule(searchId, [id(601)], []));
    await f.plans.schedule(searchId, [id(0), id(1)], []);
    await assert.rejects(manual, /graded search/);
    await f.plans.schedule(searchId, [id(0)], [id(0)]);
    await assert.rejects(f.plans.schedule(searchId, [id(0)], [id(0)]));
    const plan = await f.plans.graded(searchId);
    assert.deepEqual(plan.identityAdmittedIds, [id(0), id(1)]);
    assert.deepEqual(plan.gradedRetryIds, [id(0)]);
});

test("a broad graded search is narrowed once to its photographed printing, then admits only server batches", async () => {
    const f = fixture();
    const broadGraded = parseCardSearch({ ...criteria, grader: "PSA", grade: "9" });
    const printing = parseCardSearch({ ...narrowed, grader: "PSA", grade: "9" });
    await f.plans.save(f.result, broadGraded);
    // Photo triage is still allowed before a printing is known.
    await f.plans.admit({ searchId, listingId: id(0), criteria: broadGraded, mode: "initial" });
    await assert.rejects(f.plans.graded(searchId), /no graded comparison/);
    await assert.rejects(f.plans.narrow(searchId, { ...printing, grade: "10" }), /differs/);
    await assert.rejects(f.plans.narrow(searchId, { ...printing, number: "" }), /no graded printing/);
    await f.plans.narrow(searchId, printing);
    await f.plans.narrow(searchId, printing);
    await assert.rejects(f.plans.narrow(searchId, { ...printing, set: "Base Set", number: "10/102" }), /another printing/);
    assert.deepEqual((await f.plans.graded(searchId)).gradedCriteria, printing);
    await assert.rejects(f.plans.admit({ searchId, listingId: id(1), criteria: printing, mode: "initial" }), /graded search/);
    await f.plans.schedule(searchId, [id(1)], []);
});

test("arbitrary IDs, missing search receipts and changed user filters never authorize review", async () => {
    const f = fixture(); await f.plans.save(f.result, criteria);
    await assert.rejects(f.plans.admit({ searchId, listingId: id(SEARCH_POOL_SIZE + 1), criteria }), /outside/);
    await assert.rejects(f.plans.admit({ searchId: "33c5c8e0-2d2e-4804-b365-59892495a92b", listingId: id(0), criteria }), /no longer/);
    await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria: { ...criteria, maxPrice: 500 } }), /differs/);
    assert.equal(f.writes(), 1);
});

test("all retrieved identities can receive screen and condition analysis without forty or twelve quotas", async () => {
    const f = fixture(); await f.plans.save(f.result, criteria);
    await Promise.all(Array.from({ length: 8 }, () => f.plans.admit({ searchId, listingId: id(0), criteria })));
    assert.equal(f.writes(), 2);
    for (let n = 0; n < SEARCH_POOL_SIZE; n++) {
        await f.plans.admit({ searchId, listingId: id(n), criteria }); f.identity(n);
    }
    assert.equal(f.reviewReads(), 0, "Original-criteria identity admission uses the authoritative saved search plan");
    await Promise.all(Array.from({ length: SEARCH_POOL_SIZE }, (_, n) => f.plans.admit({ searchId, listingId: id(n), criteria, mode: "screen" })));
    assert.equal(f.reviewReads(), SEARCH_POOL_SIZE, "Condition screening still verifies every saved identity");
    const writes = f.writes();
    await Promise.all(Array.from({ length: SEARCH_POOL_SIZE }, (_, n) => f.plans.admit({ searchId, listingId: id(n), criteria, mode: "deep" })));
    assert.equal(f.reviewReads(), SEARCH_POOL_SIZE * 2, "Full condition still verifies identity even after screening admission");
    await f.plans.save(f.result, criteria);
    assert.equal(f.writes(), writes, "retry or re-saving the search cannot reset admission");
});

test("the technical retrieval boundary rejects forged pools larger than three Browse pages", async () => {
    const f = fixture();
    f.result.candidates.push(card(SEARCH_POOL_SIZE));
    f.result.identityCandidateIds.push(id(SEARCH_POOL_SIZE));
    await assert.rejects(f.plans.save(f.result, criteria), StorageUnavailableError);
    assert.equal(f.writes(), 0);
});

test("condition requires saved identity and narrowing reuses the same listing allocation", async () => {
    const f = fixture(); await f.plans.save(f.result, criteria);
    await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria, mode: "deep" }), /Identify/);
    await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria, mode: "screen" }), /Identify/);
    await f.plans.admit({ searchId, listingId: id(0), criteria }); f.identity(0);
    const writes = f.writes();
    const reads = f.reviewReads();
    await f.plans.admit({ searchId, listingId: id(0), criteria: narrowed });
    assert.equal(f.writes(), writes);
    assert.equal(f.reviewReads(), reads + 1, "Narrowing must still consult saved photo identity");
    await f.plans.admit({ searchId, listingId: id(0), criteria: narrowed, mode: "deep" });
    await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria: { ...narrowed, set: "Celebrations" } }), /differs/);
    f.reviews.get(id(0)).review.identityStatus = "unresolved";
    await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria, mode: "screen" }), /Identify/);
    await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria, mode: "deep" }), /Identify/);
});

test("saved plausible triage advances to full assessment without pretending identity is confirmed", async () => {
    const f = fixture(); await f.plans.save(f.result, criteria);
    f.reviews.set(id(0), { criteria, review: { listingId: id(0), identityStatus: "unresolved", identityTriage: "plausible", verdict: "unclear" } });
    await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria, mode: "deep" }), /Identify/);
    await f.plans.admit({ searchId, listingId: id(0), criteria });
    await f.plans.admit({ searchId, listingId: id(0), criteria, mode: "screen" });
    const writes = f.writes();
    await f.plans.admit({ searchId, listingId: id(0), criteria, mode: "deep" });
    assert.equal(f.writes(), writes, "Screen/full retries reuse the existing listing allocation");
    assert.equal(f.reviews.get(id(0)).review.identityStatus, "unresolved");
    await f.plans.admit({ searchId, listingId: id(0), criteria: narrowed, mode: "deep" });
});

test("plausible catalog narrowing preserves private receipt identity and explicit user filters", async () => {
    const f = fixture(); await f.plans.save(f.result, criteria);
    await f.plans.admit({ searchId, listingId: id(0), criteria }); f.identity(0);
    const review = f.reviews.get(id(0)).review;
    review.identityStatus = "unresolved"; review.identityTriage = "plausible";
    await f.plans.admit({ searchId, listingId: id(0), criteria: narrowed, mode: "deep" });
    for (const change of [{ maxPrice: 500 }, { condition: "near-mint" }, { grader: "PSA", grade: "8" }, { name: "Magikarp" }])
        await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria: { ...narrowed, ...change }, mode: "deep" }), /differs/);
    review.identifiedCard.set = "Celebrations";
    await f.plans.admit({ searchId, listingId: id(0), criteria: narrowed, mode: "deep" });
    assert.equal(review.identifiedCard.set, "Celebrations", "Admission must not rewrite provisional evidence");
});

test("plausible and old confirmed receipts cannot waive explicit exclusions or newly found conflicts", async () => {
    for (const change of [{ preflightExcluded: true }, { identityTriage: "rejected" }, { identityStatus: "conflicting" },
        { verdict: "conflicting-evidence" }, { printingStatus: "conflicting" }, { conditionConcerns: [{ kind: "different-card" }] }]) {
        const f = fixture(); await f.plans.save(f.result, criteria);
        await f.plans.admit({ searchId, listingId: id(0), criteria }); f.identity(0);
        f.reviews.get(id(0)).review.identityTriage = "plausible";
        await f.plans.admit({ searchId, listingId: id(0), criteria, mode: "deep" });
        Object.assign(f.reviews.get(id(0)).review, change);
        const writes = f.writes();
        await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria, mode: "deep" }), /Identify/);
        await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria: narrowed, mode: "deep" }), /differs/);
        assert.equal(f.writes(), writes);
    }
});

test("corrupt, unavailable or cancelled work plans fail before another allocation", async () => {
    const f = fixture(); await f.plans.save(f.result, criteria);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria }, controller.signal), { name: "AbortError" });
    const key = [...f.cache.keys()][0]; f.cache.get(key).identityAdmittedIds = [id(SEARCH_POOL_SIZE + 1)];
    await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria }), StorageUnavailableError);
    const broken = createSearchWorkPlans({ read: async () => { throw new StorageUnavailableError(); }, write: async () => assert.fail(), review: async () => null });
    await assert.rejects(broken.admit({ searchId, listingId: id(0), criteria }), StorageUnavailableError);
});



test("incremental discovery appends candidates without resetting admitted work", async () => {
    const f = fixture();
    const first = { ...f.result, candidates: f.result.candidates.slice(0, 2), identityCandidateIds: [id(0), id(1)] };
    await f.plans.save(first, criteria, true);
    await f.plans.admit({ searchId, listingId: id(0), criteria });
    await f.plans.save(f.result, criteria, true);
    const saved = [...f.cache.values()][0];
    assert.deepEqual(saved.identityAdmittedIds, [id(0)]);
    assert.equal(saved.identityCandidateIds.length, SEARCH_POOL_SIZE);
    await assert.rejects(f.plans.save(first, criteria, true), /replaced/);
    await assert.rejects(f.plans.save({ ...f.result, identityCandidateIds: [...f.result.identityCandidateIds].reverse() }, criteria, true), /replaced/);
});
