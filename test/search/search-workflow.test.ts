import assert from "node:assert/strict";
import test from "node:test";
import { AUTO_REVIEW_LIMIT, REVIEW_CONCURRENCY, applyOfferRefresh, autoReviewListings, rankOffers, reviewCandidates, selectedReference, interpretationText } from "../../client/src/search-workflow.ts";
import type { CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { SearchPlan } from "../../shared/search-plan.ts";
import { dealCriteriaKey, dealEvidenceKey, type DealEvaluation } from "../../shared/deals.ts";
const row = (n: number): SearchListing => ({ id: String(n), title: "Mewtwo", url: "https://www.ebay.com/itm/123456789012", image: "https://i.ebayimg.com/test.jpg",
    price: n, shipping: 0, total: n, condition: "NM", seller: null, checkedAt: "2026-11-27T19:00:00Z", match: "candidate", reasons: [] });
const result = (rows = [row(1), row(2)]): CardSearchResponse => ({ searchId: "fixture", query: "Mewtwo", checkedAt: "2026-11-27T19:00:00Z", shippingDestination: "76133", totalFound: rows.length,
    searched: rows.length, detailChecks: rows.length, excluded: 0, verified: [], candidates: rows, best: null, notice: "Fixture" });
const review = (id: string, total: number | null = 10): ListingReview => ({ listingId: id, checkedAt: "2026-11-27T19:00:00Z", verdict: "likely-match", summary: "Fixture", observations: [],
    photos: [{ index: 1, url: "https://i.ebayimg.com/fixture.jpg" }], reviewedPhotoCount: 1, availablePhotoCount: 1,
    photoCoverage: { attempted: 1, failed: 0, omitted: 0, duplicates: 0 }, reviewStage: "condition", identityStatus: "confirmed", conditionStatus: "complete", warnings: [], limitations: "Fixture",
    eligibleForComparison: true, reviewStatus: "complete", analysisOutcome: "assessed", printingStatus: "supported", mode: "deep", unresolvedFields: [], sourceFingerprint: "same-evidence", conditionAssessment: { condition: "near-mint", grade: 8, summary: "Clean surfaces", confidence: "high", coverage: { front: true, back: true, surface: true }, findings: [] }, refreshedTerms: { price: total, shipping: total === null ? null : 0, total, shippingDestination: "76133", checkedAt: "2026-11-27T19:00:00Z", availability: "ACTIVE" } });

const referencePlan: SearchPlan = { input: "Mewtwo 10/102 Base Set", criteria: { name: "Mewtwo", number: "10/102", set: "Base Set" },
    year: null, source: "local", requiresReview: false, catalogStatus: "matched", notes: [], choices: [{ catalogId: "pkmnprices-123", name: "Mewtwo",
        number: "10/102", set: "Base Set", year: null, finishes: ["holo"], provider: "PKMNPrices", image: "https://images.pkmnprices.com/cards/123.jpg", sourceUrl: "https://api.pkmnprices.com/v1/cards/123" }] };
const referenceFields = { name: "Mewtwo", number: "10/102", set: "Base Set" };

test("repeat searches reinterpret the original year and preserve the chosen catalog identity", () => {
    const intent = { input: "1999 mewtwo unlimited", name: "Mewtwo" };
    assert.equal(interpretationText(intent, referenceFields.name), "1999 mewtwo unlimited");
    assert.equal(interpretationText(intent, " MEWTWO "), "1999 mewtwo unlimited");
    // Catalog refinements and finish/budget changes may clear the plan but do
    // not replace the original text or its explicit release-year constraint.
    for (const fields of [{ ...referenceFields, number: "3" }, { ...referenceFields, set: "Base Set 2" }, { ...referenceFields, finish: "reverse-holo" }])
        assert.equal(interpretationText(intent, fields.name), "1999 mewtwo unlimited");
    assert.equal(interpretationText(intent, "ampharos aquapolis"), "ampharos aquapolis");
    assert.equal(interpretationText(null, " Ampharos Aquapolis "), "Ampharos Aquapolis");
});

test("browser price inputs canonicalize to the same identity as parsed server numbers", () => {
    assert.equal(dealCriteriaKey({ name: "Mewtwo", minPrice: "" as any, maxPrice: "20" as any }),
        dealCriteriaKey({ name: "Mewtwo", minPrice: null, maxPrice: 20 }));
    assert.equal(dealCriteriaKey({ name: "Mewtwo", minPrice: "20.00" as any, maxPrice: " " as any }),
        dealCriteriaKey({ name: "Mewtwo", minPrice: 20, maxPrice: null }));
});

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
const decision = (reports: Record<string, { result: ListingReview }>, ids = Object.keys(reports), criteria: any = null): DealEvaluation => ({
    status: "complete", searchId: "fixture", criteriaKey: dealCriteriaKey(criteria), shippingDestination: "76133", checkedAt: "2026-11-27T19:00:00Z",
    basis: "current-offer-comparison", recommendations: ids.map((id, index) => ({ listingId: id, label: index ? "good-deal" : "best-overall", reason: "A supported quality and price tradeoff.", sourceFingerprint: reports[id]!.result.sourceFingerprint!, total: reports[id]!.result.refreshedTerms!.total! })),
    evaluatedListingIds: Object.keys(reports), excludedListingIds: [], evidence: Object.entries(reports).map(([listingId, entry]) => ({ listingId, key: dealEvidenceKey(entry.result) })), marketComparisons: [], notice: "Relative current offers." });
test("one reviewed current offer qualifies without a below-market valuation", () => {
    const reports = { "1": checked("1", 29) }, criteria = { name: "Mewtwo" };
    assert.equal(rankOffers(result([row(1)]), reports, criteria).best, null, "AI must make the final choice even for one offer.");
    assert.equal(rankOffers(result([row(1)]), reports, criteria, true, decision(reports, ["1"], criteria)).best?.id, "1");
});
test("photo-resolved seller mistakes remain eligible but changed corrections invalidate a final decision", () => {
    const reports = { "1": checked("1", 29) }, criteria = { name: "Mewtwo" }, saved = reports["1"].result;
    saved.resolvedIdentity = [{ field: "name", value: "Mewtwo", source: "photo", photoIndices: [1], evidence: "Readable name", sellerCorrections: ["Charizard"] }];
    saved.observations = [{ field: "name", value: "Charizard", source: "title", photoIndex: null, evidence: "Seller typo", relation: "conflicts", supersededByPhoto: true }];
    const final = decision(reports, ["1"], criteria);
    assert.equal(rankOffers(result([row(1)]), reports, criteria, true, final).best?.id, "1");
    saved.resolvedIdentity[0]!.sellerCorrections.push("Another correction");
    assert.equal(rankOffers(result([row(1)]), reports, criteria, true, final).best, null);
    saved.observations[0]!.source = "photo";
    assert.equal(rankOffers(result([row(1)]), reports, criteria).provisional.length, 0);
});

test("an identity-only photo correction advances to condition assessment without requiring a grade", () => {
    const entry = checked("1", 29), saved = entry.result;
    Object.assign(saved, { mode: "initial", reviewStage: "identity", conditionStatus: "not-reviewed", conditionAssessment: undefined, eligibleForComparison: false });
    saved.resolvedIdentity = [{ field: "number", value: "10/102", source: "photo", photoIndices: [1], evidence: "Readable number", sellerCorrections: ["4/102"] }];
    saved.observations = [{ field: "number", value: "4/102", source: "item-specifics", photoIndex: null, evidence: "Wrong seller number", relation: "conflicts", supersededByPhoto: true }];
    const ranked = rankOffers(result([row(1)]), { "1": entry }, { name: "Mewtwo" }, false);
    assert.equal(ranked.provisional[0]?.id, "1"); assert.equal(ranked.best, null);
});

test("metadata-only cheapest offer cannot be recommended", () => {
    const response = result([ { ...row(1), match: "verified" } ]); response.best = response.verified[0] ?? response.candidates[0]!;
    assert.equal(rankOffers(response, {}, null).best, null);
    assert.equal(rankOffers(response, { "1": { result: review("1") } }, null).best, null);
    assert.equal(rankOffers(response, { "1": { result: review("1") } }, null, false).provisional[0]?.id, "1");
    assert.equal(rankOffers(response, { "1": { result: review("1") } }, null, false).best, null);
});

test("shortlist retains a cleaner expensive copy and does not label it cheapest", () => {
    const rows = [row(1), row(2), row(3), row(4)];
    const reports = { "1": checked("1", 100, 6), "2": checked("2", 110, 6), "3": checked("3", 180, 8), "4": checked("4", 300, 9) };
    const pending = rankOffers(result(rows), reports, null);
    assert.deepEqual(new Set(pending.provisional.map(row => row.id)), new Set(["1", "2", "3", "4"]));
    assert.equal(pending.best, null);
    const ranked = rankOffers(result(rows), reports, null, true, decision(reports, ["3", "4", "1"]));
    assert.deepEqual(ranked.recommendations.map(x => [x.listing.id, x.label]), [["3", "best-overall"], ["4", "good-deal"], ["1", "good-deal"]]);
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

test("raw recommendations require both numerical grade and supported condition evidence", () => {
    for (const edit of [ { reviewStatus: "insufficient-evidence" }, { eligibleForComparison: false }, { verdict: "conflicting-evidence" }, { conditionAssessment: undefined },
        { conditionAssessment: { ...review("1").conditionAssessment!, coverage: { front: true, back: false, surface: true } } },
        { conditionAssessment: { ...review("1").conditionAssessment!, confidence: "low" } },
        { conditionAssessment: { ...review("1").conditionAssessment!, grade: null } }, { unresolvedFields: ["edition"] },
        { printingStatus: "unresolved" }, { printingStatus: "conflicting" }, { analysisOutcome: "invalid-response" } ]) {
        const entry = checked("1", 29); Object.assign(entry.result, edit);
        const criteria = { name: "Mewtwo", grader: "raw" as const }, reports = { "1": entry };
        assert.equal(rankOffers(result(), reports, criteria, true, decision(reports, ["1"], criteria)).best, null);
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

test("a missing numerical grade is not invented or recommended", () => {
 const entry=checked("1",29); entry.result.conditionAssessment!.grade=null;
 assert.equal(rankOffers(result(),{"1":entry},{name:"Mewtwo",grader:"raw"}).provisional.length,0);
 assert.equal(entry.result.conditionAssessment!.grade,null);
});
test("an initial unresolved assessment can be queued for fuller evidence without becoming a recommendation", () => {
    const entry = checked("1", 100); Object.assign(entry.result, { mode: "initial", conditionAssessment: { ...entry.result.conditionAssessment, grade: null },
        printingStatus: "unresolved", reviewStatus: "insufficient-evidence", eligibleForComparison: false, needsFullReview: true });
    const ranked = rankOffers(result(), { "1": entry }, null, false);
    assert.equal(ranked.provisional[0]?.id, "1"); assert.equal(ranked.best, null);
    entry.result.printingStatus = "conflicting";
    assert.equal(rankOffers(result(), { "1": entry }, null, false).provisional.length, 0);
});
test("identity-only screening advances without a condition judgment or numerical grade", () => {
    const entry = checked("1", 100);
    Object.assign(entry.result, { mode: "initial", reviewStage: "identity", identityStatus: "confirmed", conditionStatus: "not-reviewed",
        conditionAssessment: undefined, eligibleForComparison: false, needsFullReview: false });
    const ranked = rankOffers(result(), { "1": entry }, null, false);
    assert.equal(ranked.provisional[0]?.id, "1"); assert.equal(ranked.best, null);
});
test("identity-only finalists preserve price breadth before any grade is assigned", () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(i + 1)), reports: Record<string, ReturnType<typeof checked>> = {};
    for (const row of rows) {
        const entry = checked(row.id, row.total!);
        Object.assign(entry.result, { mode: "initial", reviewStage: "identity", identityStatus: "confirmed", conditionStatus: "not-reviewed",
            conditionAssessment: undefined, eligibleForComparison: false, needsFullReview: false });
        reports[row.id] = entry;
    }
    const shortlist = rankOffers(result(rows), reports, null, false);
    assert.equal(shortlist.provisional.length, 12);
    assert(shortlist.provisional.some(row => row.id === "40")); assert(shortlist.provisional.some(row => row.id === "1"));
    assert.deepEqual(shortlist.provisional.slice(0, 8).map(row => row.id), ["1", "7", "12", "18", "23", "29", "34", "40"],
        "Middle price bands must be inspected before claim-based fill can consume the twelve-listing budget.");
    assert.equal(shortlist.recommendations.length, 0);
});
test("remaining condition-review slots use actual quality or seller/photo evidence, not a high price alone", () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(i + 1)), reports: Record<string, ReturnType<typeof checked>> = {};
    for (const row of rows) {
        const entry = checked(row.id, row.total!);
        Object.assign(entry.result, { mode: "initial", reviewStage: "identity", identityStatus: "confirmed", conditionStatus: "not-reviewed",
            conditionAssessment: undefined, eligibleForComparison: false, needsFullReview: false });
        reports[row.id] = entry;
    }
    rows[19]!.title = "Clean mint Mewtwo";
    rows[20]!.images = ["one", "two", "three", "four"];
    const shortlist = rankOffers(result(rows), reports, null, false);
    assert(shortlist.provisional.slice(8).some(row => row.id === "20"));
    assert(shortlist.provisional.slice(8).some(row => row.id === "21"));
    assert(!shortlist.provisional.slice(8).some(row => row.id === "39"), "The next-highest asking price is not itself a quality signal.");
});
test("a complete status cannot override missing, failed or omitted full-photo coverage", () => {
    for (const change of [{ reviewedPhotoCount: undefined }, { availablePhotoCount: 2 }, { reviewedPhotoCount: 0, availablePhotoCount: 0, photos: [] },
        { photoCoverage: { attempted: 2, failed: 1, omitted: 0, duplicates: 0 } }, { photoCoverage: { attempted: 1, failed: 0, omitted: 1, duplicates: 0 } },
        { conditionStatus: "not-reviewed" }, { reviewStage: "identity" }]) {
        const entry = checked("1", 100); Object.assign(entry.result, change);
        const reports = { "1": entry }, saved = decision(reports);
        assert.equal(rankOffers(result([row(1)]), reports, null, true, saved).best, null);
    }
});
test("stale AI decisions cannot survive changed terms, source evidence, quality, criteria or destination", () => {
    const reports = { "1": checked("1", 100), "2": checked("2", 180, 9) }, saved = decision(reports, ["2", "1"]);
    for (const change of [ (copy: typeof reports) => { copy["1"].result.refreshedTerms!.total = 90; copy["1"].result.refreshedTerms!.price = 90; },
        (copy: typeof reports) => { copy["2"].result.conditionAssessment!.grade = 7; },
        (copy: typeof reports) => { copy["2"].result.sourceFingerprint = "changed"; },
        (copy: typeof reports) => { copy["2"].offerChecked = false; } ]) {
        const copy = structuredClone(reports); change(copy);
        assert.equal(rankOffers(result(), copy, null, true, saved).best, null);
    }
    assert.equal(rankOffers(result(), reports, { name: "Mewtwo" }, true, saved).best, null);
    assert.equal(rankOffers({ ...result(), shippingDestination: "90210" }, reports, null, true, saved).best, null);
});
test("refresh suppresses only exactly resolved metadata gaps and preserves new conflicts", () => {
    const original = review("1", 30); original.photos = [{ index: 1, url: "https://i.ebayimg.com/one.jpg" }];
    original.resolvedQuestions = [{ field: "language", question: "English language is not confirmed in item specifics.", answer: "English", source: "photo", photoIndex: 1, evidence: "Readable text" }];
    const refreshed = applyOfferRefresh(original, { listingId: "1", sourceFingerprint: "same-evidence", offerAvailable: true,
        refreshedTerms: original.refreshedTerms!, reasons: ["English language is not confirmed in item specifics.", "The card condition is not confirmed by the seller.",
            "The title and item specifics disagree about the finish.", "The current total is unknown or outside your price range."] });
    assert.deepEqual(refreshed.result!.remainingQuestions, ["The title and item specifics disagree about the finish.", "The current total is unknown or outside your price range."]);
    assert(!refreshed.result!.warnings.includes("English language is not confirmed in item specifics."));
    original.resolvedQuestions[0]!.photoIndex = 99;
    assert(applyOfferRefresh(original, { listingId: "1", sourceFingerprint: "same-evidence", offerAvailable: true, refreshedTerms: original.refreshedTerms!,
        reasons: ["English language is not confirmed in item specifics."] }).result!.warnings.includes("English language is not confirmed in item specifics."));
});
