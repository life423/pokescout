import test from "node:test";
import assert from "node:assert/strict";
import { resolvePkmnPricesCatalog } from "../../server/search/pkmnprices-catalog.ts";
import { loadDealMarketComparisons } from "../../server/search/deal-evaluation.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { finalistForecast } from "../../server/value/market-evidence.ts";

const now = "2026-12-21T12:00:00Z";
const dual = ["1st Edition Holofoil", "Unlimited Holofoil"];

async function run(labels: string[], edition = "unlimited", set = "Base Set", finish = "holo", rarity = "Rare") {
    const card = { id: 1, name: "Mewtwo", number: "10", total_set_number: "102", set: { id: 1, name: set }, rarity,
        prices: labels.map(variant => ({ variant })) };
    const exact = parseCardSearch({ name: card.name, set, number: "10/102", edition, finish, condition: "any" });
    const variants: string[] = [];
    const calls: string[] = [];
    const get = async (path: string) => {
        calls.push(path);
        if (path.startsWith("/cards?")) return { data: [card], pagination: { total: 1, total_pages: 1 } };
        if (path === "/sets/1") return { ...card.set, language: "English" };
        if (path === "/cards/1?currency=usd") return card;
        const variant = new URLSearchParams(path.split("?")[1]).get("variant")!;
        variants.push(variant);
        const sale = { id: 1, title: "Mewtwo 10/102 Base Set Unlimited Holo NM", variant: "Unlimited Holofoil",
            price: 90, currency: "USD", sale_type: "fixed_price", sold_at: "2026-12-19", listing_url: "https://www.ebay.com/itm/111111111111",
            attribution: "exact", grade: null, grader: null, grade_qualifier: null };
        return { data: [sale, { ...sale, id: 2, variant: "Holofoil", price: 180, listing_url: "https://www.ebay.com/itm/111111111112" }] };
    };
    const results = await loadDealMarketComparisons(exact, [{ conditionAssessment: {grade: 8} }], undefined,
        { catalog: (q, signal) => resolvePkmnPricesCatalog(q, signal, {get}), get, now: () => new Date(now) });
    assert.equal(calls.length, 3 + variants.length, "reuse the original listing catalog detail");
    return { variants, results, exact };
}

test("Find uses the actual edition label consistently for the only lookup, display and private study", async () => {
    const {variants,results,exact} = await run(dual);
    assert.deepEqual(variants, ["Unlimited Holofoil"]);
    assert.deepEqual(results.map(r => r.median), [90]);
    const offer = (id: string) => ({id, seller:id, price:110, shipping:0, total:110, band:"NM", eligible:true,
        psa:8, surface:0, edges:0, corners:0, destination:"same", quotedAt:now, identity:exact});
    const forecast = finalistForecast(now, results, offer("a"), [offer("b")]);
    assert.equal(forecast?.printing.variant, "Unlimited Holofoil");
    assert.equal(forecast?.current, 90);
});

test("catalog label selection honors both editions, exact finish and the narrow Shadowless exception", async () => {
    assert.deepEqual((await run(dual,"first-edition","Jungle")).variants, ["1st Edition Holofoil"]);
    assert.deepEqual((await run(["Holofoil"])).variants, ["Holofoil"]);
    assert.deepEqual((await run(dual,"shadowless","Base Set (Shadowless)")).variants, ["Unlimited Holofoil"]);
    assert.deepEqual((await run(["1st Edition","Unlimited"],"shadowless","Base Set (Shadowless)","non-holo","Uncommon")).variants, ["Unlimited"]);
    assert.deepEqual((await run(["Unlimited"],"unlimited","Base Set","non-holo","Common")).variants, []);
    assert.deepEqual((await run(["Unlimited Holofoil"],"first-edition","Jungle")).variants, []);
    assert.deepEqual((await run(["1st Edition Holofoil"])).variants, []);
    assert.deepEqual((await run(["Holofoil","Unlimited Holofoil"])).variants, []);
    assert.deepEqual((await run(["Reverse Holofoil"])).variants, []);
    assert.deepEqual((await run([])).variants, []);
});
