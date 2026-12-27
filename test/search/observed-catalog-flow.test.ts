import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createSearchPlanner } from "../../server/search/plan.ts";
import { createSearchInterpreter } from "../../server/search/interpret.ts";
import { resolveCatalog, type CatalogResolution } from "../../server/search/catalog/catalog.ts";
import { resolveObservedIdentity } from "../../server/search/catalog/observed-catalog.ts";
import { parseCardSearch, runCardSearch, type SearchItem } from "../../server/search/card-search.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import type { PrintingAssessment } from "../../shared/listing-review.ts";
import { withProviderContext } from "../../server/lib/provider-context.ts";
import { priceResearchSummary } from "../../server/pricing/research-budget.ts";

const observed = { name: "Shining Magikarp", number: "66/64", finish: "holo", language: "English" } as const;
const catalogSet = { id: 88001, name: "Neo Revelation", language: "English" };
const catalogCard = { id: 88002, name: observed.name, number: "66", total_set_number: "64", set: catalogSet };

test("forty concurrent photographed identities share each real catalog transport and reuse warm evidence", async t => {
    const oldKey = process.env.PKMNPRICES_API_KEY, oldStorage = process.env.POKEMON_FLIPPER_STORAGE;
    process.env.PKMNPRICES_API_KEY = "offline-observed-catalog-fixture";
    process.env.POKEMON_FLIPPER_STORAGE = "file";
    t.after(() => {
        if (oldKey === undefined) delete process.env.PKMNPRICES_API_KEY; else process.env.PKMNPRICES_API_KEY = oldKey;
        if (oldStorage === undefined) delete process.env.POKEMON_FLIPPER_STORAGE; else process.env.POKEMON_FLIPPER_STORAGE = oldStorage;
    });
    const calls: string[] = [];
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : input);
        assert.equal(url.hostname, "api.pkmnprices.com", "Unexpected transport must never leave this offline fixture");
        calls.push(url.pathname);
        const value = url.pathname === "/v1/cards" ? { data: [catalogCard], pagination: { page: 1, per_page: 8, total: 1, total_pages: 1, next_cursor: null } }
            : url.pathname === "/v1/sets/88001" ? catalogSet
            : url.pathname === "/v1/cards/88002" ? { ...catalogCard, prices: [{ variant: "Holofoil" }] } : null;
        assert.ok(value, `Unexpected fixture path ${url.pathname}`);
        return Response.json(value, { headers: { "x-credits-charged": "1" } });
    });
    const searchId = randomUUID();
    const found = await withProviderContext({ searchId }, () => Promise.all(Array.from({ length: 40 }, () => resolveObservedIdentity(observed))));
    assert.equal(found.length, 40); assert.ok(found.every(value => value.status === "matched" && value.candidates[0]?.set === "Neo Revelation"));
    assert.deepEqual(calls, ["/v1/cards", "/v1/sets/88001", "/v1/cards/88002"]);
    const usage = await priceResearchSummary(searchId);
    assert.equal(usage?.used, 3); assert.equal(usage?.completed, 3); assert.equal(usage?.pending, 0);
    await withProviderContext({ searchId }, () => resolveObservedIdentity(observed));
    assert.equal(calls.length, 3, "Warm identity resolution must not repeat accepted metadata work");
    assert.equal((await priceResearchSummary(searchId))?.used, 3);
});

test("name-only intent reaches listing photos and keeps original and Celebrations identities separate", async () => {
    let interpreted = 0;
    const planner = createSearchPlanner({ interpret: createSearchInterpreter({ interpret: async () => {
        interpreted++;
        return { name: observed.name, number: null, set: null, year: null, finish: null, edition: null, grader: null, grade: null, condition: null, unsupported: [] };
    } }), catalog: query => resolveCatalog(query, { preferred: null, ready: async () => {}, read: async () => null, write: async () => {},
        // Original and Celebrations printings share this name: a name alone stays unresolved and buys no card details.
        fetch: async address => { assert.equal(new URL(address).pathname, "/v2/en/cards", "A broad name must not fetch card details");
            return [{ id: "neo3-66", name: observed.name, localId: "66" }, { id: "cel25c-66", name: observed.name, localId: "66" }]; } }) });
    const plan = await planner({ input: "shining magikarp", overrides: { condition: "any", maxPrice: "" } });
    assert.equal(interpreted, 1); assert.equal(plan.requiresReview, false);
    assert.equal(plan.criteria.number, ""); assert.equal(plan.criteria.set, "");
    const ids = ["v1|120000088001|0", "v1|120000088002|0"];
    const at = new Date("2026-11-27T18:00:00Z");
    const summaries: SearchItem[] = ids.map((itemId, n) => ({ itemId, title: "Shining Magikarp Neo Revelation 66/64", buyingOptions: ["FIXED_PRICE"],
        price: { value: "100", currency: "USD" }, image: { imageUrl: `https://i.ebayimg.com/images/g/offline-fixture${n}/s-l1600.jpg` }, additionalImages: [{ imageUrl: `https://i.ebayimg.com/images/g/back${n}/s-l1600.jpg` }] }));
    const details: ListingDetails[] = ids.map((id, n) => ({ id, title: summaries[0]!.title, url: `https://www.ebay.com/itm/${id.split("|")[1]}`,
        images: [`https://i.ebayimg.com/images/g/offline-fixture${n}/s-l1600.jpg`, `https://i.ebayimg.com/images/g/back${n}/s-l1600.jpg`], price: 100, shipping: 0, shippingDestination: "60601",
        buyingOption: "FIXED_PRICE", bids: 0, endTime: null, seller: null, condition: "Ungraded", cardCondition: "Near mint or better", conditionNotes: [],
        availability: "ACTIVE", retrievedAt: at.toISOString(), aspects: { "Card Name": observed.name, Set: "Neo Revelation", "Card Number": "66/64" } }));
    const retrieval = await runCardSearch(parseCardSearch(plan.criteria), { search: async query => {
        assert.match(query.get("q")!, /Shining Magikarp/); return { itemSummaries: summaries, total: 2 };
    }, details: async id => details.find(item => item.id === id)!, now: () => at, searchId: () => randomUUID(), destination: () => "60601", quoteShipping: () => 0 });
    assert.equal(retrieval.searched, 2);
    const candidates = [...retrieval.verified, ...retrieval.candidates];
    assert.equal(candidates.length, 2);
    const catalog: CatalogResolution = { status: "ambiguous", truncated: false, candidates: [
        { catalogId: "neo3-66", name: observed.name, number: "66/64", set: "Neo Revelation", year: 2001, finishes: ["holo"], sourceUrl: "https://api.tcgdex.net/v2/en/cards/neo3-66" },
        { catalogId: "cel25c-66", name: observed.name, number: "66/64", set: "Celebrations: Classic Collection", year: 2021, finishes: ["holo"], sourceUrl: "https://api.tcgdex.net/v2/en/cards/cel25c-66" },
    ] };
    const identities = await Promise.all(candidates.map(listing => {
        const isCelebrations = listing.id === ids[1];
        const printingAssessment: PrintingAssessment = { release: isCelebrations ? "celebrations" : "other", edition: null, confidence: "high", observations: [
            { feature: "anniversary-mark", value: isCelebrations ? "present" : "absent", photoIndices: [1], evidence: isCelebrations ? "The clear front has a printed Pikachu 25th logo." : "The clear front has no anniversary logo." },
            { feature: "front-layout", value: "present", photoIndices: [1], evidence: "The complete front is visible." },
        ] };
        return resolveObservedIdentity({ ...observed, sellerSet: "Neo Revelation", printingAssessment }, { catalog: async () => structuredClone(catalog) });
    }));
    assert.ok(identities.every(value => value.status === "matched"));
    assert.deepEqual(identities.map(value => value.candidates[0]!.set).sort(), ["Celebrations: Classic Collection", "Neo Revelation"]);
    assert.equal(plan.criteria.number, "", "Photographed identities must not silently replace the original user intent");
});
