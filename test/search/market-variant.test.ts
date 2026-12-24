import test from "node:test";
import { priceVariants, variantFor } from "../../server/pricing/printing-variants.ts";
import assert from "node:assert/strict";
import { resolvePkmnPricesCatalog } from "../../server/search/pkmnprices-catalog.ts";
import { loadDealMarketComparisons } from "../../server/search/deal-evaluation.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { scoreForecasts } from "../../server/value/market-calibration.ts";
import { finalistForecast } from "../../server/value/market-evidence.ts";

const now = "2026-12-21T12:00:00Z";
const dual = ["1st Edition Holofoil", "Unlimited Holofoil"];

async function run(labels: string[], edition = "unlimited", set = "Base Set", finish = "holo", rarity = "Rare", saveSales?, number = "10", total = "102") {
    const card = { id: 1, name: "Mewtwo", number, total_set_number: total, set: { id: 1, name: set }, rarity,
        prices: labels.map(variant => ({ variant })) };
    const exact = parseCardSearch({ name: card.name, set, number: `${number}/${total}`, edition, finish, condition: "any" });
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
        { catalog: (q, signal) => resolvePkmnPricesCatalog(q, signal, {get}), get, saveSales, now: () => new Date(now) });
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
    const disputed = { ...offer("b"), sellerWarning: true };
    assert.equal(finalistForecast(now, results, offer("a"), [disputed]), undefined);
    assert.equal(finalistForecast(now, results, disputed, [offer("a")]), undefined);
    assert.equal(finalistForecast(now, results, offer("a"), [disputed, offer("c")])?.sellers, 1);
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

test("Find resolves edition-only Jungle and Fossil labels for their numbered non-holo printings", async () => {
    const labels = ["Unlimited", "1st Edition", "Unlimited"];
    for (const [set, number, total, rarity, edition, expected] of [
        ["Jungle", "19", "64", "Rare", "unlimited", "Unlimited"],
        ["Jungle", "026", "64", "Rare", "first-edition", "1st Edition"],
        ["Jungle", "51", "64", "Common", "first-edition", "1st Edition"],
        ["Fossil", "20", "62", "Rare", "unlimited", "Unlimited"],
        ["Fossil", "31", "62", "Uncommon", "first-edition", "1st Edition"]
    ]) {
        const { variants } = await run(labels, edition, set, "non-holo", rarity, undefined, number, total);
        assert.deepEqual(variants, [expected]);
        assert.deepEqual((await run(labels, edition, set, "holo", rarity, undefined, number, total)).variants, []);
    }
});

test("bare edition labels cannot invent a finish for a holo, wrong rarity, mismatched fraction or unsupported set", () => {
    const detail = { set: { name: "Jungle" }, rarity: "Rare", number: "19", total_set_number: "64",
        prices: [{variant:"Unlimited"}, {variant:"1st Edition"}] };
    for (const patch of [{ number: "16" }, { number: "33" }, { number: "65" }, { rarity: "Common" },
        { rarity: "Holo Rare" }, { number: "19a" }, { number:"19/62" }, { total_set_number: "18/64" },
        { total_set_number: "62" }, { total_set_number: null }, { set:{name:"Jungle promo"} },
        { set: {name:"Fossil"}, number:"15", total_set_number:"62" }]) {
        assert.deepEqual(priceVariants({ ...detail, ...patch }), []);
    }
    assert.equal(variantFor({ ...detail, number: "019/064" }, "non-holo"), "Unlimited");
    assert.equal(variantFor({ ...detail, total_set_number:"19/64" }, "non-holo", true), "1st Edition");
});

test("the other early sets' edition-only labels are their regular cards, never a holo rare", () => {
    const card = (set: string, number: string, total: string, rarity: string) => ({ set: { name: set }, number, total_set_number: total, rarity, prices: [{ variant: "1st Edition" }, { variant: "Unlimited" }] });
    // Umbreon, Dark Alakazam, Lt. Surge's Jolteon, Light Vaporeon and a common.
    for (const [set, number, total, rarity] of [["Neo Discovery", "32", "75", "Rare"], ["Team Rocket", "18", "82", "Rare"], ["Gym Challenge", "28", "132", "Rare"],
        ["Base Set (Shadowless)", "17", "102", "Rare"], ["Base Set (Shadowless)", "71", "102", "Rare"], ["Neo Destiny", "52", "105", "Uncommon"], ["Neo Revelation", "64", "64", "Common"]] as const) {
        assert.equal(variantFor(card(set, number, total, rarity), "non-holo"), "Unlimited", set);
        assert.equal(variantFor(card(set, number, total, rarity), "non-holo", true), "1st Edition", set);
        assert.equal(variantFor(card(set, number, total, rarity), "holo"), null, set);
    }
    for (const [set, number, total, rarity] of [["Neo Discovery", "13", "75", "Rare"], ["Neo Discovery", "32", "75", "Holo Rare"], ["Neo Discovery", "32", "111", "Rare"],
        ["Base Set (Shadowless)", "16", "102", "Rare"], ["Team Rocket", "83", "82", "Rare"], ["Neo Destiny", "107", "105", "Rare"], ["toString", "32", "75", "Rare"]] as const)
        assert.deepEqual(priceVariants(card(set, number, total, rarity)), [], `${set} ${number}`);
});

test("Find can score a prior forecast from its existing PKMNPrices page even without a new winning pair", async () => {
    const saved = [];
    const capture = (rows) => { saved.push(...rows); return new Promise(() => {}); };
    const { results, exact } = await run(dual, "unlimited", "Base Set", "holo", "Rare", capture);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(saved.length, 1);
    const observation = saved[0];
    assert.equal(observation.table, "value_snapshots");
    const { kind, sale } = observation.data;
    assert.equal(kind, "find-paid-sale");
    assert.deepEqual(Object.keys(sale).sort(), ["condition", "day", "id", "price", "printing", "saleType"]);
    assert.equal(sale.price, 90);
    assert.equal(sale.day, "2026-12-19");
    assert.equal(sale.id, "1");
    assert.equal(sale.saleType, "fixed_price");
    assert.doesNotMatch(JSON.stringify(saved), /111111111111|ebay.com|seller|title|shipping|image/i);
    assert.equal(sale.printing.variant, dual[1]);
    assert.equal(sale.printing.edition, exact.edition);
    assert.equal(results[0].median, 90);
    const earlier = { asOf: "2026-12-18T12:00:00Z", printing: sale.printing, condition: sale.condition,
        current: 80, dynamic: 90, kalman: 85, floorDynamic: 80, noDiscount: 94 };
    const scored = scoreForecasts([earlier], [sale, { ...sale }], "2026-12-20");
    assert.equal(scored.matched, 1);
    assert.equal(scored.metrics.dynamic.medianUsd, 0);
    assert.equal(scoreForecasts([earlier], [sale], "2026-12-19").matched, 0);
    await run(dual, "unlimited", "Base Set", "holo", "Rare", capture);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(saved[1].key, observation.key);
});

test("Find never persists an ambiguous page and its price comparison survives a failed background write", async () => {
    let writes = 0;
    const broken = async () => { writes++; throw new Error("SQL unavailable"); };
    await run(["Holofoil", "Unlimited Holofoil"], "unlimited", "Base Set", "holo", "Rare", broken);
    await run(dual, "first-edition", "Jungle", "holo", "Rare", broken);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes, 0);
    const { results } = await run(dual, "unlimited", "Base Set", "holo", "Rare", broken);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes, 1);
    assert.equal(results[0].median, 90);
});
