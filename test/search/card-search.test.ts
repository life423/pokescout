import assert from "node:assert/strict";
import test from "node:test";
import { CROWDED_QUERY_LIMIT, gradedQuote, inspectDetails, inspectDetailsForReview, inspectListingPreflight, parseCardSearch, runCardSearch, getSearchListingDetails, SearchInputError, SEARCH_PAGE_SIZE, searchListingFromDetails, type SearchDependencies, type SearchItem } from "../../server/search/card-search.ts";
import type { ResolvedListingIdentity } from "../../shared/listing-review.ts";
import { planGradedWork } from "../../shared/graded-queue.ts";
import { EbayError } from "../../server/ebay/api.ts";
import { ProviderTimeoutError } from "../../server/lib/http.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import { StorageUnavailableError } from "../../server/storage/config.ts";

const at = new Date("2026-11-27T16:00:00Z");
const input = { name: "Eevee", number: "51/64", set: "Jungle", finish: "non-holo", edition: "unlimited", condition: "near-mint", grader: "raw" } as const;
const request = parseCardSearch(input);
const resolved = (field: ResolvedListingIdentity["field"], value: string): ResolvedListingIdentity => ({ field, value,
    source: field === "year" ? "catalog" : "photo", photoIndices: [1], evidence: "Readable photographed identity", sellerCorrections: [] });
/** Seller wording alone never excludes a card; a contradiction the photos did not settle holds it back from picks. */
const heldBack = (result: { excluded: boolean; reasons: string[] }) => !result.excluded && result.reasons.some(reason => /seller's listing disagrees/.test(reason));
const id = (n: number) => `v1|${120000000000 + n}|0`;
function summary(n: number, price = 10, shipping = 2): SearchItem {
    return { itemId: id(n), title: "Pokemon Eevee Jungle 51/64 Unlimited Non-Holo NM", buyingOptions: ["FIXED_PRICE"], price: { value: String(price), currency: "USD" },
        shippingOptions: [{ shippingCost: { value: String(shipping), currency: "USD" } }], image: { imageUrl: `https://i.ebayimg.com/images/g/fixture${n}/s-l500.jpg` },
        additionalImages: [{ imageUrl: `https://i.ebayimg.com/images/g/back${n}/s-l500.jpg` }] };
}
function details(n: number, overrides: Partial<ListingDetails> = {}): ListingDetails {
    return { id: id(n), title: summary(n).title, url: `https://www.ebay.com/itm/${120000000000 + n}`, images: [],
        price: 10, shipping: 2, shippingDestination: "60601", buyingOption: "FIXED_PRICE", bids: 0, endTime: null,
        seller: null, condition: "Ungraded", cardCondition: "Near mint or better", conditionNotes: [], availability: "ACTIVE", retrievedAt: at.toISOString(),
        aspects: { "Card Name": "Eevee", "Card Number": "51/64", Set: "Jungle", Finish: "Non-Holo", Language: "English", Features: "Unlimited" }, ...overrides };
}
function deps(items: SearchItem[], overrides: Partial<SearchDependencies> = {}) {
    let searches = 0;
    const dependencies: SearchDependencies = {
        search: async parameters => { searches++; return { itemSummaries: items, total: 900 }; },
        now: () => at, searchId: () => "offline-test", destination: () => "60601",
        quoteShipping: item => item.shippingOptions?.[0]?.shippingCost?.currency === "USD" ? Number(item.shippingOptions[0].shippingCost.value) : null,
        ...overrides,
    };
    return { dependencies, searches: () => searches };
}

test("ungraded discovery mixes relevance and price, and reads the precise words further when a card has more matches than three pages hold", async () => {
    assert.equal(SEARCH_PAGE_SIZE, 200);
    const offsets: string[] = [], sorts: (string | null)[] = [], queries: string[] = [];
    const f = deps([], { search: async parameters => { offsets.push(parameters.get("offset")!); sorts.push(parameters.get("sort")); queries.push(parameters.get("q")!);
        const start = parameters.get("sort") === "price" ? 400 : Number(parameters.get("offset"));
        return { total: 5000, itemSummaries: Array.from({ length: 200 }, (_, n) => summary(start + n, n + 1)) }; } });
    Object.defineProperty(f.dependencies, "details", { get() { throw new Error("Discovery must not access the former eager-detail dependency"); } });
    const result = await runCardSearch(request, f.dependencies);
    // Scyther 10/64, December 26: a clean copy for sale was on none of the three pages read of 1,719 matches.
    assert.deepEqual(offsets, ["0", "0", "0", "200", "400", "600"]);
    assert.deepEqual(sorts, [null, null, "price", null, null, null]);
    assert.match(queries[0]!, /\(.*,.*\)/);
    assert.ok(queries.filter((_, page) => page !== 0 && page !== 2).every(query => query === queries[1] && !query.includes(",Jungle)")), queries.join(" | "));
    assert.equal(result.searchesCompleted, CROWDED_QUERY_LIMIT);
    assert.equal(result.searched, 800);
    assert.equal(result.totalFound, 5000);
    assert.equal(result.detailChecks, 0);
    assert.equal(result.detailAttempts, 0);
    assert.equal(result.timings?.detailsMs, 0);
    assert.equal(result.verified.length, 0);
    assert.equal(result.best, null);
    assert.equal(result.candidates.length, 800);
    assert.ok(result.candidates.every(row => row.detailStatus === "summary" && row.detailsCheckedAt === null && !row.sourceFingerprint));
    assert.match(result.notice, /sample of eBay/);
});

test("a short first-edition page broadens from the first relevance and cheapest pages, deduplicating overlaps", async () => {
    const calls: Array<[string | null, string | null, string | null]> = [];
    const broad = "Eevee (51/64,Jungle)";
    const f = deps([], { search: async params => {
        calls.push([params.get("q"), params.get("sort"), params.get("offset")]);
        if (calls.length === 1) return { total: 1, itemSummaries: [summary(0)] };
        const start = params.get("sort") === "price" ? 199 : 0;
        return { total: 5000, itemSummaries: Array.from({ length: 200 }, (_, n) => ({ ...summary(n + start), title: "Eevee 51/64 Jungle" })) };
    } });
    const result = await runCardSearch({ ...request, edition: "first-edition" }, f.dependencies);
    assert.deepEqual(calls, [[broad + " (1st,first) edition", null, "0"], [broad, null, "0"], [broad, "price", "0"]]);
    assert.equal(result.searched, 399);
    assert.ok(result.identityCandidateIds?.includes(id(398)));
});

test("discovery keeps provider relevance and deduplicates IDs without price, photo or seller-adjective ranking", async () => {
    const first = { ...summary(0, 9999), title: "Pokemon Eevee mint gem investment", image: undefined, additionalImages: undefined };
    const result = await runCardSearch(request, deps([first, summary(1, 1), summary(0, 2), summary(2, 500)]).dependencies);
    assert.deepEqual(result.candidates.map(row => row.id), [id(0), id(1), id(2)]);
    assert.deepEqual(result.identityCandidateIds, [id(0), id(1), id(2)]);
    assert.equal(result.candidates[0]!.price, 9999);
    assert.equal(result.candidates[0]!.image, null);
    assert.equal(result.searched, 3);
});

test("pagination deduplicates across pages, stops at the final page and honors cancellation", async () => {
    const offsets: string[] = [];
    const f = deps([], { search: async parameters => {
        offsets.push(parameters.get("offset")!);
        return { total: 203, itemSummaries: parameters.get("offset") === "0"
            ? Array.from({ length: 200 }, (_, n) => summary(n)) : [summary(199), summary(200), summary(201)] };
    } });
    const result = await runCardSearch(request, f.dependencies);
    assert.deepEqual(offsets, ["0", "200"]);
    assert.equal(result.searched, 202);
    assert.equal(result.searchesCompleted, 2);
    const controller = new AbortController(); let calls = 0;
    const cancelled = deps([], { search: async () => { calls++; controller.abort(); return { itemSummaries: Array.from({ length: 200 }, (_, n) => summary(n)) }; } });
    await assert.rejects(runCardSearch(request, cancelled.dependencies, controller.signal), { name: "AbortError" });
    assert.equal(calls, 1);
});

test("a failed later page retains earlier listings and reports actual attempted coverage", async () => {
    let asked = 0;
    const f = deps([], { search: async () => {
        if (asked++) throw new Error("Provider unavailable");
        return { total: 700, itemSummaries: Array.from({ length: 200 }, (_, n) => summary(n)) };
    } });
    const result = await runCardSearch(request, f.dependencies);
    assert.equal(result.searched, 200);
    assert.equal(result.searchesAttempted, 2); assert.equal(result.searchesCompleted, 1);
    assert.equal(result.partialReason, "ebay-page-failed");
    assert.match(result.notice, /earlier listings were retained/);
});

test("hosted Golbat preserves two pages and records the failed price page without leaking request data", async t => {
    const log = t.mock.method(console, "error", () => {});
    for (const [error, kind, status, stage = "request", code = null] of [
        [new EbayError("private provider response", 503), "http", 503],
        [new StorageUnavailableError("private cache key"), "storage", null],
        [new ProviderTimeoutError("private request"), "timeout", null],
        [Object.assign(new Error("private request"), { name: "private name", code: "private code" }), "unknown", null],
        [new TypeError("private request", { cause: Object.assign(new Error(), { code: "UND_ERR_SOCKET" }) }), "unknown", null, "request", "UND_ERR_SOCKET"],
        [Object.assign(new Error("private file"), { code: "ENOENT" }), "unknown", null, "summaries", "ENOENT"],
    ] as const) {
        let attempts = 0;
        const f = deps([], { search: async (_parameters, _signal, onStage) => {
            const offset = attempts++ * SEARCH_PAGE_SIZE;
            onStage?.(stage);
            if (attempts === 3) throw error;
            return { total: 700, itemSummaries: Array.from({ length: SEARCH_PAGE_SIZE }, (_, n) => summary(n + offset)) };
        } });
        const result = await runCardSearch({ ...request, grader: "raw" }, f.dependencies);
        assert.equal(result.searched, 400);
        assert.equal(result.searchesCompleted, 2);
        assert.equal(attempts, 3);
        assert.deepEqual(log.mock.calls.at(-1)?.arguments, ["Listing page failed", JSON.stringify({ page: 3, sort: "price", stage, kind, status, code })]);
    }
});

test("unknown, stale and foreign-currency summary quotes remain in the detail plan under explicit price bounds", async () => {
    const rows = [summary(0, 1, 0), summary(1, 9999, 500), { ...summary(2), shippingOptions: [] },
        { ...summary(3), price: undefined, image: undefined, additionalImages: undefined },
        { ...summary(4), shippingOptions: [{ shippingCost: { value: "4", currency: "GBP" } }] }];
    const result = await runCardSearch(parseCardSearch({ ...input, minPrice: 10, maxPrice: 20 }), deps(rows).dependencies);
    assert.deepEqual(result.identityCandidateIds, rows.map(row => row.itemId));
    assert.equal(result.priceExcluded, 0, "Delivered bounds belong to fresh per-listing preflight, not stale summaries");
    assert.deepEqual(result.priceRange, { minPrice: 10, maxPrice: 20 });
    assert.equal(result.candidates[2]!.shipping, null);
    assert.equal(result.candidates[3]!.total, null);
    assert.equal(result.candidates[4]!.shipping, null);
    assert.equal(result.best, null);
});

test("an ended listing never takes the place of its seller's active one with the same photos, whichever is dearer", async () => {
    const photos = { image: summary(1).image, additionalImages: summary(1).additionalImages, seller: { username: "seller", feedbackPercentage: "100", feedbackScore: 900 }, condition: "Ungraded" };
    const ended = { itemEndDate: new Date(at.getTime() - 60_000).toISOString() };
    for (const [active, gone] of [[30, 32], [32, 30]] as const) {
        const unpriced = { ...summary(0, active), ...photos, shippingOptions: undefined };
        const result = await runCardSearch(request, deps([unpriced, { ...summary(1, gone), ...photos, ...ended }]).dependencies);
        assert.deepEqual(result.identityCandidateIds, [id(0)], `active $${active}, ended $${gone}`);
        const both = await runCardSearch(request, deps([unpriced, { ...summary(1, gone), ...photos }]).dependencies);
        assert.deepEqual(both.identityCandidateIds, [id(1)], "while both can be bought, the one with a known delivered price stays");
    }
});

test("a listing with stock photos, or an auction, speaks against every listing with the same photos", async () => {
    const photos = { image: summary(1).image, additionalImages: summary(1).additionalImages, seller: { username: "seller", feedbackPercentage: "100", feedbackScore: 900 }, condition: "Ungraded" };
    for (const other of [{ title: summary(1).title + " (stock photo)" }, { buyingOptions: ["AUCTION"] }])
        for (const price of [5, 50]) {
            const result = await runCardSearch(request, deps([{ ...summary(0), ...photos }, { ...summary(1, price), ...photos, ...other }, summary(3)]).dependencies);
            assert.deepEqual(result.identityCandidateIds, [id(3)], JSON.stringify(other));
        }
});

test("a listing with one photo never enters an ungraded search, however good its title, and one whose photos eBay left out is still opened", async () => {
    const one = (n: number, over = {}) => ({ ...summary(n), additionalImages: undefined, ...over });
    // The same picture in two sizes is one photo.
    const twice = one(1, { additionalImages: [{ imageUrl: "https://i.ebayimg.com/images/g/fixture1/s-l1600.jpg" }] });
    const result = await runCardSearch(request, deps([one(0), twice, one(2, { image: undefined }), summary(3)]).dependencies);
    assert.deepEqual(result.identityCandidateIds, [id(2), id(3)]);
    assert.equal(result.excluded, 2);
    const slabs = await runCardSearch(parseCardSearch({ ...input, condition: "any", grader: "PSA", grade: "9" }), deps([one(0)]).dependencies);
    assert.deepEqual(slabs.identityCandidateIds, [id(0)], "a slab's label is on its front");
    const single = details(0, { images: ["https://i.ebayimg.com/images/g/fixture/s-l1600.jpg"] });
    for (const inspected of [inspectListingPreflight(single, request, at.getTime()), inspectDetailsForReview(single, request, at.getTime())])
        assert.deepEqual(inspected, { excluded: true, reasons: ["The listing has only one photo."] });
    assert.equal(inspectListingPreflight({ ...single, buyingOption: "AUCTION" }, request, at.getTime()).reasons.includes("The listing has only one photo."), false);
});

test("listings whose photos may be of another copy never enter an ungraded search", async () => {
    const same = { image: summary(0).image, additionalImages: summary(0).additionalImages };
    const rows = [summary(0), { ...summary(1), ...same }, { ...summary(2), title: summary(2).title + " (stock photo)" }, summary(3)];
    assert.deepEqual((await runCardSearch(request, deps(rows).dependencies)).identityCandidateIds, [id(3)]);
    assert.deepEqual(inspectListingPreflight(details(3, { copies: 2 }), request, at.getTime()), { excluded: true, reasons: ["The seller has several of these, so the one you get may not be the one in the photos."] });
});

test("known low-feedback summaries are excluded while absent, blank and invalid history stays unknown", async () => {
    const percentages = ["94.9", "95", "100", "", "not supplied", "0"];
    const items = percentages.map((feedbackPercentage, n) => ({ ...summary(n), seller: { username: "fixture", feedbackPercentage } }));
    items.push(summary(6) as typeof items[number]);
    const result = await runCardSearch(request, deps(items).dependencies);
    assert.deepEqual(result.identityCandidateIds, [id(1), id(2), id(3), id(4), id(6)]);
    assert.equal(result.excluded, 2);
    assert.equal(result.candidates.find(row => row.id === id(3))!.seller!.feedbackPercentage, null);
    assert.equal(result.candidates.find(row => row.id === id(4))!.seller!.feedbackPercentage, null);
});

test("structural summary exclusions cannot enter the saved discovery pool", async () => {
    const items = [{ ...summary(0), buyingOptions: ["AUCTION"] }, { ...summary(1), buyingOptions: ["FIXED_PRICE", "AUCTION"] },
        { ...summary(2), itemId: "v1|120000000002|123" }, { ...summary(3), itemGroupType: "SELLER_DEFINED_VARIATIONS" },
        { ...summary(4), title: "Pokemon Eevee proxy" }, { ...summary(5), title: "Pokemon Eevee lot of 4" },
        { ...summary(6), itemEndDate: "2020-01-01T00:00:00Z" }, { ...summary(7), title: "Pokemon Eevee code only" },
        summary(8)];
    const result = await runCardSearch(request, deps(items).dependencies);
    assert.deepEqual(result.identityCandidateIds, [id(8)]);
    assert.equal(result.excluded, 8);
});

test("seller identity mistakes and related forms reach photos instead of winning or being rejected from title alone", async () => {
    const titles = ["Pokemon Charizard ex Japanese 125/197", "Pokemon Charizard V 019/189", "Pokemon Charizard 4/102 Celebrations", "Pokemon Blastoise 2/102 1999"];
    const items = titles.map((title, n) => ({ ...summary(n), title }));
    for (const selected of [parseCardSearch({ name: "Charizard", condition: "any" }), parseCardSearch({ name: "Charizard", number: "4/102", set: "Base Set" })]) {
        const result = await runCardSearch(selected, deps(items).dependencies);
        assert.deepEqual(result.identityCandidateIds, items.map(item => item.itemId));
        assert.equal(result.best, null);
        assert.equal(result.verified.length, 0);
    }
});

test("a single graded Browse request names only the card, printing and slab, and keeps the exact target even on zero results", async () => {
    for (const [set, number, expected] of [["Base Set", "010/102", "#10"], ["Base Set", "#002/102", "#2"],
        ["Trading Card Game Classic", "014/034", "#14"], ["Aquapolis", "H01/H32", "#H01"],
        ["Crown Zenith", "GG44/GG70", "#GG44"]] as const) {
        const target = parseCardSearch({ name: "Mewtwo", set, number, grader: "PSA", grade: "9", finish: "holo" });
        const queries: string[] = [];
        await runCardSearch(target, deps([], { search: async params => {
            queries.push(params.get("q")!);
            assert.equal(params.get("sort"), "price");
            return { itemSummaries: [] };
        }}).dependencies);
        // Browse requires every word; many genuine slab titles omit "pokemon" and the number.
        assert.deepEqual(queries, [`Mewtwo ${set === "Base Set" ? "(Base Set,1999)" : set} PSA 9`], expected);
        assert.equal(target.number, number);
    }
});

test("ungraded searches ask eBay for a collector number as printed and as the catalog pads it", async () => {
    for (const [name, set, number, expected] of [
        ["Ampharos", "Aquapolis", "H01/H32", "Ampharos (H1/H32,H01/H32,Aquapolis)"],
        ["Pikachu", "Jungle", "060/064", "Pikachu (60/64,060/064,Jungle)"],
        ["Mewtwo", "Base Set", "010/102", "Mewtwo (10/102,Base Set)"],
        ["Pikachu", "Crown Zenith", "GG30/GG70", "Pikachu (GG30/GG70,Crown Zenith)"],
        ["Snorlax", "Jungle", "11/64", "Snorlax (11/64,Jungle)"],
        ["Pikachu", "", "060/064", "Pikachu (60/64,060/064)"],
    ] as const) {
        const target = parseCardSearch({ name, set, number, grader: "raw", finish: "any" });
        const queries: string[] = [];
        await runCardSearch(target, deps([], { search: async params => { queries.push(params.get("q")!); return { itemSummaries: [] }; } }).dependencies);
        assert.deepEqual(queries, [expected], "both spellings share one request");
        assert.equal(target.number, number, "photo checks keep the catalog number");
    }
});

test("short slab titles can enter photo review without losing exact criteria or duplicating a listing", async () => {
    const target = parseCardSearch({ name: "Charizard", year: 1999, number: "004/102", set: "Base Set",
        grader: "PSA", grade: "8", finish: "holo", edition: "unlimited", maxPrice: 1400 });
    const calls: string[] = [];
    const full = { ...summary(1, 1300), title: "1999 Pokemon TCG Charizard Base Set Holo 4/102 English PSA 8" };
    const short = { ...summary(2, 1177.28), title: "Charizard - Pokemon Base Set #4 PSA 8" };
    const result = await runCardSearch(target, deps([], { search: async params => {
        calls.push(params.get("q")!);
        assert.equal(params.get("sort"), "price");
        assert.equal(params.get("offset"), "0");
        assert.match(params.get("filter")!, /conditionIds:\{2750\},price:\[\.\.1400\.00\]/);
        return { itemSummaries: [short, full, short] };
    }}).dependencies);
    assert.deepEqual(calls, ["Charizard (Base Set,1999) PSA 8"]);
    assert.equal(result.query, "Charizard 4/102 Base Set holo PSA 8");
    assert.deepEqual(result.identityCandidateIds, [short.itemId, full.itemId]);
    assert.equal(result.verified.length, 0);
    assert.equal(result.searched, 2);
    assert.equal(target.number, "004/102");
    assert.equal(target.edition, "unlimited");
    assert.equal(target.finish, "holo");
    const quoted = gradedQuote(details(2, { title: short.title, condition: "Graded", aspects: {}, cardCondition: null,
        price: 1177.28, shipping: 7.21, images: [short.image!.imageUrl] }), target, "60601", at);
    const next = planGradedWork({ pending: [result.candidates[1]!, quoted], accepted: [], now: at.getTime(), maxAge: 300_000 });
    assert.deepEqual(next.reviews.map(row => [row.id, row.total]), [[short.itemId, 1184.49]]);
});

test("one Base Set query admits both a printed fraction and a 1999 label title without weakening the photo target", async () => {
    const target = parseCardSearch({ name: "Mewtwo", number: "010/102", set: "Base Set", finish: "holo", grader: "PSA", grade: "9" });
    const rows = [
        { ...summary(1, 400, 0), title: "Pokemon TCG PSA 9 Base Set Mewtwo Holo Rare Card 10/102 1999 English" },
        { ...summary(2, 420, 0), title: "Nintendo 1999 Pokemon Game Mewtwo Holo Rare #10 PSA 9 Graded" },
    ];
    const calls: string[] = [];
    const result = await runCardSearch(target, deps([], { search: async params => {
        calls.push(params.get("q")!);
        assert.equal(params.get("sort"), "price");
        return { itemSummaries: rows };
    } }).dependencies);
    assert.deepEqual(calls, ["Mewtwo (Base Set,1999) PSA 9"]);
    assert.deepEqual(result.identityCandidateIds, rows.map(row => row.itemId));
    assert.equal(result.verified.length, 0);
    assert.equal(target.year, 0);
    assert.equal(target.set, "Base Set");
    assert.equal(target.number, "010/102");
    assert.equal(target.edition, "any");
});

test("graded discovery reads up to three price-sorted pages, so cheap wrong copies can't crowd out every genuine one", async () => {
    const target = parseCardSearch({ ...input, grader: "CGC", grade: "9.5", edition: "first-edition" });
    const f = deps(Array.from({ length: SEARCH_PAGE_SIZE }, (_, n) => summary(n)));
    const result = await runCardSearch(target, f.dependencies);
    assert.equal(f.searches(), 3);
    assert.equal(result.searchesCompleted, 3);
    assert.equal(result.totalFound, 900);
    assert.match(result.notice, /3 eBay price-sorted pages/);
    assert.match(result.notice, /up to 600/);
});

test("graded comparisons keep a low summary score for the detail check before applying the feedback floor", async () => {
    const target = parseCardSearch({ ...input, grader: "PSA", grade: "9" });
    const listing = { ...summary(1), seller: { username: "fixture", feedbackScore: 2, feedbackPercentage: "0.0" } };
    const result = await runCardSearch(target, deps([listing]).dependencies);
    assert.deepEqual(result.identityCandidateIds, [listing.itemId]);
    assert.equal(result.candidates[0]?.seller?.feedbackPercentage, 0);
});

test("graded price checks require a current destination total and respect bounds without trusting seller identity", () => {
    const target = parseCardSearch({ ...input, grader: "PSA", grade: "9", minPrice: 12, maxPrice: 12 });
    const quote = (overrides: Partial<ListingDetails>) => gradedQuote(details(1, overrides), target, "60601", at);
    assert.equal(quote({ title: "Eevee PSA 8", condition: "Graded" }).gradedQuote, "available");
    for (const changes of [{ shipping: null }, { price: 9.99 }, { price: 10.01 }, { shippingDestination: "90210" },
        { availability: "UNAVAILABLE" }, { availability: "UNKNOWN" }, { buyingOption: "AUCTION" },
        { seller: { username: "fixture", feedbackPercentage: 94.9, feedbackScore: 50 } }] as Partial<ListingDetails>[]) {
        const listing = quote(changes);
        assert.equal(listing.gradedQuote, "unavailable");
        assert.ok(listing.reasons[0], "an unavailable quote always says why");
    }
    assert.match(quote({ shippingDestination: "90210" }).reasons[0]!, /shipping to your address/);
    assert.match(quote({ availability: "UNAVAILABLE" }).reasons[0]!, /no longer available/);
    assert.match(quote({ seller: { username: "fixture", feedbackPercentage: 94.9, feedbackScore: 50 } }).reasons[0]!, /feedback/);
});

test("exact slab searches ask eBay for Graded listings by lowest item plus shipping", async () => {
    let filter: string | null = null;
    await runCardSearch(parseCardSearch({ ...input, grader: "PSA", grade: "9" }), deps([], { search: async parameters => {
        assert.equal(parameters.get("sort"), "price");
        filter = parameters.get("filter"); return { itemSummaries: [] };
    } }).dependencies);
    assert.equal(filter, "buyingOptions:{FIXED_PRICE},deliveryCountry:US,conditionIds:{2750}");
});

test("one relevance query preserves explicit keywords without pretending language or wear descriptors are Browse filters", async () => {
    let calls = 0;
    await runCardSearch(parseCardSearch({ ...input, year: 1999 }), deps([], { search: async parameters => {
        calls++;
        assert.equal(parameters.get("limit"), "200");
        assert.equal(parameters.get("category_ids"), "183454");
        assert.equal(parameters.get("sort"), null);
        assert.equal(parameters.get("aspect_filter"), null);
        assert.equal(parameters.get("filter"), "buyingOptions:{FIXED_PRICE},deliveryCountry:US,conditionIds:{4000}", "raw searches ask eBay for Ungraded listings only");
        // Every word is required, so the title needs the name and either the number or the set.
        assert.equal(parameters.get("q"), "Eevee (51/64,Jungle)", "finish, year and edition are verified from photos, not required in titles");
        return { itemSummaries: [] };
    } }).dependencies);
    assert.equal(calls, 1);
});

test("only the explicit maximum item price reaches Browse; total minimum is reserved for fresh quotes", async () => {
    for (const bounds of [{ minPrice: 10 }, { maxPrice: 20 }, { minPrice: 10, maxPrice: 20 }, { maxPrice: 0 }]) {
        const selected = parseCardSearch({ ...input, ...bounds });
        await runCardSearch(selected, deps([], { search: async parameters => {
            const filter = parameters.get("filter")!;
            if (selected.maxPrice === null) assert.doesNotMatch(filter, /price:/);
            else assert.ok(filter.includes(`price:[..${selected.maxPrice.toFixed(2)}],priceCurrency:USD`));
            assert.doesNotMatch(filter, /price:\[10/);
            return { itemSummaries: [] };
        } }).dependencies);
    }
});

test("cancelled discovery never dispatches or returns a new pool", async () => {
    const stopped = new AbortController(); stopped.abort();
    const before = deps([summary(0)]);
    await assert.rejects(runCardSearch(request, before.dependencies, stopped.signal), { name: "AbortError" });
    assert.equal(before.searches(), 0);
    const during = new AbortController(); let calls = 0;
    await assert.rejects(runCardSearch(request, deps([], { search: async () => { calls++; during.abort(); return { itemSummaries: [summary(0)] }; } }).dependencies, during.signal), { name: "AbortError" });
    assert.equal(calls, 1);
});

test("retrieval provider or accounting failures do not trigger replacement queries", async () => {
    for (const error of [new EbayError("offline", 503), new StorageUnavailableError("offline")]) {
        let calls = 0;
        await assert.rejects(runCardSearch(request, deps([], { search: async () => { calls++; throw error; } }).dependencies), value => value === error);
        assert.equal(calls, 1);
    }
});


test("authoritative detail snapshots carry the complete supplied gallery, current quote and evidence version", () => {
    const images = ["https://i.ebayimg.com/images/g/front/s-l225.jpg", "https://i.ebayimg.com/images/g/back/s-l1600.jpg", "https://i.ebayimg.com/images/g/front/s-l1600.jpg", "https://i.ebayimg.com/images/g/corner/s-l500.jpg"];
    const row = searchListingFromDetails(details(0, { images, price: 11, shipping: 3, cardCondition: "Lightly played" }), at.toISOString(), []);
    assert.deepEqual(row.images, [images[2], images[1], images[3]]);
    assert.equal(row.image, images[2]);
    assert.equal(row.total, 14);
    assert.equal(row.condition, "Lightly played");
    assert.equal(row.detailStatus, "refreshed");
    assert.equal(row.detailsCheckedAt, at.toISOString());
    assert.match(row.sourceFingerprint!, /^[a-f0-9]{64}$/);
    const unknown = searchListingFromDetails(details(0, { shipping: null }), at.toISOString(), []);
    assert.equal(unknown.total, null);
    assert.match(unknown.reasons.join(" "), /Delivery cost is not confirmed/);
});

test("trusted agreeing photos resolve isolated seller identity mistakes without rewriting the listing", () => {
    const bad = details(0, { title: "2020 Japanese Charizard 4/102 Base Set 1st Edition Reverse Holo PSA 10", condition: "Graded",
        aspects: { "Card Name": "Charizard", "Card Number": "4/102", Set: "Base Set", Finish: "Reverse Holo", Language: "Japanese", Edition: "1st Edition", "Professional Grader": "PSA", Grade: "10", "Year Manufactured": "2020" } });
    const wanted = parseCardSearch({ ...input, year: 1999 });
    const authority = [resolved("name", "Eevee"), resolved("number", "51/64"), resolved("set", "Jungle"), resolved("finish", "non-holo"),
        resolved("language", "English"), resolved("edition", "unlimited"), resolved("grader", "raw"), resolved("year", "1999")];
    const original = JSON.stringify(bad);
    assert.ok(heldBack(inspectDetails(bad, wanted, at.getTime())));
    assert.equal(inspectListingPreflight(bad, wanted, at.getTime()).excluded, false, "seller wording never excludes before the photos are read");
    assert.deepEqual(inspectDetailsForReview(bad, wanted, at.getTime(), authority), { excluded: false, reasons: [] });
    assert.equal(JSON.stringify(bad), original);
    for (const missing of authority) {
        // A set and number fix the release, so the year is never what holds a card back here.
        if (missing.field === "year") continue;
        assert.ok(heldBack(inspectDetailsForReview(bad, wanted, at.getTime(), authority.filter(value => value !== missing))), missing.field);
    }
});

test("a slab label that settled the set and finish outranks seller special-printing words", () => {
    const listing = details(0, { title: "Lugia 9/111 Neo Genesis Cosmos Holo PSA 8", condition: "Graded",
        aspects: { "Card Name": "Lugia", "Card Number": "9/111", Set: "Neo Genesis", "Professional Grader": "PSA", Grade: "8" } });
    const wanted = parseCardSearch({ name: "Lugia", number: "9/111", set: "Neo Genesis", finish: "holo", edition: "any", grader: "PSA", grade: "8" });
    const label = [resolved("name", "Lugia"), resolved("number", "9/111"), resolved("set", "Neo Genesis"), resolved("finish", "holo"),
        resolved("language", "English"), resolved("grader", "PSA"), resolved("grade", "8")];
    const special = (result: { reasons: string[] }) => result.reasons.some(reason => /special printing/.test(reason));
    assert.equal(special(inspectDetailsForReview(listing, wanted, at.getTime(), label)), false);
    // Before the label settles the finish, the seller's words still hold the copy for review.
    assert.equal(special(inspectDetailsForReview(listing, wanted, at.getTime(), label.filter(item => item.field !== "finish"))), true);
});

test("on a raw card, clear photos answer the seller's stamp and foil words, and only those", () => {
    const special = (words: string, set: string, finish: "holo" | "non-holo" | null, noStampSeen: boolean) => {
        const wanted = parseCardSearch({ name: "Lugia", number: "9/111", set, finish: finish ?? "holo", edition: "any" });
        const listing = details(0, { title: `Lugia 9/111 ${set} ${words}`, aspects: { "Card Name": "Lugia", "Card Number": "9/111", Set: set } });
        const seen = [resolved("name", "Lugia"), resolved("number", "9/111"), ...(finish ? [resolved("finish", finish)] : [])];
        return inspectDetailsForReview(listing, wanted, at.getTime(), seen, noStampSeen).reasons.some(reason => /special printing/.test(reason));
    };
    for (const [words, set, finish, noStampSeen, held] of [
        ["Stamped", "Neo Genesis", "holo", true, false], ["Stamped", "Neo Genesis", "holo", false, true],
        ["Prerelease Staff", "Lost Origin", "holo", true, false], ["Pokemon Center", "Lost Origin", "holo", false, true],
        ["Cosmos", "Neo Genesis", "holo", false, false], ["Cosmos", "Neo Genesis", null, true, true],
        ["Cosmos", "Lost Origin", "holo", true, true], ["Cosmos", "Lost Origin", "non-holo", false, false],
        ["Master Ball", "Lost Origin", "holo", true, true], ["Master Ball", "Lost Origin", "non-holo", true, false],
        ["Stamped Signed", "Neo Genesis", "holo", true, true], ["Misprint", "Neo Genesis", "non-holo", true, true],
    ] as const) assert.equal(special(words, set, finish, noStampSeen), held, `${words} / ${set} / ${finish} / ${noStampSeen}`);
});

test("wrong or conflicting photographed identity cannot override the requested card", () => {
    for (const [field, value] of [["name", "Charizard"], ["number", "51/102"], ["set", "Base Set"], ["language", "Japanese"], ["finish", "holo"], ["edition", "first-edition"], ["grader", "PSA"]] as const)
        assert.equal(inspectDetailsForReview(details(0), request, at.getTime(), [resolved(field, value)]).excluded, true, field);
    assert.equal(inspectDetailsForReview(details(0), request, at.getTime(), [resolved("name", "Eevee"), resolved("name", "Charizard")]).excluded, true);
    const wrongYear = details(0, { aspects: { ...details(0).aspects, "Year Manufactured": "2020" } });
    const selectedYear = parseCardSearch({ ...input, year: 1999 });
    assert.equal(inspectDetailsForReview(wrongYear, selectedYear, at.getTime(), []).excluded, false,
        "with a set and number, a seller's different year (often the copyright year) never hides the card");
    const yearOnly = parseCardSearch({ ...input, set: "", number: "", year: 1999 });
    assert.ok(inspectDetailsForReview(wrongYear, yearOnly, at.getTime(), []).excluded || heldBack(inspectDetailsForReview(wrongYear, yearOnly, at.getTime(), [])),
        "without a set or number the year still narrows the search");
});

test("slab label facts supersede wrong seller grader and grade independently", () => {
    const selected = parseCardSearch({ ...input, grader: "PSA", grade: "8" });
    const wrong = details(0, { title: summary(0).title + " CGC 10", condition: "Ungraded", aspects: { ...details(0).aspects, Graded: "No", "Professional Grader": "CGC", Grade: "10" } });
    assert.deepEqual(inspectDetailsForReview(wrong, selected, at.getTime(), [resolved("grader", "PSA"), resolved("grade", "8")]), { excluded: false, reasons: [] });
    assert.equal(inspectDetailsForReview(wrong, selected, at.getTime(), [resolved("grader", "PSA"), resolved("grade", "9")]).excluded, true);
    assert.ok(heldBack(inspectDetailsForReview(wrong, selected, at.getTime(), [resolved("grade", "8")])));
});

test("photo identity never waives structural offer exclusions or unavailable terms; seller condition wording is ignored", () => {
    const authority = [resolved("name", "Eevee"), resolved("number", "51/64"), resolved("set", "Jungle")];
    for (const edit of [{ title: summary(0).title + " proxy" }, { title: summary(0).title + " lot of 2" },
        { title: summary(0).title + " Suitable 4 Any EVO Extended Art Case" }, { title: summary(0).title + " acrylic display case - card not included" }, { itemGroupType: "VARIATIONS" },
        { buyingOption: "AUCTION" as const }, { availability: "UNAVAILABLE" as const }, { endTime: "2020-01-01T00:00:00Z" }]) {
        assert.equal(inspectListingPreflight(details(0, edit), request, at.getTime()).excluded, true);
        assert.equal(inspectDetailsForReview(details(0, edit), request, at.getTime(), authority).excluded, true);
    }
    const damaged = details(0, { cardCondition: "Heavily played", conditionNotes: ["There is a crease on the card"] });
    assert.equal(inspectListingPreflight(damaged, request, at.getTime()).excluded, false);
    assert.doesNotMatch(inspectDetailsForReview(damaged, request, at.getTime(), authority).reasons.join(" "), /damage|condition/i, "condition comes only from the photos");
});

test("wrong identity, grade, finish, language and edition cannot win", () => {
    const cases: Partial<ListingDetails>[] = [
        { aspects: { ...details(0).aspects, "Card Name": "Dark Eevee" } },
        { aspects: { ...details(0).aspects, "Card Number": "51/82" } },
        { aspects: { ...details(0).aspects, Set: "Base Set 2" } },
        { aspects: { ...details(0).aspects, Finish: "Reverse Holo" } },
        { aspects: { ...details(0).aspects, Language: "Japanese" } },
        { title: "Pokemon Eevee Jungle 51/64 1st Edition Non-Holo NM", aspects: { ...details(0).aspects, Features: "1st Edition" } },
        { condition: "Graded", aspects: { ...details(0).aspects, "Professional Grader": "PSA", Grade: "9" } },
    ];
    for (const value of cases) assert.ok(heldBack(inspectDetails(details(0, value), request, at.getTime())), JSON.stringify(value));
});

test("selected Unlimited, 1st Edition and Shadowless remain enforced", () => {
    const labels = { unlimited: "Unlimited", "first-edition": "1st Edition", shadowless: "Shadowless" } as const;
    for (const edition of Object.keys(labels) as Array<keyof typeof labels>) {
        const selected = parseCardSearch({ name: "Mewtwo", number: "10/102", set: "Base Set", finish: "holo", edition });
        for (const stated of Object.keys(labels) as Array<keyof typeof labels>) {
            const listing = details(0, { title: `Pokemon Mewtwo Base Set 10/102 ${labels[stated]} Holo NM`,
                aspects: { "Card Name": "Mewtwo", "Card Number": "10/102", Set: "Base Set", Finish: "Holo", Language: "English", Edition: labels[stated] } });
            const result = inspectDetails(listing, selected, at.getTime());
            assert.equal(result.excluded, false); assert.equal(heldBack(result), edition !== stated);
        }
        const unknown = details(0, { title: "Pokemon Mewtwo Base Set 10/102 Holo NM",
            aspects: { "Card Name": "Mewtwo", "Card Number": "10/102", Set: "Base Set", Finish: "Holo", Language: "English" } });
        assert.match(inspectDetails(unknown, selected, at.getTime()).reasons.join(" "), /selected printing is not confirmed/);
    }
});

test("lightly played is a distinct condition bucket", () => {
    const lp = parseCardSearch({ ...input, condition: "lightly-played" });
    assert.equal(inspectDetails(details(0), lp, at.getTime()).excluded, false);
    assert.equal(inspectDetails(details(0, { cardCondition: "Lightly played" }), lp, at.getTime()).excluded, false);
});

test("grade matching requires the selected grader and exact grade", () => {
    const psa = parseCardSearch({ ...input, grader: "PSA", grade: "9" });
    const graded = details(0, { condition: "Graded", cardCondition: null, aspects: { ...details(0).aspects, "Professional Grader": "Professional Sports Authenticator (PSA)", Grade: "9" } });
    assert.deepEqual(inspectDetails(graded, psa, at.getTime()), { excluded: false, reasons: [] });
    assert.ok(heldBack(inspectDetails({ ...graded, aspects: { ...graded.aspects, Grade: "10" } }, psa, at.getTime())));
    assert.ok(heldBack(inspectDetails({ ...graded, aspects: { ...graded.aspects, "Professional Grader": "CGC" } }, psa, at.getTime())));
    assert.match(inspectDetails({ ...graded, aspects: { ...graded.aspects, Grade: "" } }, psa, at.getTime()).reasons.join(" "), /exact grade/);
});

test("seller damage wording is ignored; grade qualifiers require review", () => {
    assert.doesNotMatch(inspectDetails(details(0, { conditionNotes: ["Seller description: the card has a crease"] }), request, at.getTime()).reasons.join(" "), /damage/);
    const psa = parseCardSearch({ ...input, grader: "PSA", grade: "9" });
    const result = inspectDetails(details(0, { title: summary(0).title + " PSA 9 OC", condition: "Graded", cardCondition: null,
        aspects: { ...details(0).aspects, "Professional Grader": "PSA", Grade: "9" } }), psa, at.getTime());
    assert.match(result.reasons.join(" "), /qualifier/);
});

test("number prefixes and denominator conflicts remain distinct", () => {
    assert.ok(heldBack(inspectDetails(details(0, { aspects: { ...details(0).aspects, "Card Number": "TG51/TG64" } }), request, at.getTime())));
    assert.ok(heldBack(inspectDetails(details(0, { title: "Pokemon Eevee Jungle 51/82 Unlimited Non-Holo NM" }), request, at.getTime())));
    const partial = details(0, { title: "Pokemon Eevee Jungle #51 Unlimited Non-Holo NM", aspects: { ...details(0).aspects, "Card Number": "51" } });
    assert.match(inspectDetails(partial, request, at.getTime()).reasons.join(" "), /exact card number/);
});

test("input validation runs without provider requests", () => {
    for (const invalid of [null, [], { name: "" }, { name: "x" }, { name: "Eevee", number: "../../" }, { name: "Eevee", finish: "rainbow" }, { name: "Eevee", grader: "PSA", grade: "9.5" }, { name: "Eevee", grader: "BGS", grade: "11" }])
        assert.throws(() => parseCardSearch(invalid), SearchInputError);
    assert.equal(parseCardSearch({ name: "  Eevee  ", grader: "BGS", grade: "9.5" }).grade, "9.5");
});

test("explicit modern set aliases and species metadata support the same identified card", () => {
    const modern = parseCardSearch({ name: "Pikachu", number: "173/165", set: "151", finish: "holo" });
    const value = details(0, { title: "Pokemon Pikachu 173/165 Scarlet & Violet 151 Holo NM", aspects: {
        Character: "Pikachu", "Card Number": "173/165", Set: "Scarlet & Violet 151", Language: "English", Finish: "Holo" } });
    assert.deepEqual(inspectDetails(value, modern, at.getTime()), { excluded: false, reasons: [] });
    const ex = parseCardSearch({ ...modern, name: "Pikachu ex" });
    assert.deepEqual(inspectDetails({ ...value, title: value.title.replace("Pikachu", "Pikachu ex") }, ex, at.getTime()), { excluded: false, reasons: [] });
    assert.ok(heldBack(inspectDetails({ ...value, aspects: { ...value.aspects, Set: "151 Japanese" } }, modern, at.getTime())));
});

test("owner forms and special printings cannot silently win standard-card comparisons", () => {
    assert.match(inspectDetails(details(0, { seller: { username: "review-needed", feedbackPercentage: 0, feedbackScore: 84 } }), request, at.getTime()).reasons.join(" "), /Seller feedback/);
    assert.match(inspectDetails(details(0, { title: summary(0).title + " 30th Anniversary" }), request, at.getTime()).reasons.join(" "), /special printing/);
    for (const title of ["Pokemon Misty's Eevee Jungle 51/64 Unlimited Non-Holo NM", "Pokemon Team Rocket's Eevee Jungle 51/64 Unlimited Non-Holo NM", "Pokemon Dark Eevee Jungle 51/64 Unlimited Non-Holo NM"])
        assert.ok(heldBack(inspectDetails(details(0, { title, aspects: { ...details(0).aspects, "Card Name": "", Character: "Eevee" } }), request, at.getTime())));
    assert.match(inspectDetails(details(0, { title: summary(0).title + " STAFF STAMPED" }), request, at.getTime()).reasons.join(" "), /special printing/);
});

test("edition and slab title contradictions require review", () => {
    const setPrinting = inspectDetails(details(0, { aspects: { ...details(0).aspects, Set: "Jungle (1st Edition)" } }), request, at.getTime());
    assert.equal(setPrinting.excluded, false);
    assert.match(setPrinting.reasons.join(" "), /disagree about the printing/);
    const printing = inspectDetails(details(0, { aspects: { ...details(0).aspects, Features: "1st Edition" } }), request, at.getTime());
    assert.equal(printing.excluded, false);
    assert.match(printing.reasons.join(" "), /disagree about the printing/);
    const slab = inspectDetails(details(0, { title: summary(0).title + " PSA 9", condition: "Graded", cardCondition: null,
        aspects: { ...details(0).aspects, "Professional Grader": "PSA", Grade: "10" } }), parseCardSearch({ ...input, grader: "PSA", grade: "10" }), at.getTime());
    assert.match(slab.reasons.join(" "), /disagree about the slab/);
    assert.ok(heldBack(inspectDetails(details(0, { title: summary(0).title + " TAG 10" }), request, at.getTime())));
});

test("item-specific special printings and premium slab labels remain separate comparisons", () => {
    assert.match(inspectDetails(details(0, { aspects: { ...details(0).aspects, Features: "Unlimited STAFF" } }), request, at.getTime()).reasons.join(" "), /special printing/);
    assert.match(inspectDetails(details(0, { aspects: { ...details(0).aspects, Autographed: "Yes" } }), request, at.getTime()).reasons.join(" "), /special printing/);
    const premium = details(0, { condition: "Graded", cardCondition: null, title: summary(0).title + " CGC Pristine 10", aspects: { ...details(0).aspects, "Professional Grader": "CGC", Grade: "10" } });
    assert.match(inspectDetails(premium, parseCardSearch({ ...input, grader: "CGC", grade: "10" }), at.getTime()).reasons.join(" "), /premium grading label/);
});

test("observed Holofoil metadata and a matching numeric name suffix identify Pikachu without weakening missing fields", () => {
    const pikachu = parseCardSearch({ name: "Pikachu", number: "173/165", set: "151", finish: "holo" });
    const observed = details(0, { title: "Pikachu [Holofoil NM - SV: Scarlet & Violet 151 173/165]", aspects: {
        "Card Name": "Pikachu - 173/165", "Card Number": "173/165", Set: "SV: Scarlet & Violet 151", Finish: "Holofoil", Language: "English" } });
    assert.deepEqual(inspectDetails(observed, pikachu, at.getTime()), { excluded: false, reasons: [] });
    for (const suffix of ["Pikachu 0173/0165", "Pikachu -173/165", "Pikachu #173/165"]) {
        assert.deepEqual(inspectDetails({ ...observed, aspects: { ...observed.aspects, "Card Name": suffix } }, pikachu, at.getTime()), { excluded: false, reasons: [] });
    }
    for (const cardName of ["Pikachu - 173/172", "Pikachu - 173", "Pikachu Illustration Rare - 173/165"]) {
        assert.ok(inspectDetails({ ...observed, aspects: { ...observed.aspects, "Card Name": cardName } }, pikachu, at.getTime()).reasons.length, cardName);
    }
    for (const cardName of ["Pikachu ex - 173/165", "Ash's Pikachu - 173/165", "Dark Pikachu - 173/165"]) {
        assert.ok(heldBack(inspectDetails({ ...observed, aspects: { ...observed.aspects, "Card Name": cardName } }, pikachu, at.getTime())), cardName);
    }
    assert.match(inspectDetails({ ...observed, aspects: { ...observed.aspects, Finish: "" } }, pikachu, at.getTime()).reasons.join(" "), /finish is not confirmed/);
});

test("holofoil aliases preserve reverse and non-holo distinctions", () => {
    for (const [finish, declared] of [["holo", "Holofoil"], ["reverse-holo", "Reverse Holofoil"], ["non-holo", "Non-Holofoil"]] as const) {
        const selected = parseCardSearch({ ...input, finish });
        const value = details(0, { title: "Pokemon Eevee Jungle 51/64 Unlimited NM", aspects: { ...details(0).aspects, Finish: declared } });
        assert.deepEqual(inspectDetails(value, selected, at.getTime()), { excluded: false, reasons: [] });
        const different = parseCardSearch({ ...input, finish: finish === "holo" ? "reverse-holo" : "holo" });
        assert.ok(heldBack(inspectDetails(value, different, at.getTime())));
    }
});

test("price bounds normalize blanks and decimals and reject invalid ranges", () => {
    for (const value of [undefined, null, "", "   "]) {
        const parsed = parseCardSearch({ name: "Mewtwo", minPrice: value, maxPrice: value });
        assert.equal(parsed.minPrice, null); assert.equal(parsed.maxPrice, null);
    }
    for (const [value, expected] of [[0, 0], [1.25, 1.25], [" 12.30 ", 12.3], [".50", 0.5], ["1.", 1]] as const) {
        assert.equal(parseCardSearch({ name: "Mewtwo", minPrice: value }).minPrice, expected);
        assert.equal(parseCardSearch({ name: "Mewtwo", maxPrice: value }).maxPrice, expected);
    }
    for (const value of [-1, "-0.01", NaN, Infinity, -Infinity, "Infinity", "1e2", "0x10", "$5", "1,000", true, {}, [], 1.001, "1.000", 1e-7, Number.MAX_VALUE, "90071992547410"]) {
        for (const key of ["minPrice", "maxPrice"])
            assert.throws(() => parseCardSearch({ name: "Mewtwo", [key]: value }), SearchInputError, `${key}: ${String(value)}`);
    }
    assert.throws(() => parseCardSearch({ name: "Mewtwo", minPrice: 10.01, maxPrice: 10 }), /minimum total price/);
    assert.equal(parseCardSearch({ name: "Mewtwo", minPrice: "10.00", maxPrice: 10 }).minPrice, 10);
});

test("on-demand gallery rejects invalid IDs, untrusted fields and invalid search criteria before provider work", async () => {
    const valid = { listingId: id(0), searchId: "657a7832-dbad-4af6-ae37-4db39da888ae", criteria: input };
    for (const value of [null, [], { ...valid, listingId: "https://example.com" }, { ...valid, searchId: "" },
        { ...valid, url: "https://example.com" }, { ...valid, forceFresh: true }, { ...valid, criteria: { name: "" } }])
        await assert.rejects(getSearchListingDetails(value), SearchInputError);
});


test("raw preflight leaves every grading claim to the photos", () => {
    const claims = { ...details(0).aspects, "Professional Grader": "PSA", Grade: "8" };
    assert.equal(inspectListingPreflight(details(0, { aspects: claims }), request, at.getTime()).excluded, false);
    assert.equal(inspectListingPreflight(details(0, { condition: "Used", title: summary(0).title + " PSA 8", aspects: { ...details(0).aspects, Graded: "No" } }), request, at.getTime()).excluded, false);
    assert.equal(inspectListingPreflight(details(0, { condition: "Graded", aspects: claims }), request, at.getTime()).excluded, false, "a slab is ruled out by phase 1, not seller wording");
});

test("curly apostrophes and quotes become straight ones, so the catalog and eBay can match them", () => {
    assert.equal(parseCardSearch({ name: "Sabrina’s Gengar" }).name, "Sabrina's Gengar");
    assert.equal(parseCardSearch({ name: "Team Rocket‘s Mewtwo ex", set: "Destined Rivals" }).name, "Team Rocket's Mewtwo ex");
});
test("a graded search without the set and card number is refused before eBay is asked", async () => {
    let asked = 0;
    await assert.rejects(runCardSearch(parseCardSearch({ ...input, set: "", grader: "PSA", grade: "9" }), deps([], { search: async () => { asked++; return { itemSummaries: [] }; } }).dependencies), /exact printing/);
    assert.equal(asked, 0);
});

test("Flareon: keep broad seller wording and reach a $40 holo outside the broad price page", async () => {
    const bargain = { ...summary(820, 40, 0), title: "Flareon 3/64 Jungle Holo Rare 1999" };
    const f = deps([], { search: async params => {
        const broad = params.get("q") === "Flareon (3/64,Jungle)";
        const price = params.get("sort") === "price";
        if (!price && !broad) return { total: 150, itemSummaries: [] };
        if (price && params.get("q") === "Flareon 3/64 Jungle holo") return { total: 1, itemSummaries: [bargain] };
        const start = Number(params.get("offset"));
        return { total: 900, itemSummaries: Array.from({ length: 200 }, (_, n) => ({
            ...summary(start + n, 5), title: broad && n === 0 ? "Flareon Jungle vintage" : "Flareon Jungle 19/64",
        })) };
    } });
    const result = await runCardSearch(parseCardSearch({ ...input, name: "Flareon", number: "3/64", finish: "holo", condition: "any" }), f.dependencies);
    assert.equal(result.searchesCompleted, 3);
    const rows = [...result.verified, ...result.candidates];
    assert.ok(rows.some(row => row.title === "Flareon Jungle vintage"));
    assert.ok(rows.some(row => row.id === bargain.itemId && row.total === 40));
});
