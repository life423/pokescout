import assert from "node:assert/strict";
import test from "node:test";
import { clearStampArea } from "./printing-fixture.ts";
import { createAskSaver } from "../../server/search/asking-prices.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { finalOffers } from "../../server/search/deal-evaluation.ts";
import { listingSourceFingerprint } from "../../server/search/listing-source.ts";
import { askDayObservation, type AskSummary } from "../../server/value/ask-day.ts";
import { resolvePkmnPricesCatalog } from "../../server/search/catalog/pkmnprices-catalog.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import { CONDITION_OUTSIDE_SEARCH, PRICE_OUTSIDE_SEARCH, type ListingReview } from "../../shared/listing-review.ts";
import type { DealEvaluation } from "../../shared/deals.ts";
import type { ReviewEntry } from "../../shared/search-pipeline.ts";

const at = "2026-11-27T19:00:00.000Z", searchId = "a23e726a-0323-442a-bd36-e57d5bed6015";
const id = (index: number) => `v1|${120000000000 + index}|0`;
const request = { name: "Mewtwo", number: "10/102", set: "Base Set", edition: "unlimited", finish: "holo", condition: "any" };
function listing(index: number, price: number): ListingDetails {
    return { id: id(index), title: "1999 Mewtwo 10/102 Base Set Unlimited Holo", url: `https://www.ebay.com/itm/${120000000000 + index}`,
        images: ["front", "back"].map(side => `https://i.ebayimg.com/images/g/${index}${side}/s-l1600.jpg`), price, shipping: 0, shippingDestination: "10001",
        buyingOption: "FIXED_PRICE", bids: 0, endTime: null, availability: "ACTIVE", retrievedAt: at, fromSearchSummary: true,
        seller: { username: "fixture-" + index, feedbackPercentage: 99.9, feedbackScore: 1000 }, condition: "Ungraded", cardCondition: null, conditionNotes: [],
        aspects: { "Card Name": "Mewtwo", "Card Number": "10/102", Set: "Base Set", Language: "English", Finish: "Holo", Edition: "Unlimited", Graded: "No" } } as ListingDetails;
}
function review(details: ListingDetails, condition = "near-mint", questions: string[] = []): ListingReview {
    const grade = condition === "mint" ? 9 : condition === "near-mint" ? 8 : 6;
    return { listingId: details.id, checkedAt: at, mode: "deep", analysisOutcome: "assessed", verdict: "likely-match", summary: "", printingAssessment: clearStampArea(), printingStatus: "supported",
        reviewStatus: "complete", eligibleForComparison: !questions.length, unresolvedFields: [], sourceFingerprint: listingSourceFingerprint(details), observations: [], warnings: questions, remainingQuestions: questions,
        photos: details.images.map((url, index) => ({ index: index + 1, url })), availablePhotoCount: 2, reviewedPhotoCount: 2, resolvedIdentity: [],
        photoCoverage: { attempted: 2, failed: 0, omitted: 0, duplicates: 0 }, reviewStage: "condition", identityStatus: "confirmed", conditionStatus: "complete", limitations: "",
        conditionAssessment: { condition, grade, cgcGrade: grade, confidence: "high", coverage: { front: true, back: true, surface: true }, summary: "",
            findings: [{ area: "edges", detail: "Edge wear", photoIndices: [2], severity: "minor" },
                { area: "front", detail: "Clear front", photoIndices: [1], severity: "none-visible" },
                { area: "back", detail: "Back edge wear", photoIndices: [2], severity: "minor" }] },
        refreshedTerms: { price: details.price, shipping: 0, total: details.price, shippingDestination: "10001", checkedAt: at, availability: "ACTIVE" } } as ListingReview;
}
const card = { id: 3, name: "Mewtwo", number: "10", total_set_number: "102", rarity: "Holo Rare", set: { id: 1, name: "Base Set" }, prices: [{ variant: "Holofoil" }] };
const catalog: typeof resolvePkmnPricesCatalog = (query, signal) => resolvePkmnPricesCatalog(query, signal, { get: async path =>
    path.startsWith("/cards?") ? { data: [card], pagination: { total: 1, total_pages: 1 } } : path.startsWith("/sets/") ? { ...card.set, language: "English" } : card });

async function saved(rows: ListingDetails[], reviews: ListingReview[], { criteria = {}, evaluation = null as DealEvaluation | null, extra = {}, unread = [] as string[],
    entry = (result: ListingReview): ReviewEntry => ({ result }) } = {}) {
    const captured: AskSummary[] = [];
    await createAskSaver({ destination: () => "10001", now: () => new Date(at), ambiguous: () => new Set(), catalog,
        summary: async key => rows.find(row => row.id === key) ?? null, save: row => { captured.push(row); }, ...extra })(searchId, {
        criteria: parseCardSearch({ ...request, ...criteria }), evaluation, reviews: Object.fromEntries(reviews.map(row => [row.listingId, entry(row)])) },
        { totalFound: 240, searched: 60, verified: [], candidates: [...rows.map(row => row.id), ...unread].map(key => ({ id: key })) } as any);
    return captured;
}
const brief = (rows: AskSummary[]) => rows.map(row => [row.condition, row.lowest, row.middle, row.sellers]);

test("an edge finding alone cannot establish a two-sided condition for asking prices", async () => {
    const rows = [listing(1, 100), listing(2, 60)];
    const incomplete = review(rows[1]!);
    incomplete.conditionAssessment!.findings = incomplete.conditionAssessment!.findings.filter(f => f.area === "edges");
    assert.deepEqual(brief(await saved(rows, [review(rows[0]!), incomplete])), [["NM", 100, 100, 1]]);
});

test("a search with no picks still saves the day's asking prices from every copy it checked", async () => {
    const rows = [100, 110, 130].map((price, i) => listing(i + 1, price));
    const captured = await saved(rows, rows.map(row => review(row)), { unread: [id(8), id(9)] });
    assert.deepEqual(brief(captured), [["NM", 100, 110, 3]]);
    assert.deepEqual(captured[0]!.supply, { found: 240, loaded: 60, unchecked: 2 });
    assert.equal(captured[0]!.printing.catalogId, "pkmnprices-3");
    assert.doesNotMatch(JSON.stringify(captured), /fixture-|10001|https:|listingId|photos/);
    // A later search the same day takes the day's row; the next day and another condition get their own.
    const key = (change: Partial<AskSummary>) => askDayObservation({ ...captured[0]!, ...change }).key;
    assert.equal(key({ lowest: 107, asOf: "2026-11-27T23:00:00.000Z" }), key({}));
    assert.equal(new Set([key({}), key({ day: "2030-01-01" }), key({ condition: "LP" })]).size, 3);
    const stored = askDayObservation(captured[0]!);
    assert.deepEqual([stored.table, stored.seller, stored.item, stored.search], ["value_snapshots", undefined, undefined, undefined]);
});

test("copies outside the shopper's condition or price choice count; any other open question keeps a copy out", async () => {
    const rows = [40, 50, 200, 10].map((price, i) => listing(i + 1, price));
    const captured = await saved(rows, [review(rows[0]!, "lightly-played", [CONDITION_OUTSIDE_SEARCH]), review(rows[1]!),
        review(rows[2]!, "near-mint", [PRICE_OUTSIDE_SEARCH]), review(rows[3]!, "near-mint", ["The photos may show more than one card; they do not establish which copy is for sale."])],
        { criteria: { condition: "near-mint", maxPrice: 60 } });
    assert.deepEqual(brief(captured).sort(), [["LP", 40, 40, 1], ["NM", 50, 125, 2]]);
    // A price limit hides part of the market, so its row is marked and never replaces the full day's row.
    assert.deepEqual(captured[0]!.limits, { min: null, max: 60 });
    const { limits: _, ...full } = captured[0]!;
    assert.notEqual(askDayObservation(captured[0]!).key, askDayObservation(full).key);
});

test("Mint has a row of its own, and the last price check decides for the finalists", async () => {
    const rows = [75, 110, 120, 130].map((price, i) => listing(i + 1, price)), reviews = rows.map((row, i) => review(row, i === 3 ? "mint" : "near-mint"));
    const evaluation = {} as DealEvaluation;
    // The first copy's price had changed when it was read again; the second one's held.
    finalOffers.set(evaluation, { attempted: new Set([id(1), id(2)]), checked: new Map([[id(2), { details: rows[1]!, review: reviews[1]! }]]) });
    assert.deepEqual(brief(await saved(rows, reviews, { evaluation })), [["NM", 110, 120, 3], ["Mint", 130, 130, 1]]);
});

test("copies whose seller states another condition get a row of their own under our grade", async () => {
    const said = (index: number, price: number, cardCondition: string | null) => ({ ...listing(index, price), cardCondition });
    const rows = [said(1, 100, "Near mint or better"), said(2, 110, null), said(3, 60, "Lightly played (Excellent)"), said(4, 80, "Moderately played (Very good)"), said(5, 40, "Near mint or better")];
    const captured = await saved(rows, rows.map((row, i) => review(row, i === 4 ? "lightly-played" : "near-mint")));
    assert.deepEqual(captured.map(row => [row.kind, row.condition, row.lowest, row.sellers]),
        [["ask-day", "NM", 100, 2], ["differing-ask-day", "NM", 60, 2], ["differing-ask-day", "LP", 40, 1]]);
    assert.equal(new Set(captured.map(row => askDayObservation(row).key)).size, 3, "neither replaces the other");
});

test("a stand-in condition for photos that couldn't be graded is in neither row", async () => {
    const rows = [100, 60].map((price, i) => ({ ...listing(i + 1, price), cardCondition: "Near mint or better" }));
    const standIn = { ...review(rows[1]!, "moderately-played"), cautiousGrade: true } as ListingReview;
    const captured = await saved(rows, [review(rows[0]!), standIn]);
    assert.deepEqual(captured.map(row => [row.kind, row.condition, row.lowest, row.sellers]), [["ask-day", "NM", 100, 1]]);
    // Without the mark, the same copy would count.
    assert.equal((await saved(rows, [review(rows[0]!), { ...standIn, cautiousGrade: undefined }])).length, 2);
});

test("a changed or failed offer, a reused gallery, a slab search and an unsettled printing save nothing", async t => {
    const rows = [listing(1, 100)], reviews = [review(rows[0]!)];
    const none = async (options: Parameters<typeof saved>[2], from = rows) => assert.deepEqual(await saved(from, reviews, options), []);
    await none({}, [{ ...rows[0]!, price: 90 }]);
    await none({}, []);
    await none({ entry: result => ({ result, offerChecked: false }) });
    await none({ extra: { ambiguous: () => new Set([id(1)]) } });
    await none({ extra: { destination: () => null } });
    const warned = t.mock.method(console, "warn", () => {});
    await none({ extra: { catalog: async () => { throw new Error("The price service is resting."); } } });
    assert.deepEqual(warned.mock.calls.map(call => call.arguments[1]), [{ searchId, error: "The price service is resting." }]);
    await none({ criteria: { grader: "PSA", grade: "9" } });
    await none({ criteria: { finish: "any" } });
});
