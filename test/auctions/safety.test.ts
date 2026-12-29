import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import { valueCard } from "../../server/value/service.ts";
import { passesPhotoChecks } from "../../server/search/deal-evaluation.ts";
import { createStrongGrader } from "../../server/search/strong-grade.ts";
import { listingSourceFingerprint } from "../../server/search/listing-source.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { findAuctions, type AuctionDependencies } from "../../server/auctions/run.ts";
import { createAiSpendingGuard, reserveRawRequestUsd, AiSpendingError, SearchCostLimitError } from "../../server/ai/spending.ts";
import { getBudgetContext as aiBudgetContext, withAiUsageContext } from "../../server/ai/usage-context.ts";
import { getProviderContext, getBudgetContext } from "../../server/lib/provider-context.ts";
import { reservePriceRequest, PriceResearchBudgetError } from "../../server/pricing/research-budget.ts";
import { createSearchBrowseBudget, EBAY_SEARCH_CALL_CAP } from "../../server/ebay/search-budget.ts";
import { EbayError, EbayAuthenticationError } from "../../server/ebay/api.ts";
import { StorageUnavailableError } from "../../server/storage/config.ts";
import { SpendingLeaseError } from "../../server/lib/spending-lease.ts";
import { sellerDisclosesCardInk } from "../../server/ebay/card-damage.ts";
import { DELIVERY_UNKNOWN } from "../../shared/deals.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { CardValue } from "../../shared/market-value.ts";
import type { AuctionEvent, AuctionRequest } from "../../shared/auctions/types.ts";

// Offline regressions for the four auction safety fixes (Dec 21 review): one spending scope
// with the search, seller notes before a raw copy is shown, the catalog ID bound to the exact
// printing, and a stop on run-wide failures. Synthetic data only.

const NOW = new Date("2026-12-21T00:00:00.000Z");
const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const idOf = (n: number) => `v1|${200000000000 + n}|0`;
const photo = (n: number) => `https://i.ebayimg.com/images/g/a${n}/s-l1600.jpg`;

function details(n: number, extra: Partial<ListingDetails> = {}): ListingDetails {
    return { id: idOf(n), title: `Dark Charizard 4/82 Team Rocket Holo ${n}`, url: `https://www.ebay.com/itm/${200000000000 + n}`,
        images: [photo(n)], price: 150, shipping: 4.99, buyingOption: "AUCTION", bestOffer: false, bids: 9, endTime: at(1 + n / 10),
        auctionBids: { currentBid: 150, minimumBid: 152.5 }, availability: "ACTIVE", seller: { username: `seller${n}`, feedbackPercentage: 99.8, feedbackScore: 500 },
        aspects: {}, conditionNotes: [], cardCondition: null, condition: "Ungraded", authenticityGuarantee: false, retrievedAt: NOW.toISOString(),
        shippingDestination: "78701", fromSearchSummary: true, ...extra } as unknown as ListingDetails;
}
function review(id: string, extra: Partial<ListingReview> = {}): ListingReview {
    return { listingId: id, checkedAt: NOW.toISOString(), verdict: "likely-match", summary: "", observations: [], warnings: [], photos: [{ index: 1, url: "https://i.ebayimg.com/images/g/x/s-l1600.jpg", observations: [] }], limitations: "",
        identityStatus: "confirmed", identityTriage: "plausible",
        conditionAssessment: { condition: "near-mint", grade: 7, summary: "", confidence: "medium", coverage: { front: true, back: true, surface: true }, findings: [] },
        ...extra } as unknown as ListingReview;
}
const printing = { catalogId: "pkmnprices-12927", cardId: 12927, name: "Dark Charizard", number: "4/82", set: "Team Rocket", finish: "holo", edition: "unlimited", variant: "", image: null };
const value = (extra: Partial<CardValue["printing"]> = {}) => ({ printing: { ...printing, ...extra }, target: { kind: "raw", condition: "any" },
    estimate: { price: 300, salesUsed: 60, windowDays: 90 }, conditions: [{ condition: "NM", price: 318, estimated: false, salesUsed: 41 }] }) as unknown as CardValue;
const request: AuctionRequest = { criteria: { name: "Dark Charizard", number: "4/82", set: "Team Rocket", finish: "holo", edition: "unlimited" }, catalogId: "pkmnprices-12927", windowHours: 10 };

function fakes(rows: ListingDetails[], overrides: Partial<AuctionDependencies> = {}, full = new Map<string, ListingDetails>()) {
    const byId = new Map(rows.map(row => [row.id, row]));
    const calls = { reviews: [] as string[], details: [] as string[] };
    const deps: AuctionDependencies = {
        async browse() { return { itemSummaries: rows.map(row => ({ itemId: row.id, title: row.title, buyingOptions: ["AUCTION"], itemEndDate: row.endTime! })) }; },
        async remember() {}, async summary(id) { return byId.get(id) ?? null; },
        async details(id) { calls.details.push(id); return full.get(id) ?? { ...byId.get(id)!, fromSearchSummary: false }; },
        async review(input) { calls.reviews.push(`${input.mode}:${input.listingId}`); return review(input.listingId); },
        snapshots: undefined, async learned() { return null; }, async strongGrade() { return null; }, passes: () => true, async value() { return value(); }, now: () => NOW, ...overrides,
    };
    return { deps, calls };
}
async function run(deps: AuctionDependencies, input = request, searchId = randomUUID()) {
    const events: AuctionEvent[] = [];
    await findAuctions(input, searchId, event => events.push(event), new AbortController().signal, deps);
    return events;
}
const shown = (events: AuctionEvent[]) => events.flatMap(event => event.type === "auction" ? [event.auction] : []);
const done = (events: AuctionEvent[]) => events.find(event => event.type === "done") as Extract<AuctionEvent, { type: "done" }> | undefined;

// 1. One spending scope.
test("[critical:auction-ai] Value's title reads share the search's 25-cent ledger: from 24 cents spent, reads stop before 25 cents", async () => {
    const guard = createAiSpendingGuard({ directory: path.join(isolatedDataDir, randomUUID()), holdWaitMs: 0 });
    await guard.configure({ paused: false, perSearchCapUsd: 3 });
    const searchId = randomUUID();
    process.env.POKESCOUT_AI_TIER = "standard";
    // Earlier work of this search: 24 cents held on its raw ledger entry.
    const seed = (max: number) => ({ model: "gpt-6-luna", service_tier: "default", max_output_tokens: max });
    let tokens = 1;
    for (let low = 1, high = 100_000_000; low <= high;) {
        const mid = Math.floor((low + high) / 2);
        if (reserveRawRequestUsd(seed(mid), 1000, "standard") <= 0.24) { tokens = mid; low = mid + 1; } else high = mid - 1;
    }
    await guard.reserve(seed(tokens), { searchId, rawSearch: true }, "compare", undefined, 1000);
    const before = (await guard.summary(searchId)).committedUsd;
    assert.ok(before >= 0.239 && before <= 0.24, String(before));
    let reads = 0, refused: unknown = null, scope: unknown = null;
    const { deps, calls } = fakes([details(1)], {
        async value() {
            scope = { ai: aiBudgetContext(), provider: getProviderContext() };
            // Sale-title reads (3,000 output tokens each, as in ai/text.ts) until the ledger refuses one.
            try { for (let i = 0; i < 50; i++) { await guard.reserve(seed(3000), aiBudgetContext(), "titles", undefined, 1000); reads++; } }
            catch (error) { refused = error; throw error; }
            return value();
        },
    });
    const events = await run(deps, request, searchId);
    delete process.env.POKESCOUT_AI_TIER;
    assert.deepEqual((scope as { ai: unknown }).ai, { searchId, listingId: undefined, rawSearch: true }, "title reads are charged to this search, as a raw search");
    assert.equal((scope as { provider: { creditCap?: number } }).provider.creditCap, 121);
    assert.ok(refused instanceof AiSpendingError && refused.code === "AI_BUDGET", "the read that would pass 25 cents is refused");
    const after = (await guard.summary(searchId)).committedUsd;
    assert.ok(reads > 0 && after <= 0.25 && after > before, `${reads} reads took the search from $${before} to $${after}`);
    assert.equal(done(events)?.stopped, "spending-limit");
    assert.deepEqual(calls.reviews, [], "no photo check starts once the search's AI budget is used up");
});

test("[critical:auction-ai] a graded auction search has the same limits: photo checks stop at 20 cents and the search at 25 cents", async () => {
    const guard = createAiSpendingGuard({ directory: path.join(isolatedDataDir, randomUUID()), holdWaitMs: 0 });
    // A $5 configured cap: without the raw limits a graded search could spend up to it.
    await guard.configure({ paused: false, perSearchCapUsd: 5 });
    process.env.POKESCOUT_AI_TIER = "standard";
    const searchId = randomUUID();
    const graded: AuctionRequest = { ...request, criteria: { ...request.criteria, grader: "PSA", grade: "9" } };
    const body = { model: "gpt-6-luna", service_tier: "default", max_output_tokens: 20_000 };
    let refused: unknown = null;
    const contexts: unknown[] = [];
    const { deps } = fakes([details(1), details(2), details(3)], {
        async value() { return null; },
        async review(input) {
            // As listing-review.ts does: it opens its own context, graded searches with rawSearch false.
            return withAiUsageContext({ searchId: input.searchId, listingId: input.listingId, rawSearch: false }, async () => {
                contexts.push(aiBudgetContext());
                try { for (let i = 0; i < 200; i++) await guard.reserve(body, aiBudgetContext(), "review", undefined, 1000); }
                catch (error) { refused = error; throw error; }
                return review(input.listingId);
            });
        },
    });
    const events = await run(deps, graded, searchId);
    delete process.env.POKESCOUT_AI_TIER;
    assert.ok(contexts.length > 0 && contexts.every(context => (context as { rawSearch?: boolean }).rawSearch === true), "every photo check is charged as a raw-limited search");
    assert.ok(refused instanceof AiSpendingError && refused.code === "AI_BUDGET", "the check that would pass 20 cents is refused");
    const spent = (await guard.summary(searchId)).committedUsd;
    assert.ok(spent > 0 && spent <= 0.20, `graded auction photo checks committed ${spent} dollars`);
    assert.equal((await guard.summary(searchId)).capUsd, 0.25);
    assert.equal(done(events)?.stopped, "spending-limit");
});

test("[critical:auction-credits] Value spends at most 121 PKMNPrices credits under the search: credit 122 is refused, auctions still show", async t => {
    // Reservations only; nothing is sent. A placeholder key selects the local credit ledger.
    const prior = process.env.PKMNPRICES_API_KEY;
    t.after(() => { if (prior === undefined) delete process.env.PKMNPRICES_API_KEY; else process.env.PKMNPRICES_API_KEY = prior; });
    process.env.PKMNPRICES_API_KEY = "offline-test-placeholder";
    const { recordProviderUsage } = await import("../../server/lib/provider-usage.ts");
    await recordProviderUsage("PKMNPRICES", process.env.PKMNPRICES_API_KEY, {
        limit: 500, remaining: 500, observedAt: new Date().toISOString(), resetsAt: new Date(Date.now()+3600000).toISOString()
    });
    const searchId = randomUUID();
    let granted = 0, refusal: unknown = null;
    const { deps } = fakes([details(1)], {
        async value() {
            assert.equal(getBudgetContext().searchId, searchId);
            try { for (let i = 0; i < 122; i++) { await reservePriceRequest("/cards/12927"); granted++; } }
            catch (error) { refusal = error; throw error; }
            return value();
        },
    });
    const events = await run(deps, request, searchId);
    assert.equal(granted, 121);
    assert.ok(refusal instanceof PriceResearchBudgetError && refusal.reason === "LIMIT");
    assert.equal(shown(events).length, 1, "a capped price lookup only leaves the predictions out");
    assert.equal(shown(events)[0]!.predicted, null);
    assert.equal(done(events)?.stopped, null);
});

test("[critical:auction-ebay] the 31st eBay call is never sent; the checks stop and keep what passed", async () => {
    const budget = createSearchBrowseBudget({ directory: path.join(isolatedDataDir, randomUUID()) });
    const searchId = randomUUID();
    let sent = 0, startedAfterCap = 0, capped = false;
    const call = async () => { await budget.reserve(getBudgetContext().searchId, async () => {}); sent++; };
    const rows = Array.from({ length: 16 }, (_, i) => details(i + 1));
    const { deps } = fakes(rows, {
        async browse() { await call(); return { itemSummaries: rows.map(row => ({ itemId: row.id, title: row.title, buyingOptions: ["AUCTION"], itemEndDate: row.endTime! })) }; },
        async review(input) {
            if (capped) startedAfterCap++;
            try { await call(); await call(); } catch (error) { capped = true; throw error; }
            return review(input.listingId);
        },
        async details(id) { await call(); return { ...rows.find(row => row.id === id)!, fromSearchSummary: false }; },
    });
    const events = await run(deps, request, searchId);
    assert.equal(sent, EBAY_SEARCH_CALL_CAP);
    assert.equal((await budget.status(searchId))!.used, EBAY_SEARCH_CALL_CAP);
    assert.equal(done(events)?.stopped, "ebay-limit");
    assert.ok(startedAfterCap <= 3, `only checks already running may finish (${startedAfterCap} started after the cap)`);
});

// 2. Seller notes.
test("[critical:auction-notes] a raw copy is shown only after its full listing is read: a seller-disclosed ink mark keeps it out", async () => {
    assert.ok(sellerDisclosesCardInk(["Small ink mark on the back."]));
    const full = new Map([[idOf(1), details(1, { conditionNotes: ["Small ink mark on the back."], fromSearchSummary: false })], [idOf(2), details(2, { fromSearchSummary: false })]]);
    const seen: ListingDetails[] = [];
    const { deps, calls } = fakes([details(1), details(2)], { passes: (row) => { seen.push(row); return !sellerDisclosesCardInk(row.conditionNotes); } }, full);
    const events = await run(deps);
    assert.deepEqual(shown(events).map(row => row.id), [idOf(2)]);
    assert.deepEqual(calls.details.sort(), [idOf(1), idOf(2)]);
    assert.ok(seen.every(row => row.fromSearchSummary === false), "the photo and seller checks see the full listing, never the search result");
});

test("a raw copy whose title or photos changed since its photo check is not shown", async () => {
    const full = new Map([[idOf(1), details(1, { images: [photo(99)], fromSearchSummary: false })]]);
    const { deps } = fakes([details(1)], {}, full);
    assert.equal(shown(await run(deps)).length, 0);
});

// 3. Catalog binding.
test("[critical:auction-catalog] a catalog ID for another edition never prices the auctions", async () => {
    const { deps } = fakes([details(1)], { async value() { return value({ edition: "first-edition" }); } });
    const events = await run(deps);
    assert.equal((events.find(event => event.type === "market") as Extract<AuctionEvent, { type: "market" }>).market, null);
    assert.equal(shown(events)[0]!.predicted, null);
});

test("a catalog ID for another card, set, number or finish never prices the auctions", async () => {
    for (const extra of [{ name: "Charizard" }, { set: "Base Set" }, { number: "4/102" }, { finish: "non-holo" as const }]) {
        const { deps } = fakes([details(1)], { async value() { return value(extra); } });
        assert.equal(shown(await run(deps))[0]!.predicted, null, JSON.stringify(extra));
    }
});

test("with any edition asked, a copy is priced only when its photos show the catalog printing's edition", async () => {
    const photographed = (edition: string) => review("", { resolvedIdentity: [{ field: "edition", value: edition, source: "photo", evidence: "stamp", photoIndices: [1] }] } as Partial<ListingReview>);
    const { deps } = fakes([details(1), details(2)], {
        async review(input) { return { ...(input.listingId === idOf(1) ? photographed("unlimited") : photographed("1st edition")), listingId: input.listingId }; },
    });
    const events = await run(deps, { ...request, criteria: { ...request.criteria, edition: "any" } });
    const byId = Object.fromEntries(shown(events).map(row => [row.id, row.predicted]));
    assert.equal(byId[idOf(1)], 289);
    assert.equal(byId[idOf(2)], null);
});

// 4. Stops.
for (const [label, error, reason] of [
    ["an eBay rate limit", new EbayError("Too many requests", 429), "ebay-limit"],
    ["an OpenAI rate limit", new Error("Card photo check provider returned HTTP 429."), "interrupted"],
    ["lost spending authorization", new AiSpendingError("AI_ACCOUNTING", "records unreadable", { scope: "search" }), "interrupted"],
    ["a lost spending lease", new SpendingLeaseError(), "interrupted"],
    ["an eBay sign-in failure", new EbayAuthenticationError("token"), "interrupted"],
    ["a storage failure", new StorageUnavailableError("down"), "interrupted"],
] as const) {
    test(`[critical:auction-stop] ${label} mid-run stops new checks`, async () => {
        const rows = Array.from({ length: 10 }, (_, i) => details(i + 1));
        let thrown = false, startedAfter = 0;
        const { deps, calls } = fakes(rows, {
            async review(input) {
                calls.reviews.push(`${input.mode}:${input.listingId}`);
                if (thrown) startedAfter++;
                if (input.listingId === idOf(1) && input.mode === "initial") { thrown = true; throw error; }
                await new Promise(resolve => setTimeout(resolve, 15));
                return review(input.listingId);
            },
        });
        const events = await run(deps);
        assert.equal(done(events)?.stopped, reason);
        // Workers already inside a check may finish it (each raw copy is two looks); nothing new starts.
        assert.ok(startedAfter <= 6, `${startedAfter} checks started after the failure`);
        assert.ok(calls.reviews.filter(call => call.startsWith("initial")).length <= 4);
    });
}

test("one listing's own failure skips only that listing", async () => {
    const { deps } = fakes([details(1), details(2)], {
        async review(input) { if (input.listingId === idOf(1)) throw new Error("This listing's photos could not be read."); return review(input.listingId); },
    });
    const events = await run(deps);
    assert.deepEqual(shown(events).map(row => row.id), [idOf(2)]);
    assert.equal(done(events)?.stopped, null);
});

test("[critical:auction-wording] an interrupted check is never described as no matches", async () => {
    const { auctionView } = await import("../../client/src/components/auctions/view.ts");
    const base = { request, total: 9, checked: 3, market: null, auctions: [], nextEndTime: null, error: null };
    assert.equal(auctionView({ ...base, status: "done", stopped: "interrupted" }, NOW.getTime()), "stopped");
    assert.equal(auctionView({ ...base, status: "done", stopped: "ebay-limit" }, NOW.getTime()), "stopped");
    assert.equal(auctionView({ ...base, status: "done", stopped: "spending-limit" }, NOW.getTime()), "stopped");
    assert.equal(auctionView({ ...base, status: "done", stopped: null }, NOW.getTime()), "none");
});

test("a throttled lookahead cannot masquerade as a completed empty search", async () => {
    let calls = 0;
    const { deps } = fakes([], { async browse() {
        if (++calls > 1) throw new EbayError("Too many requests", 429);
        return { itemSummaries: [] };
    } });
    assert.equal(done(await run(deps))?.stopped, "ebay-limit");
});

function checkedAuction(row = details(1), refreshed = row, mp = false, edition = "unlimited") {
    // The full read is a second newer than the search result, and the clock has reached it.
    const later = new Date(NOW.getTime() + 1_000);
    const { deps, calls } = fakes([row], { passes: passesPhotoChecks, now: () => later }, new Map([[row.id, { ...refreshed, fromSearchSummary: false, retrievedAt: later.toISOString() }]]));
    const base = deps.review;
    deps.review = async (input, signal) => {
        const result = await base(input, signal);
        return { ...result, mode: "deep", reviewStage: "condition", reviewStatus: "complete", conditionStatus: "complete",
            analysisOutcome: "assessed", eligibleForComparison: true, reviewedPhotoCount: 2, unresolvedFields: [],
            photos: [{ index: 1, url: row.images[0]! }, { index: 2, url: "back.jpg" }], sourceFingerprint: listingSourceFingerprint(row),
            printingStatus: "not-required", printingAssessment: { release: "other", edition: null, confidence: "high",
                observations: [{ feature: "variant-stamp", value: "absent", photoIndices: [1], evidence: "Clear stamp area" }] },
            resolvedIdentity: edition ? [{ field: "edition", value: edition, source: "photo", evidence: "Stamp area", photoIndices: [1] }] : [],
            conditionAssessment: { ...result.conditionAssessment!, grade: mp ? 5 : 7, condition: mp ? "moderately-played" : "near-mint",
                findings: [{ area: "edges", detail: "Edge wear", severity: mp ? "moderate" : "minor", photoIndices: [1] }, { area: "front", severity: "none-visible", photoIndices: [1], detail: "Front visible." }, { area: "back", severity: "none-visible", photoIndices: [2], detail: "Back visible." }] } };
    };
    return { deps, calls };
}

const filtered = (criteria: Partial<AuctionRequest["criteria"]>) => ({ ...request, criteria: { ...request.criteria, ...criteria } });

test("real photo gate excludes grade 5 MP only when Near Mint is requested", async () => {
    const { deps } = checkedAuction(undefined, undefined, true);
    assert.equal(shown(await run(deps))[0]?.grade, "MP");
    const near = filtered({ condition: "near-mint" });
    assert.equal(shown(await run(deps, near)).length, 0);
    assert.equal(shown(await run(checkedAuction().deps, near))[0]?.grade, "NM");
});

test("maximum includes next bid and shipping before reviews and on refresh", async () => {
    for (const maxPrice of [50, 157.48, 157.49]) {
        const { deps, calls } = checkedAuction();
        const admitted = maxPrice === 157.49;
        assert.equal(shown(await run(deps, filtered({ maxPrice }))).length, Number(admitted));
        assert.equal(calls.reviews.length, admitted ? 2 : 0);
    }
    const limit = filtered({ maxPrice: 157.49 });
    for (const shipping of [4.99, 5, null]) {
        const { deps, calls } = checkedAuction(details(1, { shipping: 0 }), details(1, { shipping }));
        assert.equal(shown(await run(deps, limit)).length, Number(shipping === 4.99));
        assert.equal(calls.details.length, 1);
    }
    const unknown = checkedAuction(details(1, { shipping: null }));
    assert.equal(shown(await run(unknown.deps, limit)).length, 0);
    assert.equal(unknown.calls.reviews.length, 0);
});

test("minimum uses predicted ending cost including shipping only when known", async () => {
    const minimum = (minPrice: number) => filtered({ minPrice });
    assert.equal(shown(await run(checkedAuction().deps, minimum(293.99))).length, 1);
    assert.equal(shown(await run(checkedAuction().deps, minimum(294))).length, 0);
    assert.equal(shown(await run(checkedAuction(details(1, { shipping: null })).deps, minimum(294))).length, 1);
    assert.equal(shown(await run({ ...checkedAuction().deps, async value() { return null; } }, minimum(294))).length, 1);
});

test("the seller's Heavily played holds a copy's grade, its price and a near mint search, as in Buy now", async () => {
    const row = details(1, { cardCondition: "Heavily played (Poor)" });
    const priced = async () => ({ ...value(), conditions: [{ condition: "NM", price: 318, estimated: false, salesUsed: 41 }, { condition: "HP", price: 90, estimated: false, salesUsed: 9 }] }) as unknown as CardValue;
    const [card] = shown(await run({ ...checkedAuction(row).deps, value: priced }));
    assert.deepEqual([card?.grade, card?.predicted], ["HP", 82]);
    assert.equal(shown(await run({ ...checkedAuction(row).deps, value: priced }, filtered({ condition: "near-mint" }))).length, 0);
});

test("a cheap bid now is not under the minimum: the photo check never compares the two", async () => {
    const { deps } = checkedAuction(details(1, { price: 20, auctionBids: { currentBid: 20, minimumBid: 21 } as never }));
    const base = deps.review, minimums: unknown[] = [];
    deps.review = (input, signal) => { minimums.push(input.criteria.minPrice); return base(input, signal); };
    assert.equal(shown(await run(deps, filtered({ minPrice: 200 }))).length, 1);
    assert.deepEqual(minimums, [null, null]);
});

test("an auction whose search result had no shipping is shown once its photos pass", async () => {
    for (const shipping of [4.99, null]) {
        const { deps } = checkedAuction(details(1, { shipping: null }), details(1, { shipping }));
        const base = deps.review;
        // What the real photo check answers without a delivery cost.
        deps.review = async (input, signal) => ({ ...await base(input, signal), eligibleForComparison: false, awaitingDelivery: true, warnings: [DELIVERY_UNKNOWN], remainingQuestions: [DELIVERY_UNKNOWN] });
        const [card] = shown(await run(deps));
        assert.ok(card, String(shipping));
        assert.equal(card.shipping, shipping);
    }
});

/** A copy whose soft photos left the first look unsure of its grade. */
function unsureAuction() {
    const { deps } = checkedAuction(), base = deps.review;
    deps.review = async (input, signal) => { const seen = await base(input, signal); return { ...seen, conditionAssessment: { ...seen.conditionAssessment!, confidence: "low" } }; };
    return deps;
}
const graded = (review: ListingReview, condition: "near-mint" | "lightly-played" | "moderately-played", grade: number): ListingReview =>
    ({ ...review, strongGrade: true, conditionAssessment: { ...review.conditionAssessment!, confidence: "medium", condition, grade } });

test("a right copy whose photos leave its grade unsure gets the stronger look, and is shown with its grade", async () => {
    const deps = unsureAuction();
    deps.strongGrade = async review => graded(review, "near-mint", 7);
    assert.deepEqual(shown(await run(deps)).map(row => [row.grade, row.worth]), [["NM", 318]]);
    // No stronger grade came back: it still gets the condition its photos prove.
    const events = await run(unsureAuction());
    assert.equal(shown(events).length, 1);
    assert.equal((done(events) as { shown: number }).shown, 1);
});

test("flow quotes preserve auction bids and forecasts and only record the final grade", async () => {
    const { deps } = checkedAuction();
    const checkedAt = NOW.toISOString();
    deps.value = async () => ({ ...value(), checkedAt, sales: [], conditions: [
        { condition: "NM", price: 318, estimated: false, salesUsed: 41, windowDays: 30 },
        { condition: "MP", price: 179.25, estimated: false, salesUsed: 10, windowDays: 90 },
    ] });
    deps.strongGrade = async review => graded(review, "moderately-played", 5);
    const searchId = randomUUID(), saved: any[] = [];
    const before = await run({ ...deps, saveQuotes: () => {} }, request, searchId);
    const after = await run({ ...deps, saveQuotes: project => { saved.push(...project()); throw Error("offline"); } }, request, searchId);
    assert.deepEqual(after, before);
    assert.deepEqual(shown(after).map(card => card.grade), ["NM", "MP"]);
    assert.equal(saved.length, 0);
    await new Promise(setImmediate);
    assert.deepEqual(saved.map(({ data: q }) => [q.flow, q.role, q.target.condition, q.price]),
        [["auctions", "market", "NM", 318], ["auctions", "worth", "MP", 179.25]]);
    const { forecast, cost } = saved[1].data;
    assert.deepEqual([forecast.worth, forecast.factor, forecast.price, cost.nextBid],
        [179.25, 0.91, shown(after).at(-1)!.predicted, shown(after).at(-1)!.nextBid]);
    assert.doesNotMatch(JSON.stringify(saved), /seller|https:|itemId|listingId|images|title|v1\|/i);
    saved.length = 0;
    await run({ ...deps, saveQuotes: project => saved.push(...project()) }, filtered({ condition: "near-mint" }));
    await new Promise(setImmediate);
    assert.deepEqual(saved.map(row => row.data.role), ["market"]);
});

test("the stronger grade replaces the first one, and takes an auction off the page when it is outside the condition asked", async () => {
    const { deps } = checkedAuction();
    deps.strongGrade = async review => graded(review, "moderately-played", 5);
    assert.deepEqual(shown(await run(deps)).map(row => row.grade), ["NM", "MP"]);
    const events = await run(deps, filtered({ condition: "near-mint" }));
    assert.deepEqual(events.filter(event => event.type === "removed"), [{ type: "removed", id: idOf(1) }]);
    assert.equal(done(events)?.shown, 0);
});

test("the stronger grade reads the printed number too: a different Dark Charizard from the same set leaves the page", async () => {
    // Team Rocket has a holo 4/82 and an ordinary 21/82. The seller's title says 4/82 on both.
    const look = (number: string) => {
        const { deps } = checkedAuction();
        deps.strongGrade = (review, criteria, searchId, signal) => createStrongGrader({ read: async () => ({ criteria, review }), save: async (_search, _criteria, value) => value,
            images: (async (urls: string[]) => urls.map(url => ({ url, dataUrl: url }))) as never, marks: async () => ({ number: number, hp: null }), printing: async () => null, foil: async () => null,
            grade: (async () => ({ status: "graded", assessment: { ...review.conditionAssessment!, grade: 6, condition: "lightly-played" }, card: { name: "Dark Charizard", number, set: null } })) as never,
        })(searchId, review.listingId, signal);
        return run(deps, filtered({}));
    };
    const other = await look("21/82");
    assert.deepEqual(other.filter(event => event.type === "removed"), [{ type: "removed", id: idOf(1) }]);
    assert.equal(done(other)?.shown, 0);
    const right = await look("4/82");
    assert.deepEqual([right.some(event => event.type === "removed"), done(right)?.shown], [false, 1]);
});

test("the strong grade goes to six leading auctions at most, and its cost limit ends no search early", async () => {
    let asked = 0;
    const rows = Array.from({ length: 9 }, (_, i) => details(i + 1));
    const { deps } = fakes(rows, { async strongGrade() { asked++; return null; } });
    assert.equal(shown(await run(deps)).length, 9);
    assert.equal(asked, 6);
    asked = 0;
    const events = await run({ ...deps, async strongGrade() { asked++; throw new SearchCostLimitError(); } });
    assert.ok(asked <= 2);
    assert.deepEqual([done(events)?.stopped, done(events)?.shown], [null, 9]);
});

test("money set aside for one stronger look only makes the next one wait its turn", async () => {
    let running = 0;
    const graded: string[] = [];
    const { deps } = fakes([details(1), details(2), details(3), details(4)], { async strongGrade(review) {
        if (running) throw new SearchCostLimitError();
        running++; await new Promise(resolve => setTimeout(resolve, 5)); running--;
        graded.push(review.listingId);
        return null;
    } });
    await run(deps);
    assert.deepEqual(graded.sort(), [1, 2, 3, 4].map(idOf));
});

test("null catalog edition requires Unlimited photo evidence on Team Rocket but not a single-edition set", async () => {
    for (const edition of ["1st edition", "shadowless", "", "unlimited"]) {
        const { deps } = checkedAuction(undefined, undefined, false, edition);
        deps.value = async () => value({ edition: null });
        const [card] = shown(await run(deps, filtered({ edition: "any" })));
        assert.equal(card?.predicted, edition === "unlimited" ? 289 : null, edition);
        if (edition !== "unlimited") assert.equal(card?.range, null);
    }
    const single = { name: "Charizard", number: "4/130", set: "Base Set 2" };
    const { deps } = checkedAuction(details(1, { title: "Charizard 4/130 Base Set 2 Holo" }), undefined, false, "");
    deps.value = async () => value({ ...single, edition: null });
    assert.equal(shown(await run(deps, filtered({ ...single, edition: "any" })))[0]?.predicted, 289);
});

test("condition window follows the Near Mint sales from Value to the market row", async () => {
    const sales = Array.from({ length: 45 }, (_, id) => ({
        id, title: "Dark Charizard 4/82 Team Rocket Unlimited Holo " + (id < 40 ? "LP" : "NM"),
        soldOn: id < 40 ? "2026-12-17" : "2026-08-01", price: 200 + id, currency: "USD", saleType: "auction",
        grader: null, grade: null, qualifier: null, variant: "Holofoil", attribution: "exact",
        sellerCountry: "US", url: null, itemId: String(200000000000 + id),
    }));
    const result = await valueCard({ catalogId: printing.catalogId, target: { kind: "raw", condition: "any" }, today: "2026-12-21" },
        undefined, {
            async get() { return { id: printing.cardId, name: printing.name, number: "4", total_set_number: 82, set: { name: printing.set },
                prices: [{ source: "tcgplayer", currency: "USD", variant: "Holofoil", condition: "Near Mint", market_price: 240 }] }; },
            sales: { async load() { return { sales, complete: true }; } },
            async read() { return { reads: new Map(), failed: false }; }, async label() { return null; }, async log() {},
        });
    assert.equal(result.estimate.windowDays, 30);
    const events = await run({ ...checkedAuction().deps, async value() { return result; } });
    const market = events.find(event => event.type === "market")?.market;
    assert.equal(market?.salesUsed, 5);
    assert.equal(market?.windowDays, 180);
});
