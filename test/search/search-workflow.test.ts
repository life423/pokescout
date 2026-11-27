import assert from "node:assert/strict";
import test from "node:test";
import { AUTO_REVIEW_LIMIT, autoReviewListings, rankOffers, reviewCandidates, selectedReference } from "../../client/src/search-workflow.ts";
import type { CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { SearchPlan } from "../../shared/search-plan.ts";
const row = (n: number): SearchListing => ({ id: String(n), title: "Mewtwo", url: "https://www.ebay.com/itm/123456789012", image: "https://i.ebayimg.com/test.jpg",
    price: n, shipping: 0, total: n, condition: "NM", seller: null, checkedAt: "2026-11-27T19:00:00Z", match: "candidate", reasons: [] });
const result = (rows = [row(1), row(2)]): CardSearchResponse => ({ searchId: "fixture", query: "Mewtwo", checkedAt: "2026-11-27T19:00:00Z", shippingDestination: "76133", totalFound: rows.length,
    searched: rows.length, detailChecks: rows.length, excluded: 0, verified: [], candidates: rows, best: null, notice: "Fixture" });
const review = (id: string, total: number | null = 10): ListingReview => ({ listingId: id, checkedAt: "2026-11-27T19:00:00Z", verdict: "likely-match", summary: "Fixture", observations: [], photos: [], warnings: [], limitations: "Fixture",
    eligibleForComparison: true, refreshedTerms: { price: total, shipping: total === null ? null : 0, total, shippingDestination: "76133", checkedAt: "2026-11-27T19:00:00Z", availability: "ACTIVE" } });

const referencePlan: SearchPlan = { input: "Mewtwo 10/102 Base Set", criteria: { name: "Mewtwo", number: "10/102", set: "Base Set" },
    year: null, source: "local", requiresReview: false, catalogStatus: "matched", notes: [], choices: [{ catalogId: "pkmnprices-123", name: "Mewtwo",
        number: "10/102", set: "Base Set", year: null, finishes: ["holo"], provider: "PKMNPrices", image: "https://images.pkmnprices.com/cards/123.jpg", sourceUrl: "https://api.pkmnprices.com/v1/cards/123" }] };
const referenceFields = { name: "Mewtwo", number: "10/102", set: "Base Set" };

test("selected reference follows the resolved identity and tolerates display-only casing and whitespace", () => {
    const selected = selectedReference(referencePlan, "pkmnprices-123", { name: "  mewtwo ", number: "10/102", set: " BASE   SET " });
    assert.equal(selected, referencePlan.choices[0]);
    assert.equal(selected?.year, null, "Unknown catalog release years must stay unknown.");
});

test("editing any identifying field removes the old reference artwork", () => {
    for (const edited of [{ name: "Charizard" }, { number: "4/102" }, { set: "Base Set 2" }, { number: "" }]) {
        assert.equal(selectedReference(referencePlan, "pkmnprices-123", { ...referenceFields, ...edited }), null);
    }
});

test("reference artwork requires a current plan and a selected catalog entry", () => {
    assert.equal(selectedReference(null, "pkmnprices-123", referenceFields), null);
    assert.equal(selectedReference(referencePlan, null, referenceFields), null);
    assert.equal(selectedReference(referencePlan, "missing-entry", referenceFields), null);
    assert.equal(selectedReference({ ...referencePlan, choices: [] }, "pkmnprices-123", referenceFields), null);
});

test("automatic queue includes the refreshed eligible pool beyond four and skips stale/seller blockers", () => {
    const rows = [8, 3, 4, 6, 2, 1, 5].map(row);
    rows[5]!.reasons = ["This special printing needs a separate comparison."];
    rows[4]!.reasons = ["Listing details have not been refreshed."];
    assert.deepEqual(reviewCandidates(result(rows)).map(item => item.id), ["3", "4", "5", "6", "8"]);
    assert.equal(AUTO_REVIEW_LIMIT, 20);
    const oversized = Array.from({ length: 25 }, (_, n) => row(25 - n));
    assert.deepEqual(reviewCandidates(result(oversized)).map(item => item.total), Array.from({ length: 20 }, (_, n) => n + 1));
});

test("Any condition automatically reviews damage cautions but retains other queue blockers", () => {
    const damage = "The seller discloses damage; inspect the condition notes and photos.";
    const rows = [row(1), row(2), row(3)];
    rows[0]!.reasons = [damage];
    rows[1]!.reasons = [damage, "This special printing needs a separate comparison."];
    assert.deepEqual(reviewCandidates(result(rows), { grader: "raw", condition: "any" }).map(item => item.id), ["1", "3"]);
    for (const condition of ["near-mint", "lightly-played"])
        assert.deepEqual(reviewCandidates(result(rows), { grader: "raw", condition }).map(item => item.id), ["3"]);
    assert.deepEqual(reviewCandidates(result(rows), { grader: "PSA", condition: "any" }).map(item => item.id), ["3"]);
});

test("automatic review cancellation prevents the next paid dispatch", async () => {
    const controller = new AbortController(); let calls = 0, results = 0;
    await assert.rejects(autoReviewListings([row(1), row(2)], async item => { calls++; controller.abort(); return review(item.id); },
        () => { results++; }, () => {}, controller.signal), { name: "AbortError" });
    assert.equal(calls, 1); assert.equal(results, 0);
});

test("automatic review stops on first failure while retaining earlier completed evidence", async () => {
    const found: string[] = []; let calls = 0;
    await assert.rejects(autoReviewListings([row(1), row(2), row(3)], async item => { calls++; if (calls === 2) throw new Error("budget stopped"); return review(item.id); },
        item => found.push(item.id), () => {}, new AbortController().signal), /budget stopped/);
    assert.equal(calls, 2); assert.deepEqual(found, ["1"]);
});

test("adaptive review can find a winner after four unclear or conflicting listings", async () => {
    const rows = Array.from({ length: 8 }, (_, n) => row(n + 1));
    const started: string[] = [], completed: string[] = [];
    const count = await autoReviewListings(rows, async item => Number(item.id) < 5
        ? { ...review(item.id, Number(item.id)), eligibleForComparison: false, verdict: Number(item.id) % 2 ? "unclear" : "conflicting-evidence" }
        : review(item.id, 5), item => completed.push(item.id), item => started.push(item.id), new AbortController().signal, result(rows));
    assert.equal(count, 5);
    assert.deepEqual(started, ["1", "2", "3", "4", "5"]);
    assert.deepEqual(completed, started);
});

test("adaptive review stays within the refreshed twenty-listing ceiling when none qualifies", async () => {
    const rows = Array.from({ length: 25 }, (_, n) => row(n + 1)); let calls = 0;
    const count = await autoReviewListings(rows, async item => {
        calls++; return { ...review(item.id, Number(item.id)), eligibleForComparison: false, verdict: "unclear" };
    }, () => {}, () => {}, new AbortController().signal, result(rows));
    assert.equal(count, 20); assert.equal(calls, 20);
});

test("adaptive review follows refreshed price increases and checks quoted ties before stopping", async () => {
    const rows = [row(8), row(2), row(1), row(4), row(3)];
    const calls: string[] = [];
    const count = await autoReviewListings(rows, async item => {
        calls.push(item.id);
        return review(item.id, item.id === "1" ? 10 : item.id === "2" ? 4 : item.id === "3" ? 5 : 4);
    }, () => {}, () => {}, new AbortController().signal, result(rows));
    assert.equal(count, 4);
    assert.deepEqual(calls, ["1", "2", "3", "4"]);
});

test("unusable refreshed terms never establish an adaptive stopping price", async () => {
    const invalid: Array<(reading: ListingReview) => ListingReview> = [
        value => ({ ...value, refreshedTerms: { ...value.refreshedTerms!, shippingDestination: "90210" } }),
        value => ({ ...value, refreshedTerms: { ...value.refreshedTerms!, total: null, shipping: null } }),
        value => ({ ...value, refreshedTerms: { ...value.refreshedTerms!, shipping: null } }),
        value => ({ ...value, refreshedTerms: { ...value.refreshedTerms!, availability: "UNAVAILABLE" } }),
        value => ({ ...value, refreshedTerms: { ...value.refreshedTerms!, availability: "UNKNOWN" } }),
        value => ({ ...value, refreshedTerms: undefined }),
        value => ({ ...value, refreshedTerms: { ...value.refreshedTerms!, price: 20, total: 1 } }),
        value => ({ ...value, listingId: "different-item" }),
        value => ({ ...value, eligibleForComparison: false }),
        value => ({ ...value, verdict: "conflicting-evidence" }),
    ];
    for (const invalidate of invalid) {
        const rows = [row(1), row(2), row(3)]; let calls = 0;
        const count = await autoReviewListings(rows, async item => {
            calls++; return item.id === "1" ? invalidate(review(item.id, 1)) : review(item.id, 2);
        }, () => {}, () => {}, new AbortController().signal, result(rows));
        assert.equal(calls, 2); assert.equal(count, 2);
    }
});

test("out-of-range refreshed totals cannot stop adaptive review", async () => {
    const rows = [row(2), row(3), row(4)]; const calls: string[] = [];
    const context = { ...result(rows), priceRange: { minPrice: 2, maxPrice: 4 } };
    const count = await autoReviewListings(rows, async item => {
        calls.push(item.id); return review(item.id, item.id === "2" ? 1 : item.id === "3" ? 5 : 4);
    }, () => {}, () => {}, new AbortController().signal, context);
    assert.equal(count, 3); assert.deepEqual(calls, ["2", "3", "4"]);
});

test("adaptive cancellation and errors preserve earlier results without dispatching the next listing", async () => {
    const rows = [row(1), row(2), row(3)];
    const controller = new AbortController(); const completed: string[] = [];
    await assert.rejects(autoReviewListings(rows, async item => review(item.id, 10), item => {
        completed.push(item.id); controller.abort();
    }, () => {}, controller.signal, result(rows)), { name: "AbortError" });
    assert.deepEqual(completed, ["1"]);
    const retained: string[] = []; let calls = 0;
    await assert.rejects(autoReviewListings(rows, async item => {
        calls++; if (item.id === "2") throw new Error("provider stopped"); return review(item.id, 10);
    }, item => retained.push(item.id), () => {}, new AbortController().signal, result(rows)), /provider stopped/);
    assert.equal(calls, 2); assert.deepEqual(retained, ["1"]);
});

test("best current offer can be the only card; no below-market valuation is required", () => {
    const ranked = rankOffers(result([row(1)]), { "1": { result: review("1", 29) } }, { name: "Mewtwo" });
    assert.equal(ranked.best?.id, "1"); assert.equal(ranked.best?.total, 29);
});

test("ranking uses refreshed totals, range, destination and availability rather than an old cheap quote", () => {
    const response = { ...result(), priceRange: { minPrice: 0, maxPrice: 40 } };
    let reports = { "1": { result: review("1", 50) }, "2": { result: review("2", 29) } };
    assert.equal(rankOffers(response, reports, null).best?.id, "2");
    reports["1"].result.refreshedTerms!.total = null;
    assert.equal(rankOffers(response, reports, null).rows.find(item => item.id === "1")!.total, null);
    reports["2"].result.refreshedTerms!.shippingDestination = "90210";
    assert.equal(rankOffers(response, reports, null).best, null);
    reports["2"].result.refreshedTerms!.shippingDestination = "76133";
    reports["2"].result.refreshedTerms!.availability = "UNAVAILABLE";
    assert.equal(rankOffers(response, reports, null).best, null);
});

test("conflicts and unresolved reviews cannot receive the recommendation; blanks mean no bound", () => {
    const reports = { "1": { result: { ...review("1", 1), verdict: "conflicting-evidence" as const } }, "2": { result: { ...review("2", 2), eligibleForComparison: false } } };
    const ranked = rankOffers(result(), reports, { name: "Mewtwo", minPrice: "", maxPrice: "" } as any);
    assert.equal(ranked.best, null); assert.equal(ranked.candidate?.id, "2");
});
