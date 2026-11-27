import assert from "node:assert/strict";
import test from "node:test";
import { AUTO_REVIEW_LIMIT, REVIEW_CONCURRENCY, applyOfferRefresh, autoReviewListings, rankOffers, reviewCandidates, selectedReference } from "../../client/src/search-workflow.ts";
import type { CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { SearchPlan } from "../../shared/search-plan.ts";
const row = (n: number): SearchListing => ({ id: String(n), title: "Mewtwo", url: "https://www.ebay.com/itm/123456789012", image: "https://i.ebayimg.com/test.jpg",
    price: n, shipping: 0, total: n, condition: "NM", seller: null, checkedAt: "2026-11-27T19:00:00Z", match: "candidate", reasons: [] });
const result = (rows = [row(1), row(2)]): CardSearchResponse => ({ searchId: "fixture", query: "Mewtwo", checkedAt: "2026-11-27T19:00:00Z", shippingDestination: "76133", totalFound: rows.length,
    searched: rows.length, detailChecks: rows.length, excluded: 0, verified: [], candidates: rows, best: null, notice: "Fixture" });
const review = (id: string, total: number | null = 10): ListingReview => ({ listingId: id, checkedAt: "2026-11-27T19:00:00Z", verdict: "likely-match", summary: "Fixture", observations: [], photos: [], warnings: [], limitations: "Fixture",
    eligibleForComparison: true, reviewStatus: "complete", sourceFingerprint: "same-evidence", conditionAssessment: { condition: "near-mint", grade: 8, summary: "Clean surfaces", confidence: "high", coverage: { front: true, back: true, surface: true }, findings: [] }, refreshedTerms: { price: total, shipping: total === null ? null : 0, total, shippingDestination: "76133", checkedAt: "2026-11-27T19:00:00Z", availability: "ACTIVE" } });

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

test("queue covers price and cleaner claims beyond four without stale or damaged-filter violations", () => {
    const rows = Array.from({ length: 60 }, (_, n) => row(n + 1));
    rows[59]!.title = "Mint Mewtwo";
    rows[1]!.detailStatus = "summary";
    rows[2]!.reasons = ["The seller discloses damage; inspect the condition notes and photos."];
    const picked = reviewCandidates(result(rows), { grader: "raw", condition: "near-mint" });
    assert.equal(AUTO_REVIEW_LIMIT, 40); assert.equal(picked.length, 40);
    assert.equal(picked[0]!.id, "1"); assert.equal(picked[1]!.id, "60");
    assert(!picked.some(item => ["2", "3"].includes(item.id)));
    assert(reviewCandidates(result(rows.slice(0, 4)), { grader: "raw", condition: "any" }).some(item => item.id === "3"));
});

test("parallel review never exceeds four and retains out-of-order results without cheap-price early stop", async () => {
    let active = 0, peak = 0; const completed: string[] = [];
    let releaseFirst!: () => void;
    const first = new Promise<void>(resolve => { releaseFirst = resolve; });
    const rows = Array.from({ length: 9 }, (_, n) => row(n + 1));
    const count = await autoReviewListings(rows, async item => {
        active++; peak = Math.max(active, peak);
        await (item.id === "1" ? first : Promise.resolve());
        active--; return review(item.id, 1);
    }, item => { completed.push(item.id); if (completed.length === 8) releaseFirst(); }, () => {}, new AbortController().signal);
    assert.equal(count, 9); assert.equal(peak, REVIEW_CONCURRENCY);
    assert.equal(completed.at(-1), "1"); assert.equal(new Set(completed).size, 9);
});

test("failure stops new scheduling while all in-flight successes settle", async () => {
    const started: string[] = [], completed: string[] = [];
    await assert.rejects(autoReviewListings(Array.from({ length: 10 }, (_, n) => row(n + 1)), async item => {
        if (item.id === "2") throw new Error("budget stopped");
        await new Promise(resolve => setTimeout(resolve, 10)); return review(item.id);
    }, item => completed.push(item.id), item => started.push(item.id), new AbortController().signal), error => {
        assert.equal((error as any).listingId, "2"); return /budget stopped/.test(String(error));
    });
    assert.deepEqual(started, ["1", "2", "3", "4"]); assert.deepEqual(completed.sort(), ["1", "3", "4"]);
});

test("cancellation dispatches no further work and ignores late results", async () => {
    const controller = new AbortController(); let calls = 0, delivered = 0;
    await assert.rejects(autoReviewListings(Array.from({ length: 10 }, (_, n) => row(n + 1)), async item => {
        calls++; controller.abort(); return review(item.id);
    }, () => delivered++, () => {}, controller.signal), { name: "AbortError" });
    assert.equal(calls, 1); assert.equal(delivered, 0);
});

test("a mismatched review identity fails rather than attaching another card's assessment", async () => {
    await assert.rejects(autoReviewListings([row(1)], async () => review("other"), () => assert.fail(), () => {}, new AbortController().signal), /different listing/);
});
const checked = (id: string, total: number, grade = 8) => {
    const value = review(id, total); value.conditionAssessment!.grade = grade;
    return { result: value, offerChecked: true };
};
test("one reviewed current offer qualifies without a below-market valuation", () => {
    assert.equal(rankOffers(result([row(1)]), { "1": checked("1", 29) }, { name: "Mewtwo" }).best?.id, "1");
});

test("metadata-only cheapest offer cannot be recommended", () => {
    const response = result([ { ...row(1), match: "verified" } ]); response.best = response.verified[0] ?? response.candidates[0]!;
    assert.equal(rankOffers(response, {}, null).best, null);
    assert.equal(rankOffers(response, { "1": { result: review("1") } }, null).best, null);
    assert.equal(rankOffers(response, { "1": { result: review("1") } }, null, false).best?.id, "1");
});

test("shortlist retains a cleaner expensive copy and does not label it cheapest", () => {
    const rows = [row(1), row(2), row(3), row(4)];
    const reports = { "1": checked("1", 100, 6), "2": checked("2", 110, 6), "3": checked("3", 180, 8), "4": checked("4", 300, 9) };
    const ranked = rankOffers(result(rows), reports, null);
    assert.deepEqual(ranked.recommendations.map(x => [x.listing.id, x.label]), [["1", "lowest-total"], ["3", "cleaner-copy"], ["4", "highest-grade"]]);
});

test("terms must be active, in-range, destination matched and arithmetically valid", () => {
    const response = { ...result(), priceRange: { minPrice: 20, maxPrice: 40 } };
    for (const edit of [ { total: 50, price: 50 }, { total: null }, { shippingDestination: "90210" }, { availability: "UNAVAILABLE" },
        { availability: "UNKNOWN" }, { price: 20, shipping: 10, total: 25 }, { shipping: null }, { price: NaN }, { total: Infinity } ]) {
        const entry = checked("1", 29); Object.assign(entry.result.refreshedTerms!, edit);
        assert.equal(rankOffers(response, { "1": entry }, null).best, null, JSON.stringify(edit));
    }
    const entry = checked("1", 29); entry.result.refreshedTerms!.total = null;
    assert.equal(rankOffers(response, { "1": entry }, null).rows[1]!.total, null);
});

test("raw shortlist needs actual condition evidence, never a forced numerical grade", () => {
    for (const edit of [ { reviewStatus: "insufficient-evidence" }, { eligibleForComparison: false }, { verdict: "conflicting-evidence" }, { conditionAssessment: undefined },
        { conditionAssessment: { ...review("1").conditionAssessment!, coverage: { front: true, back: false, surface: true } } },
        { conditionAssessment: { ...review("1").conditionAssessment!, confidence: "low" } } ]) {
        const entry = checked("1", 29); Object.assign(entry.result, edit);
        assert.equal(rankOffers(result(), { "1": entry }, { name: "Mewtwo", grader: "raw" }).best, null);
    }
});

test("final refresh preserves analysis for unchanged photos and invalidates changed content", () => {
    const original = review("1", 30);
    const update = { listingId: "1", sourceFingerprint: "same-evidence", offerAvailable: true, reasons: [], refreshedTerms: { ...original.refreshedTerms!, total: 40, price: 40 } };
    assert.equal(applyOfferRefresh(original, update).offerChecked, true);
    assert.equal(applyOfferRefresh(original, update).result!.refreshedTerms!.total, 40);
    assert.equal(applyOfferRefresh(original, { ...update, sourceFingerprint: "changed-photos" }).offerChecked, false);
    assert.equal(applyOfferRefresh(original, { ...update, offerAvailable: false }).result!.eligibleForComparison, false);
});

test("a supported condition can rank without inventing a precise grade", () => {
 const entry=checked("1",29); entry.result.conditionAssessment!.grade=null;
 assert.equal(rankOffers(result(),{"1":entry},{name:"Mewtwo",grader:"raw"}).best?.id,"1");
 assert.equal(entry.result.conditionAssessment!.grade,null);
});
test("a missing numerical grade does not imply a worse copy in the same condition tier", () => {
    const known=checked("1",100,8), unknown=checked("2",180,8); unknown.result.conditionAssessment!.grade=null;
    const ranked=rankOffers(result(),{"1":known,"2":unknown},null);
    assert.equal(ranked.recommendations[1]?.label,"reviewed-option");
});
