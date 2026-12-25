import assert from "node:assert/strict";
import test from "node:test";
import { createSearchWorkPlans, planAtHand } from "../../server/search/search-work-plan.ts";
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
    const cache = new Map<string, any>(), reviews = new Map<string, any>(); let writes = 0;
    const plans = createSearchWorkPlans({ read: async key => structuredClone(cache.get(key) ?? null),
        write: async (key, value) => { writes++; cache.set(key, structuredClone(value)); }, review: async (_search, listingId) => { return reviews.get(listingId) ?? null; } });
    const result: any = { searchId, verified: [], candidates: Array.from({ length: SEARCH_POOL_SIZE }, (_, n) => card(n)), identityCandidateIds: Array.from({ length: SEARCH_POOL_SIZE }, (_, n) => id(n)) };
    const identity = (n: number) => reviews.set(id(n), { criteria, review: { listingId: id(n), identityStatus: "confirmed", resolvedCriteria: narrowed,
        resolvedIdentity: [], identifiedCard: { name: "Shining Magikarp", number: "66/64", set: "Neo Revelation", finishes: ["holo"] } } });
    return { plans, result, cache, reviews, identity, writes: () => writes };
}

test("a plan is read from file storage once, and only what was saved counts", async () => {
    let stored: any = { searchId, identityAdmittedIds: [] }, reads = 0, failing = false, shared = false, at = 0;
    const plan = planAtHand(async () => { reads++; return structuredClone(stored); },
        async (_key, value) => { if (failing) throw new Error("disk full"); stored = structuredClone(value); }, () => shared, () => at);
    const first = (await plan.read("a"))!;
    first.identityAdmittedIds.push(id(9));
    assert.deepEqual((await plan.read("a"))!.identityAdmittedIds, [], "a caller's own change is not a saved one");
    await plan.write("a", { ...first, identityAdmittedIds: [id(1)] });
    assert.deepEqual((await plan.read("a"))!.identityAdmittedIds, [id(1)]);
    assert.equal(reads, 1);
    failing = true;
    await assert.rejects(plan.write("a", { ...first, identityAdmittedIds: [id(1), id(2)] }), /disk full/);
    assert.deepEqual((await plan.read("a"))!.identityAdmittedIds, [id(1)], "a failed save is never treated as saved");
    assert.equal(reads, 2);
    at = 3_600_000;
    await plan.read("a");
    assert.equal(reads, 3);
    shared = true;
    await plan.read("a"); await plan.read("a");
    assert.equal(reads, 5, "a database can have other writers");
});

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
    await assert.rejects(f.plans.schedule(searchId, [id(SEARCH_POOL_SIZE + 1)], []));
    await f.plans.schedule(searchId, [id(0), id(1)], []);
    await assert.rejects(manual, /graded search/);
    await f.plans.schedule(searchId, [id(0)], [id(0)]);
    await assert.rejects(f.plans.schedule(searchId, [id(0)], [id(0)]));
    const plan = await f.plans.graded(searchId);
    assert.deepEqual(plan.criteria, graded);
    assert.deepEqual(plan.identityAdmittedIds, [id(0), id(1)]);
    assert.deepEqual(plan.gradedRetryIds, [id(0)]);
});

test("arbitrary IDs, missing search receipts and changed user filters never authorize review", async () => {
    const f = fixture(); await f.plans.save(f.result, criteria);
    await assert.rejects(f.plans.admit({ searchId, listingId: id(SEARCH_POOL_SIZE + 1), criteria }), /outside/);
    await assert.rejects(f.plans.admit({ searchId: "33c5c8e0-2d2e-4804-b365-59892495a92b", listingId: id(0), criteria }), /no longer/);
    await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria: { ...criteria, maxPrice: 500 } }), /differs/);
    assert.equal(f.writes(), 1);
});

test("two recovered workers cannot reserve the same unstarted stage", async () => {
    const f = fixture(); await f.plans.save(f.result, criteria);
    const request = { searchId, listingId: id(0), criteria };
    for (const mode of ["initial", "deep"]) {
        const claim = () => f.plans.admit({ ...request, mode }, undefined, true);
        const outcomes = await Promise.allSettled([claim(), claim()]);
        assert.equal(outcomes.filter(row => row.status === "fulfilled").length, 1);
        const duplicate = outcomes.find(row => row.status === "rejected");
        assert.equal(duplicate?.reason.stage, mode);
        await assert.rejects(claim(), /already started/);
        f.identity(0);
    }
});

test("a full worker wave commits together without admitting cancelled, unlisted or changed requests", async () => {
    const f = fixture(); await f.plans.save(f.result, criteria);
    const ids = Array.from({ length: 22 }, (_, n) => id(n));
    const wave = ids.map(listingId => f.plans.admit({ searchId, listingId, criteria }));
    const abort = new AbortController();
    const failures = [
        assert.rejects(f.plans.admit({ searchId, listingId: id(25), criteria }, abort.signal), { name: "AbortError" }),
        assert.rejects(f.plans.admit({ searchId, listingId: id(6000), criteria }), /outside/),
        assert.rejects(f.plans.admit({ searchId, listingId: id(27), criteria: narrowed }), /differs/),
    ];
    abort.abort();
    await Promise.all([...wave, ...failures]);
    assert.deepEqual((await f.plans.lookup(searchId)).identityAdmittedIds, ids);
    assert.equal(f.writes(), 2, "the initial plan plus one durable allocation for the wave");
});

test("interleaved reviews share one plan commit and deep checks still require prior identity admission", async () => {
    const f = fixture(); await f.plans.save(f.result, criteria);
    const admit = (n: number, mode: "initial" | "deep") => f.plans.admit({ searchId, listingId: id(n), criteria, mode });
    await Promise.all([admit(1, "initial"), admit(2, "initial")]);
    f.identity(1);
    f.identity(4); // a stale receipt alone is insufficient, even alongside a new identity request
    const before = f.writes();
    await Promise.all([
        admit(3, "initial"), admit(1, "deep"), admit(4, "initial"),
        assert.rejects(admit(4, "deep"), /Identify/), assert.rejects(admit(2, "deep"), /Identify/),
    ]);
    const persisted = await f.plans.lookup(searchId);
    assert.deepEqual(persisted.identityAdmittedIds, [id(1), id(2), id(3), id(4)]);
    assert.deepEqual(persisted.conditionAdmittedIds, [id(1)]);
    assert.equal(f.writes() - before, 1);
});

test("a failed batch authorizes no worker and the next admission rereads durable state", async () => {
    const f = fixture(); await f.plans.save(f.result, criteria);
    let offline = true;
    const plans = createSearchWorkPlans({
        read: async key => structuredClone(f.cache.get(key)),
        write: async (key, plan) => {
            if (offline) throw new StorageUnavailableError("Offline");
            f.cache.set(key, structuredClone(plan));
        }, review: async () => null,
    });
    const admit = (n: number) => plans.admit({ searchId, listingId: id(n), criteria });
    await Promise.all([0, 1, 2].map(n => assert.rejects(admit(n), StorageUnavailableError)));
    offline = false;
    await admit(1);
    assert.deepEqual((await plans.lookup(searchId)).identityAdmittedIds, [id(1)]);
});

test("all retrieved identities can receive screen and condition analysis without forty or twelve quotas", async () => {
    const f = fixture(); await f.plans.save(f.result, criteria);
    await Promise.all(Array.from({ length: 8 }, () => f.plans.admit({ searchId, listingId: id(0), criteria })));
    assert.deepEqual((await f.plans.lookup(searchId)).identityAdmittedIds, [id(0)]);
    for (let n = 0; n < SEARCH_POOL_SIZE; n++) {
        await f.plans.admit({ searchId, listingId: id(n), criteria }); f.identity(n);
    }
    const ids = Array.from({ length: SEARCH_POOL_SIZE }, (_, n) => id(n));
    assert.deepEqual((await f.plans.lookup(searchId)).identityAdmittedIds, ids);
    await Promise.all(ids.map(listingId => f.plans.admit({ searchId, listingId, criteria, mode: "deep" })));
    const admitted = await f.plans.lookup(searchId);
    assert.deepEqual([...admitted.conditionAdmittedIds].sort(), [...ids].sort());
    // Recheck both ends and the old cutoffs. Lost identity must stop even an admitted retry.
    for (const n of [0, 12, 40, SEARCH_POOL_SIZE - 1]) {
        const retry = () => f.plans.admit({ searchId, listingId: id(n), criteria, mode: "deep" });
        f.reviews.delete(id(n));
        await assert.rejects(retry, /Identify/);
        f.identity(n);
        await retry();
    }
    await f.plans.save(f.result, criteria);
    assert.deepEqual(await f.plans.lookup(searchId), admitted);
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
    await f.plans.admit({ searchId, listingId: id(0), criteria }); f.identity(0);
    const original = await f.plans.lookup(searchId);
    f.reviews.delete(id(0));
    await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria: narrowed }), /differs/);
    f.identity(0);
    await f.plans.admit({ searchId, listingId: id(0), criteria: narrowed });
    assert.deepEqual(await f.plans.lookup(searchId), original);
    await f.plans.admit({ searchId, listingId: id(0), criteria: narrowed, mode: "deep" });
    await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria: { ...narrowed, set: "Celebrations" } }), /differs/);
    f.reviews.get(id(0)).review.identityStatus = "unresolved";
    await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria, mode: "deep" }), /Identify/);
});

test("saved plausible triage advances to full assessment without pretending identity is confirmed", async () => {
    const f = fixture(); await f.plans.save(f.result, criteria);
    f.reviews.set(id(0), { criteria, review: { listingId: id(0), identityStatus: "unresolved", identityTriage: "plausible", verdict: "unclear" } });
    await assert.rejects(f.plans.admit({ searchId, listingId: id(0), criteria, mode: "deep" }), /Identify/);
    await f.plans.admit({ searchId, listingId: id(0), criteria });
    await f.plans.admit({ searchId, listingId: id(0), criteria, mode: "deep" });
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
