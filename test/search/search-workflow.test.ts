import { clearStampArea } from "./printing-fixture.ts";
import { recordFindPrices } from "../../server/search/final-prices.ts";
import { loadDealMarketComparisons } from "../../server/search/deal-evaluation.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { pickedPrinting, salesLikePick } from "../../shared/pick-price.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { listingChatReady, sellerFeedbackNote, selectedReference, interpretationText, cardTitle, splitTitle } from "../../client/src/components/find/search-workflow.ts";
import { createSearchInterpreter } from "../../server/search/interpret.ts";
import { applyOfferRefresh, autoReviewListings, mergeListingSnapshot, rankOffers, reviewCandidates } from "../../shared/search-pipeline.ts";
import type { CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { PastCopy } from "../../shared/history.ts";
import type { WorkflowOutcome } from "../../shared/search-pipeline.ts";
import { findRecord, restore } from "../../server/history/record.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { SearchPlan } from "../../shared/search-plan.ts";
import { dealCriteriaKey, dealEvidenceKey, type DealEvaluation } from "../../shared/deals.ts";
test("graded seller history warning ends at 25 and a lower positive rate takes precedence", () => {
    const note = (feedbackScore: number | null, feedbackPercentage: number | null = 100) =>
        sellerFeedbackNote({ username: "fixture", feedbackScore, feedbackPercentage });
    for (const score of [0, 11, 24, 25]) assert.equal(note(score), "Limited feedback history");
    for (const score of [26, 74, 100]) assert.equal(note(score), null);
    assert.equal(note(11, 97.9), "Check recent negative feedback");
    assert.equal(note(74, 98), null);
    assert.equal(note(null), "Seller feedback unavailable");
    assert.equal(note(74, null), "Seller feedback unavailable");
});

const row = (n: number): SearchListing => ({ id: String(n), title: "Mewtwo", url: "https://www.ebay.com/itm/123456789012", image: "https://i.ebayimg.com/test.jpg",
    price: n, shipping: 0, total: n, condition: "NM", seller: null, checkedAt: "2026-11-27T19:00:00Z", match: "candidate", reasons: [] });
test("chat opens on a verified graded pick while other offers are pending, but rejects stale evidence", () => {
    const card = { ...row(1), sourceFingerprint: "current" };
    const saved = { ...review(card.id), sourceFingerprint: card.sourceFingerprint };
    const result: ListingReview = { ...saved, slabLabel: { grader: "PSA", grade: "9", edition: "unlimited", finish: "holo", photoIndex: 1 } };
    assert.ok(listingChatReady(card, { result, offerChecked: true }, true));
    assert.equal(listingChatReady(card, { result, offerChecked: false }, true), false);
    assert.equal(listingChatReady(card, { result: saved, offerChecked: true }, true), false);
    assert.equal(listingChatReady({ ...card, sourceFingerprint: "changed" }, { result, offerChecked: true }, true), false);
    assert.ok(listingChatReady(card, { result: saved }, false));
});
const result = (rows = [row(1), row(2)]): CardSearchResponse => ({ searchId: "fixture", query: "Mewtwo", checkedAt: "2026-11-27T19:00:00Z", shippingDestination: "10001", totalFound: rows.length,
    identityCandidateIds: rows.map(row => row.id), searched: rows.length, detailChecks: rows.length, excluded: 0, verified: [], candidates: rows, best: null, notice: "Fixture" });
const review = (id: string, total: number | null = 10): ListingReview => ({ listingId: id, checkedAt: "2026-11-27T19:00:00Z", verdict: "likely-match", summary: "Fixture", observations: [],
    photos: [{ index: 1, url: "https://i.ebayimg.com/fixture.jpg" }, { index: 2, url: "https://i.ebayimg.com/reverse.jpg" }], reviewedPhotoCount: 2, availablePhotoCount: 2,
    photoCoverage: { attempted: 2, failed: 0, omitted: 0, duplicates: 0 }, reviewStage: "condition", identityStatus: "confirmed", conditionStatus: "complete", warnings: [], limitations: "Fixture",
    eligibleForComparison: true, reviewStatus: "complete", analysisOutcome: "assessed", printingAssessment: clearStampArea(), printingStatus: "supported", mode: "deep", unresolvedFields: [], sourceFingerprint: "same-evidence", conditionAssessment: { condition: "near-mint", grade: 8, summary: "Clean surfaces", confidence: "high", coverage: { front: true, back: true, surface: true }, findings: [{ area: "front", severity: "none-visible", photoIndices: [1], detail: "Front visible." }, { area: "back", severity: "none-visible", photoIndices: [2], detail: "Back visible." }] }, refreshedTerms: { price: total, shipping: total === null ? null : 0, total, shippingDestination: "10001", checkedAt: "2026-11-27T19:00:00Z", availability: "ACTIVE" } });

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

test("an identified card's title names its set, number, year, edition and finish, and skips what is unknown", () => {
    const charizard = { name: "Charizard", set: "Base Set", number: "4/102" };
    assert.equal(cardTitle(charizard, 1999, false, "Holo"), "Charizard Base Set 4/102 1999 Holo");
    assert.equal(cardTitle(charizard, 1999, "1st Edition", "Holo"), "Charizard Base Set 4/102 1999 1st Edition Holo");
    assert.equal(cardTitle(charizard, null, false, false), "Charizard Base Set 4/102");
    assert.equal(cardTitle({ name: "Pikachu", set: "McDonald's Collection 2021", number: "25/25" }, 2021, false, "Holo"),
        "Pikachu McDonald's Collection 2021 25/25 Holo", "a request may state only one year");
});

test("a title is one plain line even when the catalog's spacing is not", () => {
    const card = { name: "Charizard\u00a0ex", set: " Paldean\u200b  Fates\n", number: "234/091" };
    const title = cardTitle(card, 2024, false, "Holo");
    assert.equal(title, "Charizard ex Paldean Fates 234/091 2024 Holo");
    assert.deepEqual(splitTitle(title, card), { set: "Paldean Fates", number: "234/091", rest: "Charizard ex 2024 Holo" });
});

test("an edited title keeps an untouched set and number, and drops a changed or deleted one", () => {
    const base = { set: "Base Set", number: "4/102" }, promo = { set: "Wizards Black Star Promos", number: "8" },
        happyMeal = { set: "McDonald's Collection 2021", number: "25/25" };
    for (const [text, parts, set, number, rest] of [
        ["Blastoise Base Set 4/102 1999 Holo", base, "Base Set", "4/102", "Blastoise 1999 Holo"],
        ["Charizard Base Set 4/102 1999 Holo PSA 9", base, "Base Set", "4/102", "Charizard 1999 Holo PSA 9"],
        ["Charizard Base Set 2 4/102 1999 Holo", base, "", "4/102", "Charizard Base Set 2 1999 Holo"],
        ["Charizard Base Set 2", base, "", "", "Charizard Base Set 2"],
        ["Charizard Base Set 2/102 1999 Holo", base, "Base Set", "", "Charizard 2/102 1999 Holo"],
        ["Charizard Base Set 4/10", base, "Base Set", "", "Charizard 4/10"],
        ["Charizard Base Set 1999 Holo", base, "Base Set", "", "Charizard 1999 Holo"],
        ["Charizard Base Set", base, "Base Set", "", "Charizard"],
        ["Charizard 4/102 Holo", base, "", "4/102", "Charizard Holo"],
        ["Ampharos Aquapolis", base, "", "", "Ampharos Aquapolis"],
        ["Base Set 4/102", base, "", "4/102", "Base Set"],
        ["Mew Wizards Black Star Promos 8 2000 PSA 8", promo, "Wizards Black Star Promos", "8", "Mew 2000 PSA 8"],
        ["Mew Wizards Black Star Promos PSA 8", promo, "Wizards Black Star Promos", "", "Mew PSA 8"],
        ["Mew PSA 8", promo, "", "", "Mew PSA 8"],
        ["Team Rocket's Meowth Team Rocket 62/82", { set: "Team Rocket", number: "62/82" }, "Team Rocket", "62/82", "Team Rocket's Meowth"],
        ["1999 Charizard holo", { set: "", number: "" }, "", "", "1999 Charizard holo"],
        ["Pikachu McDonald's Collection 2021 25/25 Holo", happyMeal, happyMeal.set, "25/25", "Pikachu 2021 Holo"],
        ["Pikachu McDonald's Collection 2021 25/25 Holo 2020", happyMeal, happyMeal.set, "25/25", "Pikachu 2021 Holo 2020"],
        ["Pikachu McDonald's Collection 2020 25/25 Holo", happyMeal, "", "25/25", "Pikachu McDonald's Collection 2020 Holo"],
    ] as const) assert.deepEqual(splitTitle(text, parts), { set, number, rest }, text);
});

test("adding to a shown title passes the real request check even when the set reads like part of a card name", async () => {
    for (const [name, set, number, year] of [["Charizard ex", "Paldean Fates", "234/091", 2024], ["Lucario", "Mega Evolution", "77/132", 2025],
        ["Flygon", "EX Dragon", "4/97", 2003], ["Pikachu", "McDonald's Collection 2021", "25/25", 2021], ["Mew", "Wizards Black Star Promos", "8", 2000]] as const) {
        const title = cardTitle({ name, set, number }, year, false, "Holo") + " near mint";
        const { rest: input, ...parts } = splitTitle(title, { set, number });
        assert.deepEqual(parts, { set, number });
        const shownYear = Number(input.match(/\b(?:19|20)\d{2}\b/)?.[0]) || null;
        const read = createSearchInterpreter({ interpret: async () => ({ name, set: null, number: null, year: shownYear, finish: "holo",
            edition: null, grader: null, grade: null, condition: "near-mint", unsupported: [] }) });
        assert.equal(shownYear, year, "the request still states the card's year");
        const { criteria } = await read(input);
        assert.deepEqual([criteria.name, criteria.finish, criteria.condition], [name, "holo", "near-mint"]);
    }
});

test("a year typed after a title that already names another one is questioned", async () => {
    const parts = { set: "McDonald's Collection 2021", number: "25/25" };
    const read = createSearchInterpreter({ interpret: async () => assert.fail("no paid reading for two years") });
    await assert.rejects(read(splitTitle("Pikachu McDonald's Collection 2021 25/25 Holo 2020", parts).rest), /Enter one release year/);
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

test("identity queue follows the server work plan without a second title or price ranking", () => {
    const data = result(Array.from({ length: 60 }, (_, n) => row(n + 1)));
    data.identityCandidateIds = ["40", "2", "18"];
    assert.deepEqual(reviewCandidates(data).map(item => item.id), ["40", "2", "18"]);
    assert.equal(reviewCandidates({ ...data, identityCandidateIds: undefined }).length, 0);
    assert.equal(reviewCandidates({ ...data, identityCandidateIds: Array.from({ length: 60 }, (_, n) => String(n + 1)) }).length, 60);
});

test("server-planned summaries with unknown delivery or no summary photo still reach identity review", () => {
    const summary = { ...row(1), detailStatus: "summary" as const, sourceFingerprint: undefined, price: null, shipping: null, total: null, image: null, images: [] };
    const data = result([summary]); data.detailChecks = 0;
    assert.deepEqual(reviewCandidates(data), [summary]);
});

test("parallel review never exceeds its worker count and retains out-of-order results without cheap-price early stop", async () => {
    let active = 0, peak = 0; const completed: string[] = [];
    let releaseFirst!: () => void;
    const first = new Promise<void>(resolve => { releaseFirst = resolve; });
    const rows = Array.from({ length: 9 }, (_, n) => row(n + 1));
    const count = await autoReviewListings(rows, async item => {
        active++; peak = Math.max(active, peak);
        await (item.id === "1" ? first : Promise.resolve());
        active--; return review(item.id, 1);
    }, item => { completed.push(item.id); if (completed.length === 8) releaseFirst(); }, () => {}, new AbortController().signal, undefined, undefined, 4);
    assert.equal(count, 9); assert.equal(peak, 4);
    assert.equal(completed.at(-1), "1"); assert.equal(new Set(completed).size, 9);
});

test("failure stops new scheduling while all in-flight successes settle", async () => {
    const started: string[] = [], completed: string[] = [];
    let release!: () => void;
    const settled = new Promise<void>(resolve => { release = resolve; });
    await assert.rejects(autoReviewListings(Array.from({ length: 10 }, (_, n) => row(n + 1)), async item => {
        if (item.id === "2") throw new Error("budget stopped");
        await settled; return review(item.id);
    }, item => completed.push(item.id), item => started.push(item.id), new AbortController().signal, (_, error) => { release(); throw error; }), error => {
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
    status: "complete", searchId: "fixture", criteriaKey: dealCriteriaKey(criteria), shippingDestination: "10001", checkedAt: "2026-11-27T19:00:00Z",
    basis: "current-offer-comparison", recommendations: ids.map((id, index) => ({ listingId: id, label: index ? "good-deal" : "best-overall", reason: "A supported quality and price tradeoff.", sourceFingerprint: reports[id]!.result.sourceFingerprint!, total: reports[id]!.result.refreshedTerms!.total! })),
    evaluatedListingIds: Object.keys(reports), excludedListingIds: [], evidence: Object.entries(reports).map(([listingId, entry]) => ({ listingId, key: dealEvidenceKey(entry.result) })), marketComparisons: [], notice: "Relative current offers." });

test("an authoritative review snapshot supplies the complete listing and permits comparison from a summary", () => {
    const summary = { ...row(1), detailStatus: "summary" as const, sourceFingerprint: undefined, title: "Summary title", image: null, images: [], price: null, shipping: null, total: null };
    const entry = checked("1", 29), images = ["https://i.ebayimg.com/front.jpg", "https://i.ebayimg.com/back.jpg", "https://i.ebayimg.com/corners.jpg"];
    entry.result.listingSnapshot = { ...row(1), detailStatus: "refreshed", detailsCheckedAt: entry.result.checkedAt,
        title: "Actual seller title", image: images[0]!, images, price: 29, sourceFingerprint: entry.result.sourceFingerprint, total: 29,
        seller: { username: "actual-seller", feedbackPercentage: 99.9, feedbackScore: 500 } };
    const reports = { "1": entry }, ranked = rankOffers(result([summary]), reports, null, true, decision(reports));
    assert.equal(ranked.recommendations.length, 1);
    assert.equal(ranked.best!.title, "Actual seller title"); assert.equal(ranked.best!.seller!.username, "actual-seller");
    assert.equal(ranked.best!.detailStatus, "refreshed"); assert.equal(ranked.best!.sourceFingerprint, "same-evidence");
    assert.deepEqual(ranked.best!.images, images); assert.equal(ranked.best!.total, 29);
    assert.equal(summary.title, "Summary title", "Merging must not mutate the original retrieval row");
});

test("newer changed seller details win over an older review snapshot and invalidate its recommendation", () => {
    const entry = checked("1", 29);
    entry.result.listingSnapshot = { ...row(1), price: 29, total: 29, detailStatus: "refreshed", detailsCheckedAt: entry.result.checkedAt, sourceFingerprint: entry.result.sourceFingerprint,
        images: ["https://i.ebayimg.com/old.jpg"] };
    const newer = { ...row(1), title: "Changed actual listing", detailStatus: "refreshed" as const, detailsCheckedAt: "2026-11-27T19:01:00Z",
        sourceFingerprint: "changed-evidence", images: ["https://i.ebayimg.com/new-front.jpg", "https://i.ebayimg.com/new-back.jpg"], price: 40, total: 40 };
    const reports = { "1": entry }, ranked = rankOffers(result([newer]), reports, null, true, decision(reports));
    assert.equal(ranked.best, null); assert.equal(ranked.provisional.length, 0);
    assert.equal(ranked.rows[0]!.title, newer.title); assert.deepEqual(ranked.rows[0]!.images, newer.images);
    assert.equal(ranked.rows[0]!.sourceFingerprint, "changed-evidence"); assert.equal(ranked.rows[0]!.total, 40);
});

test("a newer quote is retained even when the listing evidence fingerprint is unchanged", () => {
    const entry = checked("1", 29);
    entry.result.listingSnapshot = { ...row(1), detailStatus: "refreshed", sourceFingerprint: entry.result.sourceFingerprint };
    const newer = { ...row(1), detailStatus: "refreshed" as const, detailsCheckedAt: "2026-11-27T19:01:00Z", sourceFingerprint: entry.result.sourceFingerprint, price: 40, total: 40 };
    const reports = { "1": entry }, ranked = rankOffers(result([newer]), reports, null, true, decision(reports));
    assert.equal(ranked.rows[0]!.total, 40); assert.equal(ranked.recommendations.length, 0);
});

test("snapshots must belong to the same assessed listing and cannot replace equally recent gallery details", () => {
    const original = { ...row(1), detailStatus: "refreshed" as const, images: ["https://i.ebayimg.com/current.jpg"], sourceFingerprint: "current" };
    for (const snapshot of [{ ...original, id: "2" }, { ...original, sourceFingerprint: "different" }, { ...original, detailStatus: "summary" as const },
        { ...original, sourceFingerprint: "same-evidence", images: ["https://i.ebayimg.com/old.jpg"] }]) {
        assert.equal(mergeListingSnapshot(original, snapshot, review("1").sourceFingerprint), original);
    }
});
test("ranking forwards buyer wording only for the verified result", () => {
    const reports = { "1": checked("1", 29) }, criteria = { name: "Mewtwo" };
    const final = decision(reports, ["1"], criteria);
    const words = { headline: "Lightly played with light edge wear for $29.00 delivered.", points: ["Front and back both shown"] };
    Object.assign(final.recommendations[0]!, words);
    const rank = () => rankOffers(result([row(1)]), reports, criteria, true, final).recommendations;
    assert.equal(rank()[0]!.headline, words.headline);
    assert.deepEqual(rank()[0]!.points, words.points);
    final.recommendations[0]!.total++;
    assert.deepEqual(rank(), []);
});

test("flow quotes keep Find's delivered pick, title-matched median and absent raw valuation separate", async () => {
    const data = result([row(1)]), reviews = { "1": checked("1", 29) };
    const criteria = { ...referenceFields, grader: "raw", edition: "unlimited", finish: "holo" } as const;
    const evaluation = decision(reviews, ["1"], criteria), outcome = { criteria, reviews, evaluation } as WorkflowOutcome;
    evaluation.marketComparisons = await loadDealMarketComparisons(parseCardSearch(criteria), [reviews["1"].result], undefined, {
        catalog: async () => ({ status: "matched", truncated: false, candidates: referencePlan.choices }),
        now: () => new Date(data.checkedAt),
        get: async () => ({ data: [44, 3, 56, 51].map((price, id) => ({
            id: id + 1, price, title: "Mewtwo 10/102 Base Set Unlimited Holo " + (id === 1 ? "LP" : "NM"),
            currency: "USD", sale_type: "auction", grader: null, grade: null, grade_qualifier: null, variant: "Holofoil",
            attribution: "exact", sold_at: data.checkedAt, listing_url: "https://www.ebay.com/itm/12000000000" + id,
        })) }),
    });
    const answer = () => {
        const ranked = rankOffers(data, reviews, criteria, true, evaluation);
        const pick = ranked.best && pickedPrinting(reviews["1"].result);
        return structuredClone({ picks: ranked.recommendations, comparison: salesLikePick(evaluation.marketComparisons, pick) });
    };
    const before = answer(), saved: any[] = [];
    recordFindPrices(data, outcome, [], project => { saved.push(...project()); return new Promise(() => {}); });
    assert.equal(saved.length, 0);
    await new Promise(setImmediate);
    assert.deepEqual(answer(), before);
    assert.deepEqual(saved.map(({ data: q }) => [q.flow, q.role, q.price, q.used.map((s: any) => s.id)]),
        [["find", "cost", 29, []], ["find", "comparison", 51, [1, 3, 4]], ["find", "worth", null, []]]);
    assert.equal(saved[2].data.reason, "no-raw-valuation");
    assert.ok(saved.every(row => row.data.printing?.catalogId === "pkmnprices-123"));
    assert.doesNotMatch(JSON.stringify(saved), /private|fixture|ebay|listingId|seller|10001|same-evidence|https:/i);
});

test("one reviewed current offer qualifies without a below-market valuation", () => {
    const reports = { "1": checked("1", 29) }, criteria = { name: "Mewtwo" };
    assert.equal(rankOffers(result([row(1)]), reports, criteria).best, null, "AI must make the final choice even for one offer.");
    assert.equal(rankOffers(result([row(1)]), reports, criteria, true, decision(reports, ["1"], criteria)).best?.id, "1");
});
test("replaying a prior winner requires a current back citation, including after re-evaluation", () => {
    const reports = { "1": checked("1", 29) }, criteria = { name: "Mewtwo", grader: "raw" as const };
    const best = () => rankOffers(result([row(1)]), reports, criteria, true, decision(reports, ["1"], criteria)).best;
    const review = reports["1"].result;
    assert.equal(best()?.id, "1");
    review.conditionAssessment!.findings[0]!.severity = "unassessable";
    assert.equal(best(), null);
    review.conditionAssessment!.findings[0]!.severity = "minor";
    assert.equal(best()?.id, "1");
    review.photos[0]!.url = "";
    assert.equal(best(), null);
});
test("a pick goes into the person's history with its photos and condition notes", () => {
    const reports = { "1": checked("1", 29) }, criteria = { name: "Mewtwo" }, listing = { ...row(1), condition: "Lightly played (Excellent)", seller: { username: "alice", feedbackPercentage: 100, feedbackScore: 50 } };
    const saved = findRecord("fixture", result([listing]), { status: "complete", note: "", reviews: reports, evaluation: decision(reports, ["1"], criteria), groups: [], criteria } as unknown as WorkflowOutcome, new Date())!;
    const [{ copy }] = saved.copies as [{ copy: PastCopy }];
    assert.ok(copy.photos!.some(photo => photo.url === listing.image));
    assert.equal(copy.notes!.summary, reports["1"].result.conditionAssessment!.summary);
    assert.equal(copy.sellerCondition, "Lightly played (Excellent)");
    assert.equal(copy.assessedBack, true);
    const prior = { ...copy, assessedBack: undefined };
    const restored = restore(saved.search, [prior, copy]);
    assert.deepEqual(restored.kind === "find" && restored.copies, [copy]);
    assert.doesNotMatch(JSON.stringify(saved), /alice/);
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
    assert.equal(rankOffers(response, { "1": entry }, null).rows.find(row => row.id === "1")!.total, null);
});

test("raw recommendations require both numerical grade and supported condition evidence", () => {
    for (const edit of [ { reviewStatus: "insufficient-evidence" }, { eligibleForComparison: false }, { verdict: "conflicting-evidence" }, { conditionAssessment: undefined },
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
test("every eligible identity advances without a twelve-copy selection or price bands", () => {
    const rows = Array.from({ length: 200 }, (_, i) => row(i + 1)), reports: Record<string, ReturnType<typeof checked>> = {};
    for (const row of rows) {
        const entry = checked(row.id, row.total!);
        Object.assign(entry.result, { mode: "initial", reviewStage: "identity", identityStatus: "confirmed", conditionStatus: "not-reviewed",
            conditionAssessment: undefined, eligibleForComparison: false, needsFullReview: false });
        reports[row.id] = entry;
    }
    const shortlist = rankOffers(result(rows), reports, null, false);
    assert.equal(shortlist.provisional.length, 200);
    assert.deepEqual(shortlist.provisional.map(row => row.id), rows.map(row => row.id));
    assert.equal(shortlist.recommendations.length, 0);
});
test("seller adjectives, photo counts and high prices do not change the condition inspection pool", () => {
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
    assert.deepEqual(shortlist.provisional.map(row => row.id), rows.map(row => row.id));
});
test("a complete status cannot override zero photos or unfinished processing", () => {
    for (const change of [{ reviewedPhotoCount: undefined }, { reviewedPhotoCount: 0, availablePhotoCount: 0, photos: [] },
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
        refreshedTerms: original.refreshedTerms!, reasons: ["English language is not confirmed in item specifics.",
            "The title and item specifics disagree about the finish.", "The current total is unknown or outside your price range."] });
    assert.deepEqual(refreshed.result!.remainingQuestions, ["The title and item specifics disagree about the finish.", "The current total is unknown or outside your price range."]);
    assert(!refreshed.result!.warnings.includes("English language is not confirmed in item specifics."));
    original.resolvedQuestions[0]!.photoIndex = 99;
    assert(applyOfferRefresh(original, { listingId: "1", sourceFingerprint: "same-evidence", offerAvailable: true, refreshedTerms: original.refreshedTerms!,
        reasons: ["English language is not confirmed in item specifics."] }).result!.warnings.includes("English language is not confirmed in item specifics."));
});


test("low confidence and incomplete surface visibility do not veto a supported current deal", () => {
    const entry = checked("1", 100);
    entry.result.conditionAssessment!.confidence = "low";
    entry.result.conditionAssessment!.coverage.surface = false;
    entry.result.photoCoverage = { attempted: 2, failed: 1, omitted: 0, duplicates: 0 };
    entry.result.availablePhotoCount = 2;
    const reports = { "1": entry };
    assert.equal(rankOffers(result([row(1)]), reports, null, true, decision(reports)).best?.id, "1");
});
