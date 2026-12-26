import "../fixtures/isolated-data.ts";
import { offlineBrowseLimits, offlineEbayCredentials } from "../fixtures/ebay-credentials.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SHARES } from "../../shared/auctions/predict.ts";
import { randomUUID } from "node:crypto";
import { findAuctions, needsFreshRead, priceCeiling, type AuctionDependencies } from "../../server/auctions/run.ts";
import { AUCTION_REVIEW_LIMIT, checkOrder } from "../../server/auctions/search.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { EbayError } from "../../server/ebay/api.ts";
import { listingCacheKey, type ListingDetails } from "../../server/ebay/listings.ts";
import { shippingDestination, withShippingDestination } from "../../server/ebay/shipping-destination.ts";
import { writeCache } from "../../server/lib/cache.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { CardValue } from "../../shared/market-value.ts";
import type { AuctionEvent, AuctionRequest } from "../../shared/auctions/types.ts";

// Which auctions get the limited photo checks, and how fresh the bid shown is. Synthetic data only.

const NOW = new Date("2026-12-21T00:00:00.000Z");
const idOf = (n: number) => `v1|${300000000000 + n}|0`;
const minutes = (n: number, from = NOW) => new Date(from.getTime() + n * 60_000).toISOString();
function details(n: number, endTime: string, bid = 150, extra: Partial<ListingDetails> = {}): ListingDetails {
    return { id: idOf(n), title: `Dark Charizard 4/82 Team Rocket Holo ${n}`, url: `https://www.ebay.com/itm/${300000000000 + n}`,
        images: [`https://i.ebayimg.com/images/g/c${n}/s-l1600.jpg`], price: bid, shipping: 5, buyingOption: "AUCTION", bestOffer: false, bids: 9, endTime,
        auctionBids: { currentBid: bid, minimumBid: bid + 5 }, availability: "ACTIVE", seller: { username: `seller${n}`, feedbackPercentage: 99.8, feedbackScore: 500 },
        aspects: {}, conditionNotes: [], cardCondition: null, condition: "Ungraded", authenticityGuarantee: false, retrievedAt: NOW.toISOString(),
        shippingDestination: "78701", fromSearchSummary: true, ...extra } as unknown as ListingDetails;
}
const review = (id: string) => ({ listingId: id, checkedAt: NOW.toISOString(), verdict: "likely-match", summary: "", observations: [], warnings: [], photos: [{ index: 1, url: "https://i.ebayimg.com/images/g/x/s-l1600.jpg" }], limitations: "",
    identityStatus: "confirmed", identityTriage: "plausible",
    conditionAssessment: { condition: "near-mint", grade: 7, summary: "", confidence: "medium", coverage: { front: true, back: true, surface: true }, findings: [] } }) as unknown as ListingReview;
const row = (condition: string, price: number | null, salesUsed: number, estimated = false) => ({ condition, price, salesUsed, estimated, windowDays: 30 });
const value = (conditions = [row("any", 900, 90), row("NM", 318, 41), row("LP", 262, 12)]) => ({
    printing: { catalogId: "pkmnprices-12927", cardId: 12927, name: "Dark Charizard", number: "4/82", set: "Team Rocket", finish: "holo", edition: "unlimited", variant: "", image: null },
    target: { kind: "raw", condition: "any" }, estimate: { price: 900, salesUsed: 90, windowDays: 30, estimated: false }, conditions, sales: [] }) as unknown as CardValue;
const request: AuctionRequest = { criteria: { name: "Dark Charizard", number: "4/82", set: "Team Rocket", finish: "holo", edition: "unlimited" }, catalogId: "pkmnprices-12927", windowHours: 10 };

async function run(rows: ListingDetails[], overrides: Partial<AuctionDependencies> = {}, input = request, fakeDetails = true, signal = new AbortController().signal) {
    const byId = new Map(rows.map(entry => [entry.id, entry])), checked: string[] = [], deep: string[] = [], events: AuctionEvent[] = [];
    await findAuctions(input, randomUUID(), event => events.push(event), signal, {
        async browse() { return { itemSummaries: rows.map(entry => ({ itemId: entry.id, title: entry.title, buyingOptions: ["AUCTION"], itemEndDate: entry.endTime! })) }; },
        async remember() {}, async summary(id) { return byId.get(id) ?? null; }, ...(fakeDetails && { async details(id: string) { return byId.get(id)!; } }), sharedGalleries: () => new Set(),
        async review(entry) { (entry.mode === "initial" ? checked : deep).push(entry.listingId); return review(entry.listingId); },
        passes: () => true, async value() { return value(); }, async learned() { return null; }, async shares() { return DEFAULT_SHARES; }, async strongGrade() { return null; }, now: () => NOW, ...overrides });
    const done = events.find(event => event.type === "done") as Extract<AuctionEvent, { type: "done" }>;
    return { checked, deep, events, done, found: events.find(event => event.type === "started")!, shown: events.flatMap(event => event.type === "auction" ? [event.auction] : []) };
}

test("auctions already past what the card sells for wait behind the ones still worth bidding on", async () => {
    // 16 soonest auctions are bid far past the best Near Mint value; two later ones are not.
    const past = Array.from({ length: AUCTION_REVIEW_LIMIT }, (_, i) => details(i + 1, minutes(10 + i), 5_000));
    const { checked, found } = await run([...past, details(50, minutes(300)), details(51, minutes(310))]);
    assert.deepEqual(checked.slice(0, 2), [idOf(50), idOf(51)]);
    assert.equal(checked.length, AUCTION_REVIEW_LIMIT);
    assert.deepEqual(checked.slice(2), past.slice(0, 14).map(entry => entry.id), "the rest keep soonest first");
    assert.equal((found as { found: number }).found, AUCTION_REVIEW_LIMIT);
});

test("an auction past the value is still checked and shown when a check is free: it is moved back, not hidden", async () => {
    const { checked, shown } = await run([details(1, minutes(10), 5_000), details(2, minutes(20))]);
    assert.deepEqual(checked, [idOf(2), idOf(1)]);
    assert.equal(shown.find(entry => entry.id === idOf(1))!.aboveUsual, true);
});

test("the line is the next bid plus listed shipping, to the cent", async () => {
    const order = async (minimumBid: number, shipping: number | null) =>
        (await run([details(1, minutes(10), 150, { shipping, auctionBids: { currentBid: 150, minimumBid } } as Partial<ListingDetails>), details(2, minutes(20))])).checked;
    assert.deepEqual(await order(313, 5), [idOf(1), idOf(2)], "exactly the $318 value");
    assert.deepEqual(await order(313.01, 5), [idOf(2), idOf(1)], "one cent over");
    assert.deepEqual(await order(318, null), [idOf(1), idOf(2)], "unknown shipping is not guessed");
});

test("no ceiling from thin or estimated sales, another edition or finish, or the mixed any-condition price", () => {
    const criteria = parseCardSearch(request.criteria);
    assert.equal(priceCeiling(value(), criteria), 318);
    assert.equal(priceCeiling(value([row("NM", 318, 4), row("LP", 262, 5)]), criteria), null, "a played price is no limit for a Near Mint copy");
    assert.equal(priceCeiling(value([row("LP", 262, 5)]), criteria), null, "nor when Near Mint has no price at all");
    const played = { ...criteria, condition: "lightly-played" as const };
    assert.equal(priceCeiling(value([row("NM", 318, 4), row("LP", 262, 5)]), played), 262, "a search for played copies has its own line");
    assert.equal(priceCeiling(value([row("NM", 318, 41), row("LP", 262, 4)]), played), null);
    assert.equal(priceCeiling(value([row("NM", 318, 40, true)]), criteria), null);
    assert.equal(priceCeiling(value([row("any", 900, 90)]), criteria), null);
    assert.equal(priceCeiling(null, criteria), null);
    for (const open of [{ edition: "any" }, { finish: "any" }] as const) assert.equal(priceCeiling(value(), { ...criteria, ...open }), null);
    const slab = (salesUsed: number, estimated = false) => ({ ...value(), target: { kind: "graded", grader: "PSA", grade: "8", qualifier: null }, estimate: { price: 540, salesUsed, estimated } }) as unknown as CardValue;
    assert.equal(priceCeiling(slab(5), criteria), 540);
    assert.equal(priceCeiling(slab(4), criteria), null);
    assert.equal(priceCeiling(slab(9, true), criteria), null);
});

test("raw copies sharing one gallery get no paid check and are not shown; slabs follow Buy now and are kept", async () => {
    const rows = [details(1, minutes(10)), details(2, minutes(20)), details(3, minutes(30))];
    const sharedGalleries = () => new Set([idOf(1), idOf(2)]);
    const raw = await run(rows, { sharedGalleries });
    assert.deepEqual(raw.checked, [idOf(3)]);
    assert.deepEqual(raw.shown.map(entry => entry.id), [idOf(3)]);
    const graded = await run(rows, { sharedGalleries, async value() { return null; } }, { ...request, criteria: { ...request.criteria, grader: "PSA", grade: "8" } });
    assert.equal(graded.checked.length, 3);
    // Only shared galleries: the search says it found auctions, and doesn't look further out as if there were none.
    let pages = 0;
    const only = await run(rows.slice(0, 2), { sharedGalleries, async browse() { pages++; return { itemSummaries: rows.slice(0, 2).map(entry => ({ itemId: entry.id, buyingOptions: ["AUCTION"], itemEndDate: entry.endTime! })) }; } });
    assert.deepEqual([(only.found as { found: number }).found, only.checked.length, only.shown.length, pages], [2, 0, 0, 1]);
});

test("an auction that ends while others are being checked gets no paid check", async () => {
    let now = NOW;
    const { checked, done } = await run([1, 2, 3, 4, 5].map(n => details(n, minutes(n))), {
        now: () => now,
        async passes() { now = new Date(NOW.getTime() + 6 * 60_000); return true; },
    } as unknown as Partial<AuctionDependencies>);
    assert.deepEqual(checked, [1, 2, 3, 4].map(idOf));
    assert.deepEqual([done.checked, done.shown], [4, 0]);
});

test("a saved listing older than five minutes is read again, so the bid shown is current", async t => {
    offlineEbayCredentials(t);
    await shippingDestination.save("78701");
    const now = new Date(), id = idOf(70), title = "Dark Charizard 4/82 Team Rocket Holo";
    const image = "https://i.ebayimg.com/images/g/c70/s-l1600.jpg";
    let reads = 0;
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("/oauth2/token")) return Response.json({ access_token: "offline", expires_in: 3600 });
        if (url.includes("/analytics/")) return offlineBrowseLimits();
        assert.ok(url.includes("/buy/browse/v1/item/"), url);
        reads++;
        return Response.json({ itemId: id, title, condition: "Ungraded", itemWebUrl: "https://www.ebay.com/itm/300000000070", image: { imageUrl: image }, buyingOptions: ["AUCTION"],
            currentBidPrice: { value: "210.00", currency: "USD" }, minimumPriceToBid: { value: "215.00", currency: "USD" }, bidCount: 14, itemEndDate: minutes(30, now),
            shippingOptions: [{ shippingCost: { value: "5.00", currency: "USD" } }], seller: { username: "seller70", feedbackPercentage: "99.8", feedbackScore: 500 },
            estimatedAvailabilities: [{ estimatedAvailabilityStatus: "IN_STOCK" }] });
    });
    const saved = (age: number) => details(70, minutes(30, now), 50, { title, images: [image], fromSearchSummary: false, retrievedAt: minutes(-age, now) });
    const show = async (age: number, summary = saved(age)) => {
        await withShippingDestination(() => writeCache(listingCacheKey(id), saved(age)));
        return (await run([summary], { now: () => new Date() }, request, false)).shown[0]?.currentBid;
    };
    assert.equal(await show(2), 50);
    assert.equal(reads, 0, "a read from the last five minutes is reused without another call");
    assert.equal(await show(20), 210);
    assert.equal(reads, 1);
    // Two minutes old is recent, but this search's own result already shows a higher bid.
    assert.equal(await show(2, { ...saved(0), price: 210, auctionBids: { currentBid: 210, minimumBid: null } }), 210);
    assert.equal(reads, 2);
    // A quote saved for another ZIP is not this buyer's shipping, however recent.
    await withShippingDestination(() => writeCache(listingCacheKey(id), saved(1)));
    await shippingDestination.save("10001");
    assert.equal((await run([saved(1)], { now: () => new Date() }, request, false)).shown[0]?.currentBid, 210);
    assert.equal(reads, 3);
});

test("the check order is stable inside each rank", () => {
    assert.deepEqual(checkOrder([5, 2, 4, 1, 3], n => n % 2), [2, 4, 5, 1, 3]);
    assert.deepEqual(checkOrder([], () => 0), []);
});

test("auctions ending together are checked in the same order however eBay lists them", async () => {
    const rows = [1, 2, 3, 4, 5, 6].map(n => details(n, minutes(n > 3 ? 40 : 30), n % 3 ? 150 : 5_000));
    const expected = [1, 2, 4, 5, 3, 6].map(idOf);
    for (const order of [[0, 1, 2, 3, 4, 5], [5, 4, 3, 2, 1, 0], [2, 5, 0, 3, 1, 4]])
        assert.deepEqual((await run(order.map(i => rows[i]!))).checked, expected);
});

test("an auction with no bids starts at its opening price, never at zero", async () => {
    const opening = (price: number) => details(1, minutes(10), price, { bids: 0, auctionBids: { currentBid: null, minimumBid: null } } as Partial<ListingDetails>);
    const cheap = await run([opening(80), details(2, minutes(20))]);
    assert.deepEqual([cheap.checked[0], cheap.shown.find(row => row.id === idOf(1))!.nextBid], [idOf(1), 80]);
    assert.deepEqual((await run([opening(313.01), details(2, minutes(20))])).checked, [idOf(2), idOf(1)]);
});

test("a low early bid never lowers the prediction, and unknown shipping stays unknown", async () => {
    const [low] = (await run([details(1, minutes(500), 5, { shipping: null })])).shown;
    const [high] = (await run([details(1, minutes(500), 280)])).shown;
    assert.equal(low!.predicted, high!.predicted);
    assert.equal(low!.shipping, null);
});

test("thin Near Mint sales never push a contender behind cheaper played-price bids", async () => {
    // Codex's case: four NM sales at 318, five LP at 262, and the soonest auction's next bid is 280 delivered.
    const contender = details(1, minutes(10), 270, { auctionBids: { currentBid: 270, minimumBid: 275 } } as Partial<ListingDetails>);
    const cheaper = Array.from({ length: AUCTION_REVIEW_LIMIT }, (_, i) => details(i + 2, minutes(20 + i), 100));
    const { checked } = await run([contender, ...cheaper], { async value() { return value([row("NM", 318, 4), row("LP", 262, 5)]); } });
    assert.equal(checked[0], idOf(1));
    assert.equal(checked.length, AUCTION_REVIEW_LIMIT);
});

test("an auction that ends, or shares its photos, before its turn gives its check to the next one", async () => {
    const rows = Array.from({ length: AUCTION_REVIEW_LIMIT + 3 }, (_, i) => details(i + 1, minutes(i ? 30 + i : 1)));
    let now = NOW;
    const { checked, done, events, found } = await run(rows, {
        now: () => now, sharedGalleries: () => new Set([idOf(2)]),
        async value() { now = new Date(NOW.getTime() + 2 * 60_000); return value(); },
    });
    assert.deepEqual(checked, rows.slice(2, AUCTION_REVIEW_LIMIT + 2).map(entry => entry.id), "16 real checks, still no more than 16");
    assert.deepEqual([done.checked, (found as { found: number }).found], [16, 16]);
    const progress = events.flatMap(event => event.type === "checking" ? [[event.done, event.total]] : []);
    assert.deepEqual([progress[0], progress.at(-1)], [[0, 16], [16, 16]]);
});

test("the closer look is not bought for an auction that ended during the first one", async () => {
    let now = NOW;
    const looks: string[] = [];
    const { done } = await run([details(1, minutes(1)), details(2, minutes(60))], {
        now: () => now, async review(entry) {
            looks.push(`${entry.listingId}:${entry.mode}`);
            if (entry.listingId === idOf(1)) now = new Date(NOW.getTime() + 2 * 60_000);
            return review(entry.listingId);
        },
    });
    assert.deepEqual(looks.sort(), [`${idOf(1)}:initial`, `${idOf(2)}:deep`, `${idOf(2)}:initial`]);
    assert.deepEqual([done.checked, done.shown], [2, 1]);
});

test("a check that fails, or is ruled out before its photos are read, uses its slot but is not counted as checked", async () => {
    const rows = Array.from({ length: AUCTION_REVIEW_LIMIT + 2 }, (_, i) => details(i + 1, minutes(10 + i)));
    let asked = 0;
    const { done } = await run(rows, { async review(entry) {
        if (entry.mode === "initial") { asked++; if (entry.listingId === idOf(1)) throw new Error("photo unavailable"); }
        return { ...review(entry.listingId), ...(entry.listingId === idOf(2) && { preflightExcluded: true }) };
    } });
    assert.deepEqual([asked, done.checked, done.shown], [16, 14, 14]);
});

test("when every auction found ends before it is checked, the page still knows auctions were found", async () => {
    let now = NOW, pages = 0;
    const rows = [details(1, minutes(1))];
    const { events, done } = await run(rows, { now: () => now, async value() { now = new Date(NOW.getTime() + 2 * 60_000); return value(); },
        async browse() { pages++; return { itemSummaries: rows.map(entry => ({ itemId: entry.id, buyingOptions: ["AUCTION"], itemEndDate: entry.endTime! })) }; } });
    assert.equal(events.some(event => event.type === "checking"), false);
    assert.deepEqual([done.checked, done.shown, pages], [0, 0, 1]);
});

test("which reads must be asked for again: disagreement not provably older, no known age, or old without every bid fact restated", () => {
    const now = NOW.getTime();
    const read = (extra: object = {}) => details(1, minutes(60), 50, { retrievedAt: minutes(-2), ...extra } as Partial<ListingDetails>);
    const result = (extra: object = {}) => read({ retrievedAt: minutes(-1), ...extra });
    const higher = { price: 210, auctionBids: { currentBid: 210, minimumBid: null } };
    const cases: [string, ListingDetails, ListingDetails | null, boolean][] = [
        ["no search result", read(), null, false], ["same facts", read(), result(), false],
        ["higher bid", read(), result(higher), true], ["more bids", read(), result({ bids: 10 }), true], ["shipping", read(), result({ shipping: 9 }), true],
        ["end time", read(), result({ endTime: minutes(61) }), true], ["title", read(), result({ title: "Other" }), true],
        ["next bid", read(), result({ auctionBids: { currentBid: 50, minimumBid: 60 } }), true],
        ["left out is not different", read(), result({ shipping: null, bids: null, auctionBids: { currentBid: 50, minimumBid: null } }), false],
        ["the read lacks what the result states", read({ shipping: null }), result(), true],
        ["same moment, different bid", read(), read(higher), true], ["same moment, same facts", read(), read(), false],
        ["older result", read(), result({ ...higher, retrievedAt: minutes(-3) }), false],
        ["result with no time, different bid", read(), result({ ...higher, retrievedAt: undefined }), true],
        ["result with no time, same facts", read(), result({ retrievedAt: undefined }), false],
        ["old, every bid fact restated", read({ retrievedAt: minutes(-20) }), result(), false],
        ["old, bid count not restated", read({ retrievedAt: minutes(-20) }), result({ bids: null }), true],
        ["old, end time not restated", read({ retrievedAt: minutes(-20) }), result({ endTime: null }), true],
        ["old, only it states the next bid", read({ retrievedAt: minutes(-20) }), result({ auctionBids: { currentBid: 50, minimumBid: null } }), true],
        ["old, neither states the next bid", read({ retrievedAt: minutes(-20), auctionBids: { currentBid: 50, minimumBid: null } }), result({ auctionBids: { currentBid: 50, minimumBid: null } }), false],
        ["a result from the future, different bid", read(), result({ ...higher, retrievedAt: minutes(1 / 60) }), true],
        ["old, no result", read({ retrievedAt: minutes(-20) }), null, true],
        ["old, result as old", read({ retrievedAt: minutes(-20) }), result({ retrievedAt: minutes(-10) }), true],
        ...[undefined, "", "soon", minutes(1 / 60), minutes(5)].flatMap(retrievedAt => [null, result(), result(higher)].map(summary =>
            [`read time ${retrievedAt}`, read({ retrievedAt }), summary, true] as [string, ListingDetails, ListingDetails | null, boolean])),
    ];
    for (const [name, saved, summary, expected] of cases) assert.equal(needsFreshRead(saved, summary, now), expected, name);
});

test("a fresh read with no readable time is not shown", async () => {
    for (const retrievedAt of [undefined, "soon"]) {
        const bad = details(1, minutes(60), 50, { retrievedAt } as Partial<ListingDetails>);
        let refreshes = 0;
        const found = details(1, minutes(60), 210, { retrievedAt: minutes(-1) });
        const { shown } = await run([found], { async details() { return bad; }, async refresh() { refreshes++; return bad; } });
        assert.deepEqual([shown.length, refreshes], [0, 1]);
        assert.equal((await run([found], { async details() { return bad; }, async refresh() { return details(1, minutes(60), 215); } })).shown[0]!.currentBid, 215);
    }
});

test("a next bid only an old read states is not carried forward, and clashing bids that can't be put in order are never shown", async () => {
    const at = (when: string | undefined, bid: number, minimumBid: number | null = null) =>
        details(1, minutes(60), bid, { retrievedAt: when, auctionBids: { currentBid: bid, minimumBid } } as Partial<ListingDetails>);
    const show = async (summary: ListingDetails, saved: ListingDetails, fresh: ListingDetails) => {
        let refreshes = 0;
        const { shown } = await run([summary], { async details() { return saved; }, async refresh() { refreshes++; return fresh; } });
        return [refreshes, shown[0]?.currentBid ?? null, shown[0]?.nextBid ?? null];
    };
    const found = at(minutes(-1), 50), current = at(minutes(0), 52, 54);
    // Twenty minutes ago the lowest next bid was $60. The search result says $50 and names none.
    assert.deepEqual(await show(found, at(minutes(-20), 50, 60), current), [1, 52, 54]);
    // The new read names none either: eBay's own step above $50 is used, not the old $60.
    assert.deepEqual(await show(found, at(minutes(-20), 50, 60), at(minutes(0), 50)), [1, 50, 51]);
    for (const [name, when] of [["the same moment", minutes(-1)], ["one second ahead", minutes(1 / 60)], ["no time", undefined]] as const) {
        assert.deepEqual(await show(found, at(when, 40), current), [1, 52, 54], `${name}: read again`);
        assert.deepEqual(await show(found, at(when, 40), at(when, 40)), [1, null, null], `${name}: still clashing, left out`);
        assert.deepEqual((await show(at(when, 50), at(minutes(-1), 40), at(minutes(-1), 40))), [1, null, null], `${name}, on the search result: left out`);
    }
});

test("an auction that ends during any step of its check is not shown, and no later step is started", async () => {
    const steps = ["initial", "deep", "details", "refresh", "passes"];
    for (const last of steps) {
        let now = NOW;
        const asked: string[] = [];
        const step = (name: string) => { asked.push(name); if (name === last) now = new Date(NOW.getTime() + 2 * 60_000); };
        const found = details(1, minutes(1), 210, { retrievedAt: minutes(-1) });
        const { done, shown } = await run([found], { now: () => now, async review(entry) { step(entry.mode); return review(entry.listingId); },
            async details() { step("details"); return details(1, minutes(1), 50, { retrievedAt: minutes(-2) }); },
            async refresh() { step("refresh"); return details(1, minutes(1), 215); }, passes: () => { step("passes"); return true; } });
        // The final photo rules cost nothing, so they may still run after the last read.
        assert.deepEqual(asked.filter(name => name !== "passes"), steps.slice(0, Math.min(steps.indexOf(last), 3) + 1), last);
        assert.deepEqual([shown.length, done.shown, done.checked], [0, 0, 1], last);
    }
});

test("nothing more is asked of eBay or the AI once the auction ended, the search stopped or it was cancelled", async t => {
    const stale = (n: number) => details(n, minutes(60), 50, { retrievedAt: minutes(-2) });
    await t.test("ended during the details read", async () => {
        let now = NOW, refreshes = 0;
        const { shown } = await run([details(1, minutes(1), 210)], { now: () => now, async details() { now = new Date(NOW.getTime() + 2 * 60_000); return details(1, minutes(1), 50, { retrievedAt: minutes(-2) }); },
            async refresh() { refreshes++; return details(1, minutes(1), 210); } });
        assert.deepEqual([refreshes, shown.length], [0, 0]);
    });
    await t.test("another auction hit eBay's limit during the details read", async () => {
        let refreshes = 0, release!: () => void;
        const limited = new Promise<void>(resolve => { release = resolve; });
        const { done, shown } = await run([details(1, minutes(60), 210), details(2, minutes(61), 210)], {
            async details(id) {
                if (id === idOf(2)) { setImmediate(() => setImmediate(release)); throw new EbayError("limited", 429); }
                await limited; return stale(1);
            }, async refresh() { refreshes++; return details(1, minutes(60), 210); } });
        assert.deepEqual([refreshes, shown.length, done.stopped], [0, 0, "ebay-limit"]);
    });
    await t.test("cancelled during the first look, then the details read", async () => {
        for (const at of ["initial", "details"] as const) {
            const cancel = new AbortController(), calls: string[] = [];
            await assert.rejects(run([details(1, minutes(60), 210)], {
                async review(entry) { calls.push(entry.mode); if (at === entry.mode) cancel.abort(); return review(entry.listingId); },
                async details() { calls.push("details"); if (at === "details") cancel.abort(); return stale(1); },
                async refresh() { calls.push("refresh"); return stale(1); } }, request, true, cancel.signal), { name: "AbortError" });
            assert.deepEqual(calls, at === "initial" ? ["initial"] : ["initial", "deep", "details"]);
        }
    });
});

test("only copies whose photos were read count as checked", async () => {
    const results: Partial<ListingReview>[] = [{}, { photos: [], analysisOutcome: "no-usable-photos" }, { photos: [] }, { analysisOutcome: "invalid-response" }, { preflightExcluded: true }, { analysisOutcome: "assessed" }];
    const { done } = await run(results.map((_, i) => details(i + 1, minutes(10 + i))), { passes: () => false,
        async review(entry) { return { ...review(entry.listingId), ...results[Number(entry.listingId.split("|")[1]) - 300000000001] }; } });
    assert.equal(done.checked, 2);
});

test("a copy whose photos only the closer look could read counts as checked, and a copy both looks read counts once", async () => {
    const unread = { photos: [], analysisOutcome: "no-usable-photos" } as unknown as Partial<ListingReview>;
    const count = async (unreadModes: string[]) => {
        const { done } = await run([details(1, minutes(10))], { async review(entry) { return { ...review(entry.listingId), ...(unreadModes.includes(entry.mode) && unread) }; } });
        return [done.checked, done.shown];
    };
    assert.deepEqual(await count(["initial"]), [1, 1]);
    assert.deepEqual(await count(["deep"]), [1, 1]);
    assert.deepEqual(await count([]), [1, 1]);
});

test("a saved bid is not shown over a newer search result: it is read once more, or left out", async () => {
    const summary = details(1, minutes(60), 210, { retrievedAt: minutes(-1) }), old = details(1, minutes(60), 50, { retrievedAt: minutes(-2) });
    let refreshes = 0;
    const show = (refresh: () => ListingDetails) => run([summary], { async details() { return old; }, async refresh() { refreshes++; return refresh(); } });
    const [current] = (await show(() => details(1, minutes(60), 215))).shown;
    assert.deepEqual([current!.currentBid, refreshes], [215, 1]);
    // The read failed, or came back just as old: nothing outdated is shown.
    assert.equal((await show(() => { throw new Error("eBay down"); })).shown.length, 0);
    assert.equal((await show(() => old)).shown.length, 0);
    const limited = await show(() => { throw new Error("HTTP 429"); });
    assert.deepEqual([limited.shown.length, limited.done.stopped], [0, "interrupted"]);
    refreshes = 0;
    assert.equal((await run([summary], { async refresh() { refreshes++; return summary; } })).shown[0]!.currentBid, 210);
    assert.equal(refreshes, 0, "matching evidence costs no extra call");
});

test("the screen receives the restatement time and an accurate count after a deep-only photo read", async () => {
    const fresh = details(1, minutes(60)), old = { ...fresh, retrievedAt: minutes(-20) };
    let refreshes = 0;
    const { shown, done } = await run([fresh], {
        async details() { return old; }, async refresh() { refreshes++; return fresh; },
        async review(entry) {
            const look = review(entry.listingId);
            return entry.mode === "initial" ? { ...look, photos: [], analysisOutcome: "no-usable-photos" } : look;
        },
    });
    assert.deepEqual([shown[0]?.evidence?.quoteAt, shown[0]?.currentBid, done.checked, done.shown, refreshes],
        [fresh.retrievedAt, fresh.auctionBids!.currentBid, 1, 1, 0]);
});

test("a quote crossing five minutes before emission needs current evidence", async () => {
    const row = details(1, minutes(60));
    let now = new Date(NOW.getTime() + 299_999);
    const result = await run([row], { now: () => now, passes() { now = new Date(NOW.getTime() + 300_001); return true; } });
    assert.deepEqual([result.done.checked, result.done.shown], [1, 0]);
});

test("a missing count cannot put the next bid over a user's maximum", async () => {
    const current = details(1, minutes(60), 50, { shipping: 0, bids: 0, bidCountKnown: false, auctionBids: { currentBid: 50, minimumBid: null } });
    for (const [maxPrice, shown] of [[50, 0], [51, 1]] as const) {
        const result = await run([current], {}, { ...request, criteria: { ...request.criteria, maxPrice } });
        assert.equal(result.shown.length, shown);
        if (shown) assert.deepEqual([result.shown[0]!.nextBid, result.shown[0]!.evidence?.bidCountKnown], [51, false]);
    }
});
