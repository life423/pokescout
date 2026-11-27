import assert from "node:assert/strict";
import test from "node:test";
import { autoReviewListings, rankOffers, reviewCandidates } from "../../client/src/search-workflow.ts";
import type { CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
const row = (n: number): SearchListing => ({ id: String(n), title: "Mewtwo", url: "https://www.ebay.com/itm/123456789012", image: "https://i.ebayimg.com/test.jpg",
    price: n, shipping: 0, total: n, condition: "NM", seller: null, checkedAt: "2026-11-27T19:00:00Z", match: "candidate", reasons: [] });
const result = (rows = [row(1), row(2)]): CardSearchResponse => ({ searchId: "fixture", query: "Mewtwo", checkedAt: "2026-11-27T19:00:00Z", shippingDestination: "76133", totalFound: rows.length,
    searched: rows.length, detailChecks: rows.length, excluded: 0, verified: [], candidates: rows, best: null, notice: "Fixture" });
const review = (id: string, total: number | null = 10): ListingReview => ({ listingId: id, checkedAt: "2026-11-27T19:00:00Z", verdict: "likely-match", summary: "Fixture", observations: [], photos: [], warnings: [], limitations: "Fixture",
    eligibleForComparison: true, refreshedTerms: { price: total, shipping: total === null ? null : 0, total, shippingDestination: "76133", checkedAt: "2026-11-27T19:00:00Z", availability: "ACTIVE" } });

test("automatic queue chooses four cheapest eligible photos and skips stale/seller blockers", () => {
    const rows = [8, 3, 4, 6, 2, 1, 5].map(row);
    rows[5]!.reasons = ["This special printing needs a separate comparison."];
    rows[4]!.reasons = ["Listing details have not been refreshed."];
    assert.deepEqual(reviewCandidates(result(rows)).map(item => item.id), ["3", "4", "5", "6"]);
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
