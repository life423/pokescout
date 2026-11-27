import assert from "node:assert/strict";
import test from "node:test";
import { inspectDetails, inspectDetailsForReview, inspectListingPreflight, parseCardSearch, runCardSearch, getSearchListingDetails, SearchInputError, SEARCH_PAGE_SIZE, DETAIL_CHECK_LIMIT, DETAIL_CONCURRENCY, DETAIL_WORK_BUDGET_MS, type SearchDependencies, type SearchItem } from "../../server/search/card-search.ts";
import type { ResolvedListingIdentity } from "../../shared/listing-review.ts";
import { EbayError } from "../../server/ebay/api.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import { StorageUnavailableError } from "../../server/storage/config.ts";

const at = new Date("2026-11-27T16:00:00Z");
const input = { name: "Eevee", number: "51/64", set: "Jungle", finish: "non-holo", edition: "unlimited", condition: "near-mint", grader: "raw" } as const;
const request = parseCardSearch(input);
const resolved = (field: ResolvedListingIdentity["field"], value: string): ResolvedListingIdentity => ({ field, value,
    source: field === "year" ? "catalog" : "photo", photoIndices: [1], evidence: "Readable photographed identity", sellerCorrections: [] });
const id = (n: number) => `v1|${120000000000 + n}|0`;
function summary(n: number, price = 10, shipping = 2): SearchItem {
    return { itemId: id(n), title: "Pokemon Eevee Jungle 51/64 Unlimited Non-Holo NM", buyingOptions: ["FIXED_PRICE"], price: { value: String(price), currency: "USD" },
        shippingOptions: [{ shippingCost: { value: String(shipping), currency: "USD" } }], image: { imageUrl: "https://i.ebayimg.com/images/g/fixture/s-l500.jpg" } };
}
function details(n: number, overrides: Partial<ListingDetails> = {}): ListingDetails {
    return { id: id(n), title: summary(n).title, url: `https://www.ebay.com/itm/${120000000000 + n}`, images: [],
        price: 10, shipping: 2, shippingDestination: "60601", buyingOption: "FIXED_PRICE", bids: 0, endTime: null,
        seller: null, condition: "Ungraded", cardCondition: "Near mint or better", conditionNotes: [], availability: "ACTIVE", retrievedAt: at.toISOString(),
        aspects: { "Card Name": "Eevee", "Card Number": "51/64", Set: "Jungle", Finish: "Non-Holo", Language: "English", Features: "Unlimited" }, ...overrides };
}
function deps(items: SearchItem[], values: ListingDetails[] = [], overrides: Partial<SearchDependencies> = {}) {
    const calls: string[] = [];
    let searches = 0;
    const dependencies: SearchDependencies = {
        search: async parameters => {
            searches++;
            assert.equal(parameters.get("category_ids"), "183454");
            assert.equal(parameters.get("limit"), "200");
            assert.match(parameters.get("filter")!, /buyingOptions:\{FIXED_PRICE\}/);
            return { itemSummaries: items, total: 900 };
        },
        details: async selected => { calls.push(selected); return values.find(value => value.id === selected) ?? details(Number(selected.split("|")[1]) - 120000000000); },
        now: () => at, searchId: () => "offline-test", destination: () => "60601",
        quoteShipping: item => item.shippingOptions?.[0]?.shippingCost?.currency === "USD" ? Number(item.shippingOptions[0].shippingCost.value) : null,
        ...overrides,
    };
    return { dependencies, calls, searches: () => searches };
}

test("trusted agreeing photos resolve isolated seller identity mistakes without rewriting the listing", () => {
    const bad = details(0, { title: "2020 Japanese Charizard 4/102 Base Set 1st Edition Reverse Holo PSA 10", condition: "Graded",
        aspects: { "Card Name": "Charizard", "Card Number": "4/102", Set: "Base Set", Finish: "Reverse Holo", Language: "Japanese", Edition: "1st Edition", "Professional Grader": "PSA", Grade: "10", "Year Manufactured": "2020" } });
    const wanted = parseCardSearch({ ...input, year: 1999 });
    const authority = [resolved("name", "Eevee"), resolved("number", "51/64"), resolved("set", "Jungle"), resolved("finish", "non-holo"),
        resolved("language", "English"), resolved("edition", "unlimited"), resolved("grader", "raw"), resolved("year", "1999")];
    const original = JSON.stringify(bad);
    assert.equal(inspectDetails(bad, wanted, at.getTime()).excluded, true);
    assert.equal(inspectListingPreflight(bad, wanted, at.getTime()).excluded, false);
    assert.deepEqual(inspectDetailsForReview(bad, wanted, at.getTime(), authority), { excluded: false, reasons: [] });
    assert.equal(JSON.stringify(bad), original);
    for (const missing of authority) {
        assert.equal(inspectDetailsForReview(bad, wanted, at.getTime(), authority.filter(value => value !== missing)).excluded, true, missing.field);
    }
});

test("wrong or conflicting photographed identity cannot override the requested card", () => {
    for (const [field, value] of [["name", "Charizard"], ["number", "51/102"], ["set", "Base Set"], ["language", "Japanese"], ["finish", "holo"], ["edition", "first-edition"], ["grader", "PSA"]] as const)
        assert.equal(inspectDetailsForReview(details(0), request, at.getTime(), [resolved(field, value)]).excluded, true, field);
    assert.equal(inspectDetailsForReview(details(0), request, at.getTime(), [resolved("name", "Eevee"), resolved("name", "Charizard")]).excluded, true);
    const wrongYear = details(0, { aspects: { ...details(0).aspects, "Year Manufactured": "2020" } });
    const selectedYear = parseCardSearch({ ...input, year: 1999 });
    assert.equal(inspectDetailsForReview(wrongYear, selectedYear, at.getTime(), [{ ...resolved("year", "1999"), source: "photo" }]).excluded, true, "Copyright photos cannot invent a release year");
    assert.equal(inspectDetailsForReview(wrongYear, selectedYear, at.getTime(), [{ ...resolved("year", "1999"), photoIndices: [] }]).excluded, true);
});

test("slab label facts supersede wrong seller grader and grade independently", () => {
    const selected = parseCardSearch({ ...input, grader: "PSA", grade: "8" });
    const wrong = details(0, { title: summary(0).title + " CGC 10", condition: "Ungraded", aspects: { ...details(0).aspects, Graded: "No", "Professional Grader": "CGC", Grade: "10" } });
    assert.deepEqual(inspectDetailsForReview(wrong, selected, at.getTime(), [resolved("grader", "PSA"), resolved("grade", "8")]), { excluded: false, reasons: [] });
    assert.equal(inspectDetailsForReview(wrong, selected, at.getTime(), [resolved("grader", "PSA"), resolved("grade", "9")]).excluded, true);
    assert.equal(inspectDetailsForReview(wrong, selected, at.getTime(), [resolved("grade", "8")]).excluded, true);
});

test("photo identity never waives structural offer exclusions, unavailable terms or disclosed damage", () => {
    const authority = [resolved("name", "Eevee"), resolved("number", "51/64"), resolved("set", "Jungle")];
    for (const edit of [{ title: summary(0).title + " proxy" }, { title: summary(0).title + " lot of 2" }, { itemGroupType: "VARIATIONS" },
        { buyingOption: "AUCTION" as const }, { availability: "UNAVAILABLE" as const }, { endTime: "2020-01-01T00:00:00Z" }]) {
        assert.equal(inspectListingPreflight(details(0, edit), request, at.getTime()).excluded, true);
        assert.equal(inspectDetailsForReview(details(0, edit), request, at.getTime(), authority).excluded, true);
    }
    const damaged = details(0, { cardCondition: "Heavily played", conditionNotes: ["There is a crease on the card"] });
    assert.equal(inspectListingPreflight(damaged, request, at.getTime()).excluded, false);
    assert.match(inspectDetailsForReview(damaged, request, at.getTime(), authority).reasons.join(" "), /discloses damage/);
});

test("two bounded pages deduplicate summaries and refresh at most forty detailed offers", async () => {
    assert.equal(SEARCH_PAGE_SIZE, 200);
    assert.equal(DETAIL_CHECK_LIMIT, 40);
    const data = deps(Array.from({ length: 205 }, (_, n) => summary(n, n + 1)), [details(0, { price: 20 }), details(1, { price: 2, shipping: 1 })]);
    const result = await runCardSearch(request, data.dependencies);
    assert.equal(data.searches(), 2);
    assert.equal(data.calls.length, 40);
    assert.equal(result.searched, 200);
    assert.equal(result.detailChecks, 40);
    assert.equal(result.detailAttempts, 40);
    assert.equal(result.totalFound, 900);
    assert.equal(result.candidates.length, 160);
    assert.equal(result.best?.id, id(1));
    assert.equal(result.best?.total, 3);
    assert.match(result.notice, /sample of eBay/);
    assert.match(result.notice, /2 of 2 planned eBay queries/);
    assert.match(result.notice, /Refreshed 40 of 40 attempted/);
});

test("expanded sampling considers affordable matching copies beyond the old fifty-row boundary", async () => {
    const items = Array.from({ length: 201 }, (_, n) => summary(n, 20 + n, 2));
    items[150] = summary(150, 10, 2);
    // Even an unexpectedly oversized provider response cannot expand this page.
    items[200] = summary(200, 1, 0);
    const data = deps(items, [details(150, { price: 9, shipping: 1 })]);
    const result = await runCardSearch(request, data.dependencies);
    assert.equal(data.searches(), 2);
    assert.equal(result.searched, 200);
    assert.equal(data.calls.length, 40);
    assert.equal(data.calls[0], id(150));
    assert.equal(result.best?.id, id(150));
    assert.ok(!data.calls.includes(id(200)));
    assert.ok(!result.candidates.some(row => row.id === id(200)));
});

test("missing and foreign-currency shipping never become free shipping or a winner", async () => {
    const items = [summary(0), { ...summary(1), shippingOptions: [] }, { ...summary(2), shippingOptions: [{ shippingCost: { value: "1", currency: "EUR" } }] }];
    const data = deps(items, [details(0, { shipping: 0 }), details(1, { shipping: null }), details(2, { shipping: null })]);
    const result = await runCardSearch(request, data.dependencies);
    assert.equal(result.verified.length, 1);
    assert.equal(result.best?.total, 10);
    assert.ok(result.candidates.every(listing => listing.total === null));
});

test("a delivery quote from another destination cannot qualify", async () => {
    const data = deps([summary(0)], [details(0, { shippingDestination: "90210" })]);
    const result = await runCardSearch(request, data.dependencies);
    assert.equal(result.best, null);
    assert.equal(result.candidates[0].shipping, null);
    assert.equal(result.candidates[0].total, null);
});

test("auctions, mixed-format auctions, variations, proxies and lots are excluded before detail spending", async () => {
    const items = [
        { ...summary(0), buyingOptions: ["AUCTION"] }, { ...summary(1), buyingOptions: ["FIXED_PRICE", "AUCTION"] },
        { ...summary(2), itemId: "v1|120000000002|123" }, { ...summary(3), itemGroupType: "SELLER_DEFINED_VARIATIONS" },
        { ...summary(4), title: "Pokemon Eevee Jungle 51/64 proxy" }, { ...summary(5), title: "Pokemon Eevee Jungle 51/64 lot of 4" },
    ];
    const data = deps(items);
    const result = await runCardSearch(request, data.dependencies);
    assert.equal(data.calls.length, 0);
    assert.equal(result.excluded, items.length);
    assert.equal(result.best, null);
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
        { cardCondition: "Heavily played" },
    ];
    for (const value of cases) assert.equal(inspectDetails(details(0, value), request, at.getTime()).excluded, true, JSON.stringify(value));
});

test("metadata omissions and contradictions stay candidates", async () => {
    const data = deps([summary(0), summary(1), summary(2)], [
        details(0, { aspects: { ...details(0).aspects, Language: "" } }),
        details(1, { title: "Pokemon Eevee Jungle 51/64 Unlimited Reverse Holo NM" }),
        details(2, { availability: "UNKNOWN" }),
    ]);
    const result = await runCardSearch(request, data.dependencies);
    assert.equal(result.best, null);
    assert.equal(result.candidates.length, 3);
    assert.ok(result.candidates.every(listing => listing.reasons.length));
});

test("broad name and any finish need narrowing", async () => {
    for (const inputRequest of [parseCardSearch({ name: "Eevee" }), parseCardSearch({ ...input, finish: "any" })]) {
        const data = deps([summary(0)]);
        const result = await runCardSearch(inputRequest, data.dependencies);
        assert.equal(result.best, null);
        assert.equal(result.candidates.length, 1);
    }
});

test("Any edition compares currently available editions and can recommend a single offer", async () => {
    const any = parseCardSearch({ ...input, edition: "any" });
    const single = await runCardSearch(any, deps([summary(0)]).dependencies);
    assert.equal(single.best?.id, id(0));
    const first = details(1, { price: 5, title: summary(1).title.replace("Unlimited", "1st Edition"), aspects: { ...details(1).aspects, Features: "1st Edition" } });
    const unknown = details(2, { price: 8, title: summary(2).title.replace("Unlimited ", ""), aspects: { ...details(2).aspects, Features: "" } });
    const result = await runCardSearch(any, deps([summary(0), { ...summary(1), title: first.title }, { ...summary(2), title: unknown.title }], [details(0), first, unknown]).dependencies);
    assert.equal(result.verified.length, 3);
    assert.equal(result.best?.id, id(1)); assert.equal(result.best?.total, 7);
    assert.match(result.best!.title, /1st Edition/);
    assert.match(result.notice, /Any edition compares available editions together/);
    assert.ok(result.verified.every(row => !row.reasons.some(reason => /Choose the printing/.test(reason))));
});

test("Any edition preserves edition contradictions and other matching safeguards", async () => {
    const any = parseCardSearch({ ...input, edition: "any" });
    const values = [
        details(0, { aspects: { ...details(0).aspects, Features: "1st Edition" } }),
        details(1, { title: summary(1).title + " stamped" }),
        details(2, { aspects: { ...details(2).aspects, Language: "" } }),
        details(3, { availability: "UNKNOWN" }),
        details(4, { seller: { username: "fixture", feedbackPercentage: 90, feedbackScore: 100 } }),
        details(5, { shipping: null }),
        details(6, { aspects: { ...details(6).aspects, "Card Number": "51/82" } }),
    ];
    const result = await runCardSearch(any, deps(values.map((_, index) => summary(index)), values).dependencies);
    assert.equal(result.best, null); assert.equal(result.verified.length, 0);
    assert.equal(result.candidates.length, 7); assert.equal(result.excluded, 0);
    assert.match(result.candidates.find(row => row.id === id(0))!.reasons.join(" "), /awaits photo review/);
});

test("selected Unlimited, 1st Edition and Shadowless remain enforced", () => {
    const labels = { unlimited: "Unlimited", "first-edition": "1st Edition", shadowless: "Shadowless" } as const;
    for (const edition of Object.keys(labels) as Array<keyof typeof labels>) {
        const selected = parseCardSearch({ name: "Mewtwo", number: "10/102", set: "Base Set", finish: "holo", edition });
        for (const stated of Object.keys(labels) as Array<keyof typeof labels>) {
            const listing = details(0, { title: `Pokemon Mewtwo Base Set 10/102 ${labels[stated]} Holo NM`,
                aspects: { "Card Name": "Mewtwo", "Card Number": "10/102", Set: "Base Set", Finish: "Holo", Language: "English", Edition: labels[stated] } });
            assert.equal(inspectDetails(listing, selected, at.getTime()).excluded, edition !== stated);
        }
        const unknown = details(0, { title: "Pokemon Mewtwo Base Set 10/102 Holo NM",
            aspects: { "Card Name": "Mewtwo", "Card Number": "10/102", Set: "Base Set", Finish: "Holo", Language: "English" } });
        assert.match(inspectDetails(unknown, selected, at.getTime()).reasons.join(" "), /selected printing is not confirmed/);
    }
});

test("Any condition can recommend a single matching offer or the cheapest damaged copy, keeping condition cautions", async () => {
    const any = parseCardSearch({ ...input, condition: "any" });
    const single = await runCardSearch(any, deps([summary(0)]).dependencies);
    assert.equal(single.best?.id, id(0));
    const damaged = details(1, { price: 5, cardCondition: "Damaged", title: summary(1).title.replace("NM", "Damaged"), conditionNotes: ["The card has a crease"] });
    const unknown = details(2, { price: 8, cardCondition: null });
    const result = await runCardSearch(any, deps([summary(0), summary(1), summary(2)], [details(0), damaged, unknown]).dependencies);
    assert.equal(result.best?.id, id(1));
    assert.equal(result.best?.total, 7);
    assert.equal(result.best?.condition, "Damaged");
    assert.match(result.best!.reasons.join(" "), /seller discloses damage/);
    assert.match(result.verified.find(row => row.id === id(2))!.reasons.join(" "), /condition is not confirmed/);
    assert.equal(result.verified.length, 3);
    assert.ok(result.verified.every(row => !row.reasons.some(reason => /Choose a condition/.test(reason))));
});

test("Any condition does not waive identity, special-printing, seller or availability blockers", async () => {
    const any = parseCardSearch({ ...input, condition: "any" });
    const values = [
        details(0, { aspects: { ...details(0).aspects, Language: "" } }),
        details(1, { title: summary(1).title + " stamped" }),
        details(2, { title: "Pokemon Eevee Jungle 51/64 Unlimited Reverse Holo" }),
        details(3, { availability: "UNKNOWN" }),
        details(4, { seller: { username: "fixture", feedbackPercentage: 90, feedbackScore: 100 } }),
        details(5, { aspects: { ...details(5).aspects, "Card Number": "51/82" } }),
    ];
    const result = await runCardSearch(any, deps(values.map((_, index) => summary(index)), values).dependencies);
    assert.equal(result.best, null);
    assert.equal(result.verified.length, 0);
    assert.equal(result.candidates.length, 6);
    assert.equal(result.excluded, 0);
});

test("selected Near mint and Lightly played still require seller condition and reject damage cautions", async () => {
    for (const condition of ["near-mint", "lightly-played"] as const) {
        const selected = parseCardSearch({ ...input, condition });
        const cardCondition = condition === "near-mint" ? "Near mint or better" : "Lightly played";
        const result = await runCardSearch(selected, deps([summary(0), summary(1)], [
            details(0, { cardCondition: null }),
            details(1, { cardCondition, conditionNotes: ["The card has a crease"] }),
        ]).dependencies);
        assert.equal(result.best, null);
        assert.equal(result.candidates.length, 2);
        assert.match(result.candidates[0]!.reasons.join(" "), /condition is not confirmed/);
        assert.match(result.candidates[1]!.reasons.join(" "), /seller discloses damage/);
    }
});

test("lightly played is a distinct condition bucket", () => {
    const lp = parseCardSearch({ ...input, condition: "lightly-played" });
    assert.equal(inspectDetails(details(0), lp, at.getTime()).excluded, true);
    assert.equal(inspectDetails(details(0, { cardCondition: "Lightly played" }), lp, at.getTime()).excluded, false);
});

test("grade matching requires the selected grader and exact grade", () => {
    const psa = parseCardSearch({ ...input, grader: "PSA", grade: "9" });
    const graded = details(0, { condition: "Graded", cardCondition: null, aspects: { ...details(0).aspects, "Professional Grader": "Professional Sports Authenticator (PSA)", Grade: "9" } });
    assert.deepEqual(inspectDetails(graded, psa, at.getTime()), { excluded: false, reasons: [] });
    assert.equal(inspectDetails({ ...graded, aspects: { ...graded.aspects, Grade: "10" } }, psa, at.getTime()).excluded, true);
    assert.equal(inspectDetails({ ...graded, aspects: { ...graded.aspects, "Professional Grader": "CGC" } }, psa, at.getTime()).excluded, true);
    assert.match(inspectDetails({ ...graded, aspects: { ...graded.aspects, Grade: "" } }, psa, at.getTime()).reasons.join(" "), /exact grade/);
});

test("damage disclosures and grade qualifiers require review", () => {
    assert.match(inspectDetails(details(0, { conditionNotes: ["Seller description: the card has a crease"] }), request, at.getTime()).reasons.join(" "), /damage/);
    const psa = parseCardSearch({ ...input, grader: "PSA", grade: "9" });
    const result = inspectDetails(details(0, { title: summary(0).title + " PSA 9 OC", condition: "Graded", cardCondition: null,
        aspects: { ...details(0).aspects, "Professional Grader": "PSA", Grade: "9" } }), psa, at.getTime());
    assert.match(result.reasons.join(" "), /qualifier/);
});

test("number prefixes and denominator conflicts remain distinct", () => {
    assert.equal(inspectDetails(details(0, { aspects: { ...details(0).aspects, "Card Number": "TG51/TG64" } }), request, at.getTime()).excluded, true);
    assert.equal(inspectDetails(details(0, { title: "Pokemon Eevee Jungle 51/82 Unlimited Non-Holo NM" }), request, at.getTime()).excluded, true);
    const partial = details(0, { title: "Pokemon Eevee Jungle #51 Unlimited Non-Holo NM", aspects: { ...details(0).aspects, "Card Number": "51" } });
    assert.match(inspectDetails(partial, request, at.getTime()).reasons.join(" "), /exact card number/);
});

test("ended, changed and missing items are excluded after refresh", async () => {
    const data = deps([summary(0), summary(1), summary(2)], [], { details: async selected => {
        if (selected === id(0)) return details(0, { availability: "UNAVAILABLE" });
        if (selected === id(1)) return details(99);
        throw new EbayError("not found", 404);
    } });
    const result = await runCardSearch(request, data.dependencies);
    assert.equal(result.excluded, 3);
    assert.equal(result.best, null);
});

test("a provider failure stops additional detail spending and never promotes unrefreshed summaries", async () => {
    let calls = 0;
    const data = deps(Array.from({ length: 10 }, (_, n) => summary(n)), [], { details: async () => { calls++; throw new Error("upstream"); } });
    const result = await runCardSearch(request, data.dependencies);
    assert.equal(calls, DETAIL_CONCURRENCY);
    assert.equal(result.detailAttempts, DETAIL_CONCURRENCY);
    assert.equal(result.detailChecks, 0);
    assert.equal(result.best, null);
    assert.equal(result.candidates.length, 10);
    assert.equal(result.candidates.filter(item => item.detailStatus === "unavailable").length, 4);
    assert.equal(result.candidates.filter(item => item.detailStatus === "summary").length, 6);
    assert.equal(result.partialReason, "provider-unavailable");
    assert.match(result.notice, /Further detail checks stopped/);
});

test("detail deadline returns completed offers even when an in-flight dependency ignores cancellation", async () => {
    assert.equal(DETAIL_WORK_BUDGET_MS, 60_000);
    const deadline = new AbortController();
    const calls: string[] = [];
    const pending = new Map<string, (value: ListingDetails) => void>();
    const data = deps(Array.from({ length: 8 }, (_, n) => summary(n)), [], {
        detailDeadline: milliseconds => { assert.equal(milliseconds, 60_000); return deadline.signal; },
        details: async (selected, signal) => {
            calls.push(selected);
            assert.equal(signal, deadline.signal);
            return new Promise<ListingDetails>(resolve => { pending.set(selected, resolve); });
        },
    });
    const work = runCardSearch(request, data.dependencies);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, 4);
    pending.get(id(0))!(details(0));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, 5);
    deadline.abort(new DOMException("Detail time limit", "TimeoutError"));
    const result = await work;
    assert.equal(result.partialReason, "detail-time-limit");
    assert.equal(result.best?.id, id(0));
    assert.equal(result.verified.length, 1);
    assert.equal(result.detailChecks, 1);
    assert.equal(result.detailAttempts, 5);
    assert.equal(result.candidates.length, 7);
    assert.equal(result.candidates.filter(item => item.detailStatus === "timed-out").length, 4);
    assert.equal(result.candidates.filter(item => item.detailStatus === "summary").length, 3);
    assert.ok(result.candidates.every(item => item.detailsCheckedAt === null));
    assert.match(result.notice, /60-second time limit/);
    pending.get(id(1))!(details(1, { price: 1 }));
    await Promise.resolve();
    assert.equal(result.best?.id, id(0), "A late response cannot change the returned recommendation");
    assert.equal(calls.length, 5);
});

test("an exhausted detail budget dispatches nothing, and user cancellation still rejects", async () => {
    const deadline = new AbortController();
    deadline.abort(new DOMException("Detail time limit", "TimeoutError"));
    const data = deps([summary(0)], [], { detailDeadline: () => deadline.signal });
    const result = await runCardSearch(request, data.dependencies);
    assert.equal(result.partialReason, "detail-time-limit");
    assert.equal(result.detailChecks, 0);
    assert.equal(data.calls.length, 0);
    assert.equal(result.best, null);
    const user = new AbortController(), simultaneousDeadline = new AbortController();
    const interrupted = deps([summary(0), summary(1)], [], {
        detailDeadline: () => simultaneousDeadline.signal,
        details: async (_selected, combined) => {
            assert.notEqual(combined, user.signal);
            user.abort(); simultaneousDeadline.abort();
            return new Promise<ListingDetails>(() => {});
        },
    });
    await assert.rejects(runCardSearch(request, interrupted.dependencies, user.signal), { name: "AbortError" });
});

test("cancellation stops collection before the next paid call", async () => {
    const controller = new AbortController();
    let calls = 0;
    const data = deps([summary(0), summary(1)], [], { details: async () => { calls++; controller.abort(); return details(0); } });
    await assert.rejects(runCardSearch(request, data.dependencies, controller.signal), { name: "AbortError" });
    assert.equal(calls, 1);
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
    assert.equal(inspectDetails({ ...value, aspects: { ...value.aspects, Set: "151 Japanese" } }, modern, at.getTime()).excluded, true);
});

test("owner forms and special printings cannot silently win standard-card comparisons", () => {
    assert.match(inspectDetails(details(0, { seller: { username: "review-needed", feedbackPercentage: 0, feedbackScore: 84 } }), request, at.getTime()).reasons.join(" "), /Seller feedback/);
    assert.match(inspectDetails(details(0, { title: summary(0).title + " 30th Anniversary" }), request, at.getTime()).reasons.join(" "), /special printing/);
    for (const title of ["Pokemon Misty's Eevee Jungle 51/64 Unlimited Non-Holo NM", "Pokemon Team Rocket's Eevee Jungle 51/64 Unlimited Non-Holo NM", "Pokemon Dark Eevee Jungle 51/64 Unlimited Non-Holo NM"])
        assert.equal(inspectDetails(details(0, { title, aspects: { ...details(0).aspects, "Card Name": "", Character: "Eevee" } }), request, at.getTime()).excluded, true);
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
    assert.equal(inspectDetails(details(0, { title: summary(0).title + " TAG 10" }), request, at.getTime()).excluded, true);
});

test("title wear contradictions demote but negated damage and binder-copy wording do not", async () => {
    assert.match(inspectDetails(details(0, { title: summary(0).title + " DAMAGED LP" }), request, at.getTime()).reasons.join(" "), /damage/);
    assert.deepEqual(inspectDetails(details(0, { conditionNotes: ["Seller description: no dents or creases"] }), request, at.getTime()), { excluded: false, reasons: [] });
    const data = deps([{ ...summary(0), title: summary(0).title + " binder copy" }]);
    assert.ok((await runCardSearch(request, data.dependencies)).best);
});

test("an interrupted detail pass retains the best checked offer and explicitly marks partial coverage", async () => {
    const data = deps([summary(0), summary(1)], [], { details: async selected => {
        if (selected === id(0)) return details(0);
        throw new Error("budget storage unavailable");
    } });
    const result = await runCardSearch(request, data.dependencies);
    assert.equal(result.verified.length, 1);
    assert.equal(result.best?.id, id(0));
    assert.equal(result.partialReason, "provider-unavailable");
    assert.match(result.notice, /Further detail checks stopped/);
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
        assert.equal(inspectDetails({ ...observed, aspects: { ...observed.aspects, "Card Name": cardName } }, pikachu, at.getTime()).excluded, true, cardName);
    }
    assert.match(inspectDetails({ ...observed, aspects: { ...observed.aspects, Finish: "" } }, pikachu, at.getTime()).reasons.join(" "), /finish is not confirmed/);
});

test("holofoil aliases preserve reverse and non-holo distinctions", () => {
    for (const [finish, declared] of [["holo", "Holofoil"], ["reverse-holo", "Reverse Holofoil"], ["non-holo", "Non-Holofoil"]] as const) {
        const selected = parseCardSearch({ ...input, finish });
        const value = details(0, { title: "Pokemon Eevee Jungle 51/64 Unlimited NM", aspects: { ...details(0).aspects, Finish: declared } });
        assert.deepEqual(inspectDetails(value, selected, at.getTime()), { excluded: false, reasons: [] });
        const different = parseCardSearch({ ...input, finish: finish === "holo" ? "reverse-holo" : "holo" });
        assert.equal(inspectDetails(value, different, at.getTime()).excluded, true);
    }
});

test("seller language labels reach photo review without becoming supported English matches", async () => {
    const languages = ["Japanese", "JPN", "Korean", "Chinese", "German", "French", "Italian", "Spanish", "Portuguese"];
    const items = [...languages.map((language, index) => ({ ...summary(index), title: summary(index).title + ` ${language}` })), summary(20)];
    const data = deps(items, items.map((item, index) => details(index === languages.length ? 20 : index, { title: item.title })));
    const result = await runCardSearch(request, data.dependencies);
    assert.equal(data.calls.length, languages.length + 1);
    assert.equal(result.detailChecks, languages.length + 1);
    assert.equal(result.excluded, 0);
    assert.equal(result.candidates.length, languages.length);
    assert.equal(result.best?.id, id(20));
});

test("plain Charizard discovers relevant ex, V and Radiant cards without choosing a cross-printing winner", async () => {
    const titles = ["Pokemon Charizard ex 125/197 Holo NM", "Pokemon Charizard V 019/189 NM", "Pokemon Radiant Charizard 011/078 NM"];
    const items = titles.map((title, n) => ({ ...summary(n), title }));
    const values = titles.map((title, n) => details(n, { title, aspects: { "Card Name": ["Charizard ex", "Charizard V", "Radiant Charizard"][n], Language: "English", Finish: "Holo" } }));
    const data = deps(items, values, { search: async parameters => {
        assert.equal(parameters.get("sort"), null, "Use eBay relevance for a name-only search rather than the cheapest code-card page");
        return { itemSummaries: items, total: 5000 };
    } });
    const result = await runCardSearch(parseCardSearch({ name: "charizard" }), data.dependencies);
    assert.equal(result.mode, "discovery");
    assert.equal(result.detailChecks, 3);
    assert.equal(result.candidates.length, 3);
    assert.equal(result.best, null);
    assert.equal(result.verified.length, 0);
});

test("specific Charizard metadata mismatches stay candidates until photo identity establishes the form", async () => {
    const titles = ["Pokemon Charizard ex 125/197 Holo NM", "Pokemon Charizard V 019/189 NM", "Pokemon Charizard 4/102 Base Set Holo NM"];
    const items = titles.map((title, n) => ({ ...summary(n), title }));
    const values = titles.map((title, n) => details(n, { title, aspects: { "Card Name": ["Charizard ex", "Charizard V", "Charizard"][n], Language: "English", Finish: "Holo", "Card Number": ["125/197", "019/189", "4/102"][n], Set: ["Obsidian Flames", "Darkness Ablaze", "Base Set"][n] } }));
    const broad = await runCardSearch(parseCardSearch({ name: "Charizard ex" }), deps(items, values).dependencies);
    assert.deepEqual(broad.candidates.map(item => item.id), [id(0), id(1), id(2)]);
    const exact = deps(items, values, { search: async parameters => {
        assert.equal(parameters.get("sort"), parameters.has("aspect_filter") ? "price" : null);
        return { itemSummaries: items };
    } });
    const result = await runCardSearch(parseCardSearch({ name: "Charizard", number: "4/102", set: "Base Set", finish: "holo" }), exact.dependencies);
    assert.equal(result.searchesCompleted, 2);
    assert.equal(exact.calls.length, 3);
    assert.ok(result.candidates.filter(item => item.id !== id(2)).every(item => item.reasons.includes("Card identity awaits photo review.")));
});

test("broad Charizard discovery still rejects code-only offers, lots and variations", async () => {
    const titles = ["Charizard ex Box Unused Code Pokemon TCG Online Trading Card Via Messaged", "Charizard Codes EMAILED", "Charizard PTCGL", "Charizard lot of 4", "Charizard proxy", "Charizard ex 125/197 NM"];
    const items = titles.map((title, n) => ({ ...summary(n), title }));
    items.push({ ...summary(6), title: "Charizard choose your card", itemGroupType: "SELLER_DEFINED_VARIATIONS" });
    items.push({ ...summary(7), title: "Charizard Pokemon Card FULL ART Display Art Card" });
    items.push({ ...summary(8), title: "Charizard GEM MINT 10", condition: "Graded" });
    const data = deps(items, [details(5, { title: titles[5], aspects: { "Card Name": "Charizard ex", Language: "English" } })]);
    const result = await runCardSearch(parseCardSearch({ name: "charizard" }), data.dependencies);
    assert.deepEqual(data.calls, [id(5), id(8)]);
    assert.equal(result.candidates.length, 2);
    assert.equal(result.best, null);
});

test("requested year and edition reach eBay and conflicting seller years are rejected", async () => {
    const request = parseCardSearch({ ...input, year: 1999 });
    const item = details(0, { aspects: { ...details(0).aspects, "Year Manufactured": "2020" } });
    assert.equal(inspectDetails(item, request, Date.now()).excluded, true);
    const data = deps([], []);
    const queries: string[] = [];
    const result = await runCardSearch(request, { ...data.dependencies, search: async parameters => {
        queries.push(parameters.get("q")!); return { itemSummaries: [] };
    } });
    assert.equal(result.searchesCompleted, 2);
    assert.match(queries[0], /1999/); assert.match(queries[0], /unlimited/);
    assert.doesNotMatch(queries[1], /1999|unlimited/);
    assert.match(queries[1], /Eevee 51\/64 Jungle/);
});

test("hit points are not heavy play and seller wear labels cannot preempt actual condition review", async () => {
    const healthy = details(0, { title: summary(0).title + " 120 HP" });
    assert.equal(inspectDetails(healthy, request, at.getTime()).reasons.length, 0);
    const data = deps([{ ...summary(0), title: healthy.title }, { ...summary(1), title: summary(1).title + " — HP" }, { ...summary(2), title: summary(2).title + " MP to HP" }],
        [healthy, details(1, { title: summary(1).title + " — HP" }), details(2, { title: summary(2).title + " MP to HP" })]);
    const result = await runCardSearch(request, data.dependencies);
    assert.equal(data.calls.length, 3); assert.equal(result.best?.id, id(0));
    assert.equal(result.candidates.length, 2);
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

test("only maximum item price reaches eBay; total minimum never becomes an item minimum", async () => {
    for (const bounds of [{ minPrice: 10 }, { maxPrice: 20 }, { minPrice: 10, maxPrice: 20 }, { maxPrice: 0 }]) {
        const selected = parseCardSearch({ ...input, ...bounds });
        await runCardSearch(selected, deps([], [], { search: async parameters => {
            const filter = parameters.get("filter")!;
            if (selected.maxPrice === null) assert.doesNotMatch(filter, /price:/);
            else assert.ok(filter.includes(`price:[..${selected.maxPrice.toFixed(2)}],priceCurrency:USD`), filter);
            assert.doesNotMatch(filter, /price:\[10/);
            assert.equal(parameters.get("limit"), "200");
            return { itemSummaries: [] };
        } }).dependencies);
    }
});

test("inclusive total bounds count shipping and choose a winner only within the range", async () => {
    const selected = parseCardSearch({ ...input, minPrice: 10, maxPrice: 12 });
    const values = [details(0, { price: 8, shipping: 2 }), details(1, { price: 10, shipping: 2 }),
        details(2, { price: 8, shipping: 1.99 }), details(3, { price: 10, shipping: 2.01 })];
    const result = await runCardSearch(selected, deps(values.map((_, index) => summary(index)), values).dependencies);
    assert.deepEqual(result.verified.map(listing => listing.id), [id(0), id(1)]);
    assert.equal(result.best?.id, id(0));
    assert.deepEqual(result.priceRange, { minPrice: 10, maxPrice: 12 });
    assert.equal(result.priceExcluded, 2);
    assert.equal(result.excluded, 2);
    assert.match(result.notice, /item price plus quoted shipping, before tax/);
});

test("fresh totals rescue stale below-minimum, above-maximum and unknown summary quotes", async () => {
    const selected = parseCardSearch({ ...input, minPrice: 10, maxPrice: 15 });
    const items = [summary(0, 1, 0), summary(1, 100, 50), { ...summary(2), shippingOptions: [] }, summary(3, 10, 2)];
    const values = [details(0, { price: 8, shipping: 2 }), details(1, { price: 12, shipping: 3 }),
        details(2, { price: 10, shipping: 1 }), details(3, { price: 12, shipping: 4 })];
    const data = deps(items, values);
    const result = await runCardSearch(selected, data.dependencies);
    assert.equal(data.calls.length, 4);
    assert.deepEqual(result.verified.map(listing => listing.id), [id(0), id(2), id(1)]);
    assert.equal(result.priceExcluded, 1);
});

test("budgeted searches omit unknown and wrong-destination totals", async () => {
    const selected = parseCardSearch({ ...input, maxPrice: 100 });
    const data = deps([summary(0), summary(1), summary(2)], [details(0, { shipping: null }), details(1, { price: null }), details(2, { shippingDestination: "90210" })]);
    const result = await runCardSearch(selected, data.dependencies);
    assert.equal(result.verified.length + result.candidates.length, 0);
    assert.equal(result.priceExcluded, 3);
    assert.equal(result.best, null);
    const unrestricted = await runCardSearch(request, data.dependencies);
    assert.equal(unrestricted.candidates.length, 3);
    assert.equal(unrestricted.priceRange, undefined);
});

test("detail checks prioritize known in-range totals, then unknown quotes before stale out-of-range quotes", async () => {
    const items = [...Array.from({ length: 20 }, (_, n) => summary(n, 1, 0)), summary(20, 20, 0), summary(21, 30, 0), { ...summary(22, 25), shippingOptions: [] }];
    const data = deps(items, [details(20, { price: 18, shipping: 2 }), details(22, { price: 22, shipping: 3 })]);
    const result = await runCardSearch(parseCardSearch({ ...input, minPrice: 20, maxPrice: 25 }), data.dependencies);
    assert.equal(result.detailChecks, 23);
    assert.deepEqual(data.calls.slice(0, 2), [id(20), id(22)]);
    assert.equal(new Set(data.calls).size, 23);
    assert.deepEqual(result.verified.map(listing => listing.id), [id(20), id(22)]);
    assert.equal(result.candidates.length, 0);
    assert.equal(result.best?.id, id(20));
    assert.equal(result.priceExcluded, 21);
});

test("in-range summaries outside the detail cap remain labeled candidates and unknown quotes remain excluded", async () => {
    const items = [...Array.from({ length: 45 }, (_, n) => summary(n, 20 + n / 10, 0)), { ...summary(45), shippingOptions: [] }];
    const values = Array.from({ length: 45 }, (_, n) => details(n, { price: 20 + n / 10, shipping: 0 }));
    const data = deps(items, values);
    const result = await runCardSearch(parseCardSearch({ ...input, minPrice: 20, maxPrice: 25 }), data.dependencies);
    assert.equal(result.detailChecks, 40);
    assert.equal(new Set(data.calls).size, 40);
    assert.equal(result.candidates.length, 5);
    assert.ok(result.candidates.every(listing => !data.calls.includes(listing.id) && listing.detailStatus === "summary"));
    assert.equal(result.priceExcluded, 1);
});

test("anniversary copies remain candidates and cannot win even inside the price range", async () => {
    const anniversary = details(0, { title: summary(0).title + " 30th Anniversary", price: 10, shipping: 2 });
    const result = await runCardSearch(parseCardSearch({ ...input, minPrice: 10, maxPrice: 15 }),
        deps([{ ...summary(0), title: anniversary.title }], [anniversary]).dependencies);
    assert.equal(result.best, null);
    assert.equal(result.verified.length, 0);
    assert.equal(result.candidates.length, 1);
    assert.match(result.candidates[0].reasons.join(" "), /awaits photo review/);
});

test("observed anniversary Charizard with zero seller feedback never wins an exact 1999 Base Set search", async () => {
    const selected = parseCardSearch({ name: "Charizard", year: 1999, number: "4/102", set: "Base Set", finish: "holo",
        edition: "unlimited", condition: "near-mint", grader: "raw", minPrice: 20, maxPrice: 40 });
    const title = "Pokemon 30th Anniversary Charizard 4/102";
    const copy = details(0, { title, price: 29, shipping: 0,
        seller: { username: "review-required", feedbackPercentage: 0, feedbackScore: 84 },
        aspects: { "Card Name": "Charizard", "Card Number": "4/102", Set: "Base Set", "Year Manufactured": "1999",
            Finish: "Holo", Features: "Unlimited", Language: "English" } });
    const data = deps([{ ...summary(0, 29, 0), title }], [copy]);
    const result = await runCardSearch(selected, data.dependencies);
    assert.equal(result.detailChecks, 1);
    assert.equal(result.best, null);
    assert.equal(result.verified.length, 0);
    assert.equal(result.candidates.length, 1);
    assert.equal(result.candidates[0].total, 29);
    assert.match(result.candidates[0].reasons.join(" "), /Seller feedback is below 95%/);
    assert.match(result.candidates[0].reasons.join(" "), /awaits photo review/);
});

test("complementary retrieval includes higher-price copies and missing-language metadata without inventing union totals", async () => {
    const cheap = Array.from({ length: 200 }, (_, n) => summary(n, 10 + n / 10, 0));
    const relevant = Array.from({ length: 200 }, (_, n) => summary(200 + n, 200 + n * 100, 0));
    const queries: URLSearchParams[] = [], refreshed: string[] = [];
    const result = await runCardSearch(request, deps([], [], {
        search: async parameters => {
            queries.push(parameters);
            if (parameters.has("sort")) {
                assert.equal(parameters.get("sort"), "price");
                assert.match(parameters.get("aspect_filter")!, /English/);
                return { itemSummaries: cheap, total: 500 };
            }
            assert.equal(parameters.get("aspect_filter"), null, "Missing seller language metadata must remain discoverable");
            return { itemSummaries: relevant, total: 800 };
        },
        details: async selected => {
            refreshed.push(selected);
            const n = Number(selected.split("|")[1]) - 120000000000;
            return details(n, { price: n < 200 ? 10 + n / 10 : 200 + (n - 200) * 100, shipping: 0,
                aspects: { ...details(n).aspects, Language: n >= 200 ? "" : "English" } });
        },
    }).dependencies);
    assert.equal(queries.length, 2);
    assert.equal(result.searched, 400);
    assert.equal(result.totalFound, 800, "Overlapping query totals cannot be added together");
    assert.equal(result.detailAttempts, 40);
    assert.equal(result.detailChecks, 40);
    assert.ok(refreshed.includes(id(0)), "Include low delivered prices");
    assert.ok(refreshed.includes(id(200)), "Include the relevance page early");
    assert.ok(refreshed.includes(id(399)), "No arbitrary price ceiling excludes an expensive potential cleaner copy");
    const expensive = result.candidates.find(item => item.id === id(399));
    assert.equal(expensive?.detailStatus, "refreshed");
    assert.match(expensive!.reasons.join(" "), /language is not confirmed/);
});

test("one failed search query preserves completed retrieval and still refreshes its listings", async () => {
    const result = await runCardSearch(request, deps([], [], { search: async parameters => {
        if (!parameters.has("sort")) throw new Error("secondary unavailable");
        return { itemSummaries: [summary(0)], total: 1 };
    } }).dependencies);
    assert.equal(result.searchesAttempted, 2);
    assert.equal(result.searchesCompleted, 1);
    assert.equal(result.detailChecks, 1);
    assert.equal(result.verified[0]?.detailStatus, "refreshed");
    assert.equal(result.partialReason, "provider-unavailable");
});

test("a search accounting/storage failure preserves summaries but never starts replacement detail work", async () => {
    const data = deps([], [], { search: async parameters => {
        if (!parameters.has("sort")) throw new StorageUnavailableError();
        return { itemSummaries: [summary(0)], total: 1 };
    } });
    const result = await runCardSearch(request, data.dependencies);
    assert.equal(data.calls.length, 0);
    assert.equal(result.detailAttempts, 0);
    assert.equal(result.detailChecks, 0);
    assert.equal(result.candidates[0].detailStatus, "summary");
    assert.equal(result.partialReason, "provider-unavailable");
});

test("four detail workers preserve out-of-order results and never exceed the concurrency limit", async () => {
    let active = 0, peak = 0;
    const pending = new Map<string, () => void>();
    const resultPromise = runCardSearch(request, deps(Array.from({ length: 9 }, (_, n) => summary(n)), [], {
        details: selected => new Promise<ListingDetails>(resolve => {
            active++; peak = Math.max(peak, active);
            pending.set(selected, () => { active--; pending.delete(selected); resolve(details(Number(selected.split("|")[1]) - 120000000000)); });
        }),
    }).dependencies);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(active, 4);
    for (let pass = 0; pass < 9 && pending.size; pass++) {
        const finish = [...pending.values()].at(-1)!; finish();
        await new Promise(resolve => setImmediate(resolve));
    }
    const result = await resultPromise;
    assert.equal(peak, 4);
    assert.equal(active, 0);
    assert.equal(result.detailChecks, 9);
    assert.equal(result.detailAttempts, 9);
    assert.equal(new Set(result.verified.map(item => item.id)).size, 9);
    assert.ok(result.verified.every(item => item.detailsCheckedAt === at.toISOString()));
    assert.ok(result.timings!.totalMs >= result.timings!.summariesMs);
});

test("fresh details expose the full seller gallery, preserve order, and select only supplied higher-resolution URLs", async () => {
    const frontSmall = "https://i.ebayimg.com/images/g/front/s-l225.jpg", frontLarge = "https://i.ebayimg.com/images/g/front/s-l1600.jpg";
    const remaining = Array.from({ length: 7 }, (_, n) => `https://i.ebayimg.com/images/g/view${n}/s-l1600.jpg`);
    const images = [frontSmall, ...remaining, frontLarge, remaining[2], "http://i.ebayimg.com/a.jpg", "https://example.com/card.jpg", "https://user:secret@i.ebayimg.com/photo.jpg", "https://i.ebayimg.com:8443/a.jpg"];
    const result = await runCardSearch(request, deps([summary(0)], [details(0, { images })]).dependencies);
    const listing = result.verified[0]!;
    assert.deepEqual(listing.images, [frontLarge, ...remaining]);
    assert.equal(listing.image, frontLarge);
    assert.equal(listing.images!.length, 8, "Gallery must not inherit the AI image limit");
    assert.equal(listing.detailStatus, "refreshed");
    assert.equal(listing.detailsCheckedAt, at.toISOString());
    assert.match(listing.sourceFingerprint!, /^[a-f0-9]{64}$/);
    assert.ok(!listing.reasons.some(reason => /not been refreshed/.test(reason)));
});

test("summary-only photos remain explicitly unrefreshed and never gain a details timestamp", async () => {
    const expired = new AbortController(); expired.abort();
    const item = summary(0);
    const result = await runCardSearch(request, deps([item], [], { detailDeadline: () => expired.signal }).dependencies);
    assert.equal(result.detailAttempts, 0);
    assert.equal(result.detailChecks, 0);
    assert.equal(result.candidates[0].detailStatus, "summary");
    assert.equal(result.candidates[0].detailsCheckedAt, null);
    assert.deepEqual(result.candidates[0].images, [item.image!.imageUrl]);
    assert.equal(result.candidates[0].sourceFingerprint, undefined);
});

test("on-demand gallery rejects invalid IDs, untrusted fields and invalid search criteria before provider work", async () => {
    const valid = { listingId: id(0), searchId: "657a7832-dbad-4af6-ae37-4db39da888ae", criteria: input };
    for (const value of [null, [], { ...valid, listingId: "https://example.com" }, { ...valid, searchId: "" },
        { ...valid, url: "https://example.com" }, { ...valid, forceFresh: true }, { ...valid, criteria: { name: "" } }])
        await assert.rejects(getSearchListingDetails(value), SearchInputError);
});
