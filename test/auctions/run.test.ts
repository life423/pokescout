import { test } from "node:test";
import assert from "node:assert/strict";
import { findAuctions, type AuctionDependencies } from "../../server/auctions/run.ts";
import { EbaySearchCapError } from "../../server/ebay/search-budget.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { CardValue } from "../../shared/market-value.ts";
import { FEATURES } from "../../shared/auctions/model.ts";
import type { AuctionEvent, AuctionRequest } from "../../shared/auctions/types.ts";
import type { AuctionSighting } from "../../server/auctions/snapshots.ts";
import { passesPhotoChecks } from "../../server/search/deal-evaluation.ts";
import { listingSourceFingerprint } from "../../server/search/listing-source.ts";

const NOW = new Date("2026-12-21T00:00:00.000Z");
const SEARCH = "0b0c7e8f-1d2e-4f3a-9b8c-7d6e5f4a3b2c";
const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const idOf = (n: number) => `v1|${100000000000 + n}|0`;

function details(n: number, hours: number, extra: Partial<ListingDetails> = {}): ListingDetails {
    return { id: idOf(n), title: `Dark Charizard 4/82 Team Rocket Holo ${n}`, url: `https://www.ebay.com/itm/${100000000000 + n}`,
        images: [`https://i.ebayimg.com/images/g/${n}/s-l1600.jpg`], price: 150, shipping: 4.99, buyingOption: "AUCTION", bestOffer: false,
        bids: 9, endTime: at(hours), auctionBids: { currentBid: 150, minimumBid: 152.5 }, availability: "ACTIVE",
        seller: { username: `seller${n}`, feedbackPercentage: 99.8, feedbackScore: 500 }, aspects: {}, conditionNotes: [], cardCondition: null,
        condition: "Ungraded", authenticityGuarantee: false, retrievedAt: NOW.toISOString(), shippingDestination: "78701", fromSearchSummary: true,
        ...extra } as unknown as ListingDetails;
}
function review(id: string, condition: "near-mint" | "lightly-played" = "near-mint", extra: Partial<ListingReview> = {}): ListingReview {
    return { listingId: id, checkedAt: NOW.toISOString(), verdict: "likely-match", summary: "", observations: [], warnings: [], photos: [{ index: 1, url: "https://i.ebayimg.com/images/g/x/s-l1600.jpg" }], limitations: "",
        identityStatus: "confirmed", identityTriage: "plausible",
        conditionAssessment: { condition, grade: 7, summary: "", confidence: "medium", coverage: { front: true, back: true, surface: true }, findings: [] },
        ...extra } as ListingReview;
}
const printing = { catalogId: "pkmnprices-12927", cardId: 12927, name: "Dark Charizard", number: "4/82", set: "Team Rocket", finish: "holo", edition: "unlimited", variant: "", image: null };
const value = { printing, target: { kind: "raw", condition: "any" }, estimate: { price: 300, salesUsed: 60, windowDays: 90 },
    conditions: [{ condition: "any", price: 300, estimated: false, salesUsed: 60 }, { condition: "NM", price: 318, estimated: false, salesUsed: 41, windowDays: 180 },
        { condition: "LP", price: 262, estimated: false, salesUsed: 12 }, { condition: "MP", price: null, estimated: false, salesUsed: 0 }] } as unknown as CardValue;
const request: AuctionRequest = { criteria: { name: "Dark Charizard", number: "4/82", set: "Team Rocket", finish: "holo", edition: "unlimited" }, catalogId: "pkmnprices-12927", windowHours: 10 };

function fakes(listings: ListingDetails[], overrides: Partial<AuctionDependencies> = {}) {
    const byId = new Map(listings.map(row => [row.id, row]));
    const calls = { browse: [] as URLSearchParams[], reviews: [] as string[], recorded: [] as AuctionSighting[], settled: [] as string[] };
    const deps: AuctionDependencies = {
        async browse(parameters) { calls.browse.push(parameters); return { itemSummaries: listings.map(row => ({ itemId: row.id, title: row.title, buyingOptions: ["AUCTION"], itemEndDate: row.endTime! })) }; },
        async remember() {}, async summary(id) { return byId.get(id) ?? null; }, async details(id) { return byId.get(id)!; },
        async review(input) { calls.reviews.push(`${input.mode}:${input.listingId}`); return review(input.listingId, input.listingId === idOf(2) ? "lightly-played" : "near-mint"); },
        passes: () => true, async value() { return value; }, now: () => NOW,
        snapshots: { async record(catalogId, sightings) { calls.recorded.push(...sightings); }, async settle(catalogId) { calls.settled.push(catalogId); return 0; } },
        async learned() { return null; }, async strongGrade() { return null; },
        ...overrides,
    };
    return { deps, calls };
}
async function run(deps: AuctionDependencies, input = request) {
    const events: AuctionEvent[] = [];
    await findAuctions(input, SEARCH, event => events.push(event), new AbortController().signal, deps);
    return events;
}
const auctions = (events: AuctionEvent[]) => events.flatMap(event => event.type === "auction" ? [event.auction] : []);
const last = (events: AuctionEvent[]) => events.at(-1)!;

test("auctions that pass the photo checks come back with a prediction from their condition's recent sales", async () => {
    const { deps, calls } = fakes([details(1, 0.6), details(2, 2.2, { shipping: null })]);
    const events = await run(deps);
    assert.deepEqual(events[0], { type: "started", searchId: SEARCH, found: 2, at: NOW.toISOString() });
    assert.deepEqual(events[1], { type: "market", market: { label: "Near Mint", price: 318, salesUsed: 41, windowDays: 180, others: [{ label: "Lightly Played", price: 262 }] } });
    const shown = auctions(events).sort((a, b) => a.endTime.localeCompare(b.endTime));
    assert.equal(shown.length, 2);
    assert.deepEqual({ grade: shown[0]!.grade, predicted: shown[0]!.predicted, nextBid: shown[0]!.nextBid, aboveUsual: shown[0]!.aboveUsual }, { grade: "NM", predicted: 289, nextBid: 152.5, aboveUsual: false });
    assert.deepEqual({ grade: shown[1]!.grade, predicted: shown[1]!.predicted, shipping: shown[1]!.shipping }, { grade: "LP", predicted: 238, shipping: null });
    assert.deepEqual(last(events), { type: "done", shown: 2, checked: 2, nextEndTime: null, stopped: null });
    // Raw copies get the first look, then the full-photo condition check.
    assert.deepEqual(calls.reviews.sort(), [`deep:${idOf(1)}`, `deep:${idOf(2)}`, `initial:${idOf(1)}`, `initial:${idOf(2)}`]);
    assert.equal(calls.browse.length, 1);
});

test("copies that fail the photo or seller checks are left out, never shown with a warning", async () => {
    const { deps, calls } = fakes([details(1, 1), details(2, 2), details(3, 3)], {
        async review(input) {
            calls.reviews.push(`${input.mode}:${input.listingId}`);
            return input.listingId === idOf(3) ? review(input.listingId, "near-mint", { identityTriage: "rejected" }) : review(input.listingId);
        },
        passes: (row) => row.id !== idOf(2),
    });
    const events = await run(deps);
    assert.deepEqual(auctions(events).map(row => row.id), [idOf(1)]);
    assert.ok(!calls.reviews.includes(`deep:${idOf(3)}`), "a rejected first look gets no full check");
});

test("Buy It Now listings get no paid check; titles naming another card or language wait behind likely ones", async () => {
    const { deps, calls } = fakes([details(1, 1, { title: "Blastoise 2/102 Base Set" }), details(2, 1, { title: "Dark Charizard 4/82 Japanese" }),
        details(3, 1, { buyingOption: "FIXED_PRICE" } as Partial<ListingDetails>), details(4, 1)]);
    const events = await run(deps);
    assert.deepEqual(events[0], { type: "started", searchId: SEARCH, found: 3, at: NOW.toISOString() });
    assert.equal(calls.reviews.filter(call => call.startsWith("initial"))[0], `initial:${idOf(4)}`);
    assert.ok(!calls.reviews.some(call => call.endsWith(idOf(3))));
});

test("slabs are priced from the grade's sales and need no condition check", async () => {
    const graded = { ...value, target: { kind: "graded", grader: "PSA", grade: "8", qualifier: null }, estimate: { price: 540, salesUsed: 20, windowDays: 90 }, conditions: [] } as unknown as CardValue;
    const { deps, calls } = fakes([details(1, 3, { title: "PSA 8 Dark Charizard 4/82 Team Rocket", auctionBids: { currentBid: 260, minimumBid: null }, bids: 6 })], {
        async review(input) { calls.reviews.push(`${input.mode}:${input.listingId}`); return review(input.listingId, "near-mint", { slabLabel: { grader: "PSA", grade: "8", photoIndex: 1, finish: "holo", edition: "unlimited" } }); },
        async value() { return graded; },
    });
    const events = await run(deps, { ...request, criteria: { ...request.criteria, grader: "PSA", grade: "8" } });
    const [card] = auctions(events);
    assert.deepEqual({ grade: card!.grade, predicted: card!.predicted, nextBid: card!.nextBid }, { grade: "PSA 8", predicted: 491, nextBid: 265 });
    assert.deepEqual(calls.reviews, [`initial:${idOf(1)}`]);
    assert.equal((events[1] as Extract<AuctionEvent, { type: "market" }>).market!.label, "PSA 8");
});

test("without recent sales the auction still shows, with no prediction", async () => {
    const { deps } = fakes([details(1, 1)], { async value() { return null; } });
    const events = await run(deps);
    assert.equal(auctions(events)[0]!.predicted, null);
    assert.deepEqual(events[1], { type: "market", market: null });
});

test("a failed price lookup only leaves predictions out", async () => {
    const { deps } = fakes([details(1, 1)], { async value() { throw new Error("provider down"); } });
    const events = await run(deps);
    assert.equal(auctions(events).length, 1);
});

test("nothing ending in the window: one more call says when the next one ends", async () => {
    let call = 0;
    // Sooner auctions for another card, another language and a listing that only mentions the card are not announced.
    const later = [details(6, 11, { title: "Dark Charizard 21/82 Team Rocket" }), details(7, 12, { title: "Dark Charizard 4/82 Japanese" }),
        details(8, 13, { title: "Dark Charizard 4/82 Topps sticker" }), details(9, 14.25)];
    const { deps, calls } = fakes([], {
        async browse(parameters) {
            calls.browse.push(parameters);
            return { itemSummaries: call++ === 0 ? [] : later.map(row => ({ itemId: row.id, title: row.title, buyingOptions: ["AUCTION"], itemEndDate: row.endTime! })) };
        },
        async summary(id) { return later.find(row => row.id === id) ?? null; },
    });
    const events = await run(deps);
    assert.deepEqual(last(events), { type: "done", shown: 0, checked: 0, nextEndTime: at(14.25), stopped: null });
    assert.equal(calls.browse.length, 2);
});

test("the search's eBay cap stops the checks and keeps what already passed", async () => {
    const { deps } = fakes([details(1, 1), details(2, 2), details(3, 3), details(4, 4), details(5, 5)], {
        async review(input) { if (input.listingId !== idOf(1)) throw new EbaySearchCapError(); return review(input.listingId); },
    });
    const events = await run(deps);
    assert.deepEqual(auctions(events).map(row => row.id), [idOf(1)]);
    assert.equal((last(events) as Extract<AuctionEvent, { type: "done" }>).stopped, "ebay-limit");
});

test("eBay failing on the first page is reported plainly", async () => {
    const { deps } = fakes([], { async browse() { throw new EbaySearchCapError(); } });
    const events = await run(deps);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.type, "error");
});

test("at most 16 auctions are photo-checked, the soonest ones", async () => {
    const rows = Array.from({ length: 30 }, (_, i) => details(i + 1, 9.5 - i * 0.25));
    const { deps, calls } = fakes(rows);
    const events = await run(deps);
    assert.deepEqual(events[0], { type: "started", searchId: SEARCH, found: 16, at: NOW.toISOString() });
    const checked = new Set(calls.reviews.map(call => call.split(":").slice(1).join(":")));
    assert.ok(checked.has(idOf(30)) && !checked.has(idOf(1)), "the soonest-ending auctions are the ones checked");
});

test("each shown auction carries its likely range, and the search logs its predictions without listing fields", async () => {
    const { deps, calls } = fakes([details(1, 0.6), details(2, 2.2)]);
    const events = await run(deps);
    const shown = auctions(events).sort((a, b) => a.endTime.localeCompare(b.endTime));
    // NM: usual 318 × 0.91 = 289.38; raw band 0.70 to 1.16.
    assert.deepEqual(shown[0]!.range, { low: 203, high: 336 });
    assert.ok(!("soldValue" in shown[0]!), "the page gets no extra field");
    assert.deepEqual(calls.settled, ["pkmnprices-12927"]);
    assert.deepEqual(calls.recorded.sort((a, b) => a.itemId.localeCompare(b.itemId)), [
        { itemId: "100000000001", scope: "NM", grade: "NM", endTime: at(0.6), soldValue: 318, predicted: 289, range: { low: 203, high: 336 }, aboveUsual: false,
            method: "factor-0.91", features: null },
        { itemId: "100000000002", scope: "LP", grade: "LP", endTime: at(2.2), soldValue: 262, predicted: 238, range: { low: 167, high: 277 }, aboveUsual: false,
            method: "factor-0.91", features: null },
    ]);
});

test("a snapshot log failure never stops or changes a search", async () => {
    const { deps } = fakes([details(1, 0.6)], { snapshots: { async record() { throw new Error("disk full"); }, async settle() { throw new Error("disk full"); } } });
    const events = await run(deps);
    assert.equal(auctions(events).length, 1);
    assert.deepEqual(last(events), { type: "done", shown: 1, checked: 1, nextEndTime: null, stopped: null });
});

test("when the learned model is on, it sets the prediction and range from our sales history, and the log says so", async () => {
    // A model that says: auctions end at the usual price, ±10% (only the intercept matters).
    const line = (shift: number) => [shift, 0, 0, 0, 0, 0, 0, 0, 0];
    const model = { p25: line(Math.log(0.9)), p50: line(0), p75: line(Math.log(1.1)) };
    const history = Array.from({ length: 6 }, (_, i) => ({ id: i, price: 318, soldOn: `2026-12-${String(10 + i).padStart(2, "0")}`, saleType: i % 2 ? "auction" : "fixed_price", graph: true, condition: "NM" }));
    const withSales = { ...value, checkedAt: NOW.toISOString(), sales: [...history,
        { ...history[0], id: 7, soldOn: "2026-12-21" }, { ...history[1], id: 8, condition: "LP" }] } as unknown as CardValue;
    const quotes: any[] = [];
    const { deps, calls } = fakes([details(1, 0.6)], { async learned() { return model; }, async value() { return withSales; },
        saveQuotes: project => quotes.push(...project()) });
    const [shown] = auctions(await run(deps));
    // 318 × 0.91 = 289.38 → 289, range 260 to 318.
    assert.deepEqual({ predicted: shown!.predicted, range: shown!.range }, { predicted: 289, range: { low: 260, high: 318 } });
    assert.equal(calls.recorded[0]!.method, "history-v1");
    assert.equal(calls.recorded[0]!.features!.length, FEATURES.length);
    await new Promise(setImmediate);
    const { forecast } = quotes.find(row => row.data.role === "worth").data;
    assert.deepEqual([forecast.method, forecast.worth, forecast.price, forecast.featureSaleIds],
        ["history-v1", 318, 289, [0, 1, 2, 3, 4, 5]]);
});

test("eBay's next bid never moves the prediction; a bid already past it is only flagged", async () => {
    const { deps } = fakes([details(1, 0.6, { auctionBids: { currentBid: 400, minimumBid: 405 }, price: 400 })]);
    const [shown] = auctions(await run(deps));
    assert.deepEqual({ predicted: shown!.predicted, range: shown!.range, aboveUsual: shown!.aboveUsual, nextBid: shown!.nextBid },
        { predicted: 289, range: { low: 203, high: 336 }, aboveUsual: true, nextBid: 405 });
});

test("a learned model that fails to load leaves the plain prediction", async () => {
    const { deps } = fakes([details(1, 0.6)], { async learned() { throw new Error("storage down"); } });
    const [shown] = auctions(await run(deps));
    assert.equal(shown!.predicted, 289);
});

test("checking more goes past the auctions already checked, and says how many are still left", async () => {
    const rows = Array.from({ length: 40 }, (_, i) => details(i + 1, 0.2 * (i + 1)));
    const coverage = (events: AuctionEvent[]) => events.find(event => event.type === "coverage") as Extract<AuctionEvent, { type: "coverage" }>;
    const seen: string[] = [];
    for (const [size, left] of [[16, 24], [16, 8], [8, 0]] as const) {
        const { deps, calls } = fakes(rows);
        const events = await run(deps, { ...request, skip: [...seen] });
        assert.deepEqual([coverage(events).checked.length, coverage(events).left], [size, left]);
        assert.deepEqual(coverage(events).checked, rows.slice(seen.length, seen.length + size).map(row => row.id), "the next ones, soonest first");
        assert.ok(!calls.reviews.some(call => seen.some(id => call.endsWith(id))), "nothing is checked twice");
        assert.equal(calls.browse.length, 1);
        seen.push(...coverage(events).checked);
    }
    // Everything was checked: no extra call to look for the next auction.
    const { deps, calls } = fakes(rows);
    const events = await run(deps, { ...request, skip: seen });
    assert.deepEqual([coverage(events), calls.browse.length, calls.reviews.length], [{ type: "coverage", checked: [], left: 0 }, 1, 0]);
});

test("a search cut short counts what it never got to as left", async () => {
    const { deps } = fakes(Array.from({ length: 20 }, (_, i) => details(i + 1, 0.2 * (i + 1))), { async review() { throw new EbaySearchCapError(); } });
    const events = await run(deps);
    const coverage = events.find(event => event.type === "coverage") as Extract<AuctionEvent, { type: "coverage" }>;
    assert.equal(coverage.checked.length + coverage.left, 20);
    assert.equal((last(events) as Extract<AuctionEvent, { type: "done" }>).stopped, "ebay-limit");
});

test("a check that failed is still left to do, so the next search takes it up again", async () => {
    const rows = [details(1, 1), details(2, 2)];
    const { deps } = fakes(rows, { async review(input) { if (input.listingId === idOf(1)) throw new Error("photo timeout"); return review(input.listingId); } });
    const events = await run(deps);
    assert.deepEqual(events.find(event => event.type === "coverage"), { type: "coverage", checked: [idOf(2)], left: 1 });
    const again = await run(fakes(rows).deps, { ...request, skip: [idOf(2)] });
    assert.deepEqual(auctions(again).map(row => row.id), [idOf(1)]);
});

test("checking more sends today's bids for the auctions already on the page", async () => {
    const { deps, calls } = fakes([details(1, 1, { bids: 12, auctionBids: { currentBid: 201, minimumBid: 203.5 } as never }), details(2, 2)]);
    const events = await run(deps, { ...request, skip: [idOf(1)] });
    assert.deepEqual(events.find(event => event.type === "bids"), { type: "bids", bids: [{ id: idOf(1), endTime: at(1), currentBid: 201, bids: 12, nextBid: 203.5,
        quoteAt: NOW.toISOString(), bidCountKnown: true, hasCurrentBid: true, nextSource: "listing" }] });
    assert.equal(calls.browse.length, 1);
    assert.ok(!calls.reviews.some(call => call.endsWith(idOf(1))));
    assert.ok(!(await run(fakes([details(1, 1)]).deps)).some(event => event.type === "bids"), "a first search has none to send");
});

const lpSearch: AuctionRequest = { ...request, criteria: { ...request.criteria, condition: "lightly-played-or-better" } };
const worn = { ...value, conditions: [...value.conditions.filter(row => row.condition !== "MP"), { condition: "MP", price: 200, estimated: false, salesUsed: 9 }] } as unknown as CardValue;
const mp = (id: string) => review(id, "near-mint", { conditionAssessment: { condition: "moderately-played", grade: 4, summary: "", confidence: "medium", coverage: { front: true, back: true, surface: true }, findings: [] } } as Partial<ListingReview>);
const byCondition: AuctionDependencies["passes"] = (_details, look, criteria) =>
    criteria.condition === "lightly-played-or-better" ? look.conditionAssessment!.condition !== "moderately-played" : look.conditionAssessment!.condition === criteria.condition;

test("a cheap copy one condition lower is listed apart and isn't counted as a match; a dear one is left out", async () => {
    const { deps } = fakes([details(1, 1), details(2, 2, { price: 240, auctionBids: { currentBid: 240, minimumBid: 245 } })], {
        async value() { return worn; }, async review(input) { return mp(input.listingId); }, passes: byCondition,
    });
    const events = await run(deps, lpSearch);
    assert.deepEqual(auctions(events).map(card => [card.id, card.grade, card.oneLower, card.worth]), [[idOf(1), "MP", true, 200]]);
    assert.equal((last(events) as Extract<AuctionEvent, { type: "done" }>).shown, 0);
});

test("a stronger grade can move a copy from one condition lower up into the matches", async () => {
    const { deps } = fakes([details(1, 1)], { async value() { return worn; }, async review(input) { return mp(input.listingId); }, passes: byCondition,
        async strongGrade(look) { return review(look.listingId, "lightly-played", { strongGrade: true }); } });
    const cards = auctions(await run(deps, lpSearch));
    assert.deepEqual(cards.map(card => [card.grade, !!card.oneLower]), [["MP", true], ["LP", false]]);
});

test("the stronger grade goes to the copies that could lead before the ones too dear to matter", async () => {
    const graded: string[] = [];
    const dear = { price: 500, auctionBids: { currentBid: 500, minimumBid: 505 } };
    const { deps } = fakes([details(1, 1, dear), details(2, 2)], { async strongGrade(look) { graded.push(look.listingId); return null; } });
    await run(deps);
    assert.deepEqual(graded, [idOf(2), idOf(1)]);
});

const sold = { ...worn, checkedAt: NOW.toISOString(), sales: [1, 2, 3].map(id => ({ id, price: 190 + id, soldOn: "2026-12-1" + id, saleType: "auction", condition: "MP", graph: true })) } as unknown as CardValue;
/** A review complete enough for the real photo checks. */
const full = (id: string, extra: Partial<ListingReview> = {}) => ({ ...mp(id), mode: "deep", reviewStage: "condition", conditionStatus: "complete", analysisOutcome: "assessed",
    eligibleForComparison: true, reviewStatus: "complete", printingStatus: "supported", unresolvedFields: [], sourceFingerprint: "x", reviewedPhotoCount: 2, photos: [{ index: 1, url: "front.jpg" }, { index: 2, url: "back.jpg" }],
    printingAssessment: { release: "original-team-rocket", edition: "unlimited", confidence: "high", observations: [{ feature: "variant-stamp", value: "absent", evidence: "Clear", photoIndices: [1] }] },
    conditionAssessment: { ...mp(id).conditionAssessment!, findings: [{ area: "corners", severity: "minor", detail: "Wear.", photoIndices: [1] }, { area: "front", severity: "none-visible", photoIndices: [1], detail: "Front visible." }, { area: "back", severity: "none-visible", photoIndices: [2], detail: "Back visible." }] }, ...extra }) as ListingReview;

test("only auctions with usable seller backs reach final results or strong grading", async () => {
    const cases = ["front only", "blur", "stock", "duplicate front", "worn", "clear", "front thumbnail"];
    const rows = cases.map((name, i) => {
        const row = details(i + 1, 1, { aspects: { "Card Name": "Dark Charizard", Language: "English", Set: "Team Rocket", Finish: "Holo", Features: "Unlimited", "Card Number": "4/82" } });
        if (name !== "front only") row.images.push(name === "duplicate front" ? row.images[0]! :
            name === "front thumbnail" ? row.images[0]!.replace("1600.jpg", "225.webp") : `https://i.ebayimg.com/images/g/back${i}/s-l1600.jpg`);
        return row;
    });
    const graded: string[] = [];
    const { deps } = fakes(rows, { passes: passesPhotoChecks, async value() { return sold; },
        async strongGrade(r) { graded.push(r.listingId); return null; },
        async review(input) {
            const i = rows.findIndex(row => row.id === input.listingId), row = rows[i]!, name = cases[i];
            const r = full(row.id, { sourceFingerprint: listingSourceFingerprint(row), reviewedPhotoCount: row.images.length,
                photos: row.images.map((url, index) => ({ url, index: index + 1 })) });
            r.conditionAssessment!.findings = [
                { area: "front", severity: "none-visible", photoIndices: [1], detail: "Front visible." },
                { area: "corners", severity: "minor", photoIndices: [1], detail: "Corner wear." },
            ];
            if (name !== "front only") r.conditionAssessment!.findings.push({ area: "back", photoIndices: [2],
                severity: name === "blur" ? "unassessable" : name === "worn" ? "moderate" : "none-visible", detail: name! });
            if (name === "stock") r.conditionConcerns = [{ kind: "stock-photo", photoIndices: [2], evidence: "Catalog back." }];
            return r;
        } });
    const events = await run(deps, lpSearch);
    assert.deepEqual(auctions(events).map(row => row.id).sort(), [idOf(5), idOf(6)]);
    assert.deepEqual(graded.filter(id => ![idOf(5), idOf(6)].includes(id)), []);
});

test("the real photo checks guard the lower list, and it keeps its forecast record", async () => {
    const cases: [string, Partial<ListingDetails>, Partial<ListingReview>, number][] = [
        ["sound", {}, {}, 1], ["seller names damage", { conditionNotes: ["Water damage on the back"] }, {}, 0],
        ["another printing", {}, { identityStatus: "conflicting", verdict: "conflicting-evidence" }, 0],
        ["low feedback", { seller: { username: "s", feedbackPercentage: 80, feedbackScore: 500 } }, {}, 0]];
    for (const [name, listing, look, listed] of cases) {
        const rows: any[] = [], row = details(1, 1, { aspects: { "Card Name": "Dark Charizard", Language: "English", Set: "Team Rocket", Finish: "Holo", Features: "Unlimited", "Card Number": "4/82" }, ...listing } as Partial<ListingDetails>);
        const { deps } = fakes([row], { async value() { return sold; }, async review(input) { return full(input.listingId, { sourceFingerprint: listingSourceFingerprint(row), ...look }); },
            passes: passesPhotoChecks, async learned() { const line = [0, 0, 0, 0, 0, 0, 0, 0, 0]; return { p25: line, p50: line, p75: line }; },
            saveQuotes: project => rows.push(...project()) });
        const cards = auctions(await run(deps, lpSearch));
        assert.equal(cards.filter(card => card.oneLower).length, listed, name);
        assert.equal(cards.filter(card => !card.oneLower).length, 0, name);
        await new Promise(resolve => setImmediate(resolve));
        // The forecast record still names the sales it was built from after the card is marked.
        if (listed) assert.ok(rows.find(entry => entry.data.role === "worth").data.forecast.featureDay, "the learned forecast's sales stay on record");
    }
});
