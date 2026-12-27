import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import express from "express";
import { bestCards, cardFlips, FLIP_DEFAULTS, inConditions, PRICED_CARDS, type FlipMarket } from "../../shared/calculators/market.ts";
import { roomFor } from "../../shared/calculators/costs.ts";
import { daysToSell } from "../../shared/calculators/flip.ts";
import { FLIP_STAGES, type FlipEvent, type FlipProgress, type FlipStage } from "../../shared/flips.ts";
import type { CardPrinting, CardValue } from "../../shared/market-value.ts";
import { EbaySearchCapError } from "../../server/ebay/search-budget.ts";
import { PriceResearchBudgetError } from "../../server/pricing/research-budget.ts";
import { flipCatalog, pricedPrintings } from "../../server/flips/catalog.ts";
import { matchListings, type FlipItem, type FlipPrinting } from "../../server/flips/match.ts";
import { checkPhotos, sellerCondition, withKnownAnswers } from "../../server/flips/photos.ts";
import { flipPrices, resalePrices } from "../../server/flips/price.ts";
import { flipQuoteRecorder } from "../../server/flips/final-prices.ts";
import { valueCard } from "../../server/value/service.ts";
import { flipsRouter } from "../../server/flips/router.ts";
import { flipsEnabled } from "../../server/flips/enabled.ts";
import { getAiUsageContext } from "../../server/ai/usage-context.ts";
import { findFlips, FLIP_CREDIT_CAP, mostAtGuide, NEAREST_PRICED, startFlips, type FlipDependencies, type FlipSearch } from "../../server/flips/run.ts";
import { createFlipSearches, KEEP_SEARCH_MS } from "../../server/flips/saved.ts";
import { mostPopular } from "../../server/movers/popular.ts";
import { flipParameters, flipQuery, PHOTO_CHECKS, type FlipCandidate } from "../../server/flips/search.ts";
import { getProviderContext } from "../../server/lib/provider-context.ts";

// Every listing here is made up.
const NOW = new Date("2026-12-22T18:00:00.000Z");
const SEARCH = "0b0c7e8f-1d2e-4f3a-9b8c-7d6e5f4a3b2c";
let next = 0;
const item = (title: string, price = 50, extra: Partial<FlipItem> = {}): FlipItem => ({ itemId: `v1|${200000000000 + ++next}|0`, title,
    price: { value: String(price), currency: "USD" }, buyingOptions: ["FIXED_PRICE"], ...extra });
const card = (name: string, number: string, set: string, extra: Partial<CardPrinting> = {}, guide: FlipPrinting["guide"] = { NM: 100, LP: 80 }): FlipPrinting => ({
    printing: { catalogId: "pkmnprices-7", cardId: 7, name, number, set, finish: "holo", edition: null, variant: "Holofoil", image: null, ...extra }, guide });
/** A photo check that found the card's number in the first photo. */
const FRONT = { warnings: [], photos: [{ index: 1, url: "https://i.ebayimg.com/images/g/made-up/s-l500.jpg" }], observations: [{ field: "number", value: "1/200", source: "photo", photoIndex: 1 }] };
/** A stronger look that agrees with a lightly played first one. */
const LIGHT_WEAR = async () => ({ photos: [1], status: "graded", assessment: { condition: "lightly-played", grade: 6, cgcGrade: 6.5, confidence: "medium", summary: "Light edge wear.", coverage: { front: true, back: true, surface: true },
    findings: [{ area: "edges", detail: "Slight whitening on the edges.", photoIndices: [1], severity: "minor" }, { area: "corners", detail: "Light corner wear.", photoIndices: [1], severity: "minor" }] } }) as never;
const match = (titles: string[], printings: FlipPrinting[], target: Parameters<typeof matchListings>[2] = { kind: "raw" }) => {
    const items = titles.map(title => item(title));
    const found = new Map(matchListings(items, printings, target, NOW, () => 0).map(row => [row.listing.itemId, row]));
    return items.map(row => found.get(row.itemId));
};

test("a title must name the exact card, printing and condition", () => {
    const charizard = card("Charizard", "4/102", "Base Set");
    const right = ["Charizard 4/102 Base Set Holo NM", "Pokemon Charizard Base Set #4 Lightly Played", "1999 Charizard 004/102 Near Mint", "Pokemon Base Set 4/102 Charizard MP", "Charizard Base 4/102 Holo NM"];
    assert.deepEqual(match(right, [charizard]).map(row => row?.condition), ["NM", "LP", "NM", "MP", "NM"]);
    const wrong = ["Dark Charizard 4/82 Team Rocket NM", "Charizard Base Set 2 4/130 NM", "Charizard 4/102 Celebrations Classic Collection NM",
        "Charizard 4 NM holo", "Charizard 4/102 1st Edition NM", "Charizard 4/102 PSA 8 NM", "Charizard 4/102 Japanese NM", "Charizard 4/102 proxy NM", "Charizard Holofoil [CCC - 4/102] LP", "Charizard [4/102] NM Holofoil", "Charizard Base Set 2 4/102 NM", "Charizard Base Set Two 4/102 NM", "Charizard Base II #4 Holo NM", "2000 Pokemon Game Base 2 #4 Charizard Holo NM", "Charizard Gold Foil Pokemon Card 4/102 1999 NM", "Charizard 4/102 Base Set Portugese NM", "Charizard 4/102 Base Set NM リザードン", "Charizard 4/102 Base Set SV2a NM", "Charizard s12a 4/102 Base Set NM", "Charizard 4/102 creased", "Charizard 4/102 Base Set NM please read", "Blastoise 2/102 Base Set NM"];
    match(wrong, [charizard]).forEach((row, index) => assert.equal(row, undefined, wrong[index]));
    // No condition in the title: taken as Near Mint, to be checked before it's shown.
    assert.deepEqual(match(["Charizard 4/102 Base Set Holo"], [charizard]).map(row => [row?.condition, row?.stated]), [["NM", false]]);
    assert.equal(match(["Charizard G Lv.X 143/147 Supreme Victors LP"], [card("Charizard G LV.X", "143/147", "Supreme Victors")])[0]?.condition, "LP");
});

test("only live Buy It Now copies from well-rated sellers count, each once", () => {
    const title = "Charizard 4/102 Base Set NM", good = item(title, 60, { buyingOptions: ["FIXED_PRICE", "BEST_OFFER"], seller: { feedbackPercentage: "99.8" } });
    const items = [good, good, item(title, 60, { buyingOptions: ["AUCTION"] }), item(title, 60, { itemGroupType: "SELLER_DEFINED_VARIATIONS" }), item(title, 60, { itemEndDate: "2026-12-22T17:00:00.000Z" }),
        item(title, 60, { seller: { feedbackPercentage: "91.0" } }), item(title, 60, { price: { value: "60", currency: "CAD" } })];
    const found = matchListings(items, [card("Charizard", "4/102", "Base Set")], { kind: "raw" }, NOW, () => null);
    assert.deepEqual(found.map(row => row.listing), [{ itemId: good.itemId, title, url: `https://www.ebay.com/itm/${good.itemId.split("|")[1]}`, itemCents: 6000, shippingCents: null, acceptsOffers: true }]);
});

test("printings are told apart, and a silent title counts as the cheaper one", () => {
    const plain = card("Pikachu", "58/102", "Base Set", { finish: "non-holo", edition: "unlimited", variant: "Unlimited" }, { NM: 20 });
    const first = card("Pikachu", "58/102", "Base Set", { finish: "non-holo", edition: "first-edition", variant: "1st Edition" }, { NM: 90 });
    assert.deepEqual(match(["Pikachu 58/102 Base Set NM", "Pikachu 58/102 1st Edition NM"], [first, plain]).map(row => row?.printing.variant), ["Unlimited", "1st Edition"]);
    const holo = card("Mew", "8/64", "Jungle"), reverse = card("Mew", "8/64", "Jungle", { finish: "reverse-holo", variant: "Reverse Holofoil" }, { NM: 110 });
    assert.deepEqual(match(["Mew 8/64 NM", "Mew 8/64 Reverse Holo NM"], [reverse, holo]).map(row => row?.printing.finish), ["holo", "reverse-holo"]);
});

test("Shadowless must be stated, and a copy far under the usual price isn't that card", () => {
    const shadowless = card("Raichu", "14/102", "Base Set (Shadowless)", { edition: "shadowless" });
    assert.deepEqual(match(["Raichu 14/102 Holo Base Set WOTC Unlimited NM", "Raichu 14/102 Base Set NM", "Raichu 14/102 Base Set Shadowless NM"], [shadowless]).map(Boolean), [false, false, true]);
    const rows = matchListings([item("Mew 8/64 Jungle NM", 39), item("Mew 8/64 Jungle NM", 41), item("Mew 8/64 Jungle LP", 39)], [card("Mew", "8/64", "Jungle")], { kind: "raw" }, NOW, () => 0);
    assert.deepEqual(rows.map(row => [row.condition, row.listing.itemCents]), [["LP", 3900], ["NM", 4100]]);
});

test("a slab search takes only that grader and grade", () => {
    const rows = match(["Umbreon VMAX 215/203 Evolving Skies PSA 10", "Umbreon VMAX 215/203 Evolving Skies PSA 9", "Umbreon VMAX 215/203 CGC 10", "Umbreon VMAX 215/203 NM"],
        [card("Umbreon VMAX", "215/203", "Evolving Skies")], { kind: "graded", grader: "PSA", grade: "10", qualifier: null });
    assert.deepEqual(rows.map(Boolean), [true, false, false, false]);
});

test("the eBay search names the card once, both ways its number is written, and a price range", () => {
    const umbreon = card("Umbreon ex", "60/131", "Prismatic Evolutions");
    assert.equal(flipQuery(umbreon.printing, { kind: "raw" }), "umbreon ex (60/131,060/131)");
    assert.equal(flipQuery(card("Pikachu", "SWSH020", "SWSH: Sword & Shield Promo Cards").printing, { kind: "raw" }), "pikachu SWSH020");
    const parameters = flipParameters({ cardId: 7, printings: [umbreon] }, { kind: "raw" });
    assert.equal(parameters.get("sort"), "price");
    assert.equal(parameters.get("filter"), "buyingOptions:{FIXED_PRICE},deliveryCountry:US,itemLocationCountry:US,conditionIds:{4000},price:[32..150],priceCurrency:USD");
});

function market(count: number, overrides: Partial<FlipDependencies> = {}) {
    const cards: FlipCandidate[] = Array.from({ length: count }, (_, index) => ({ cardId: index + 1, printings: [card("Pikachu", `${index + 1}/200`, "Test Set", { catalogId: `pkmnprices-${index + 1}`, cardId: index + 1 }, { NM: 100 + index })] }));
    const calls = { browse: [] as string[], priced: [] as string[], photos: [] as string[] };
    const dependencies: FlipDependencies = {
        catalog: async () => ({ label: "Test Set", target: { kind: "raw" }, cards }),
        browse: async parameters => {
            const number = /\((\d+\/200)/.exec(parameters.get("q")!)![1]!;
            calls.browse.push(number);
            return { itemSummaries: [item(`Pikachu ${number} Test Set NM`, 50), item(`Pikachu ${number} Test Set NM`, 110)] };
        },
        quoteShipping: () => 5,
        prices: async printing => { calls.priced.push(printing.number); return { prices: { NM: { cents: 12_000, source: "pokescout", sales: 40, windowDays: 30 } }, image: null }; },
        seller: async () => "NM", photos: async (_printing, _target, id) => { calls.photos.push(id); return { condition: "NM", itemCents: 5000, shippingCents: 500 }; },
        now: () => NOW, creditCap: FLIP_CREDIT_CAP, ...overrides,
    };
    return { dependencies, calls };
}

test("flow quotes keep Flip's actual resale and verdict even when the writer rejects", async () => {
    const fixed = item("Pikachu 1/200 Test Set NM", 50);
    const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const sales = [250, 250, 250, 190, 200, 210].map((price, index) => ({ price, id: index + 1, soldOn: day,
        title: "Pikachu 1/200 Test Set " + (index < 3 ? "NM" : "LP"), currency: "USD", saleType: "fixed_price",
        sellerCountry: "US", grader: null, grade: null, qualifier: null, variant: "Holofoil", attribution: "exact",
        itemId: "private-" + index, url: "https://example.invalid" }));
    const { dependencies } = market(1, { browse: async () => ({ itemSummaries: [fixed] }),
        photos: async () => ({ condition: "LP", itemCents: 5000, shippingCents: 500 }),
        prices: (printing, target, signal) => flipPrices(printing, target, signal, (request, stop) => valueCard(request, stop, {
            get: async () => ({ id: 1, name: "Pikachu", number: "1", total_set_number: 200, set: { name: "Test Set" },
                prices: [{ source: "tcgplayer", variant: "Holofoil", currency: "USD", condition: "Lightly Played", market_price: 65 }] }),
            sales: { current: async () => true, load: async () => ({ sales, complete: false }) },
            label: async () => null, log: async () => {}, read: async () => ({ reads: new Map(), failed: false }),
        })) });
    const get = async (saveQuotes: FlipDependencies["saveQuotes"]) => {
        const result = await findFlips("test set", SEARCH, undefined, { ...dependencies, saveQuotes });
        return result.cards.map(card => cardFlips(card));
    };
    const before = await get(() => {}), saved: any[] = [];
    const after = await get(project => { saved.push(...project()); return Promise.reject(new Error("offline")); });
    assert.deepEqual(after, before);
    assert.equal(saved.length, 0);
    await new Promise(setImmediate);
    assert.ok(before[0]?.best);
    assert.equal(saved.length, 1);
    const q = saved[0].data;
    assert.deepEqual([q.flow, q.target.condition, q.price, q.cautiousPrice, q.used.map((s: any) => s.id).sort()],
        ["flip", "LP", 200, 166, [4, 5, 6]]);
    assert.equal(q.price * 100, after[0]!.card.resale?.cents);
    assert.equal(q.cost.purchaseTotal, after[0]!.best!.purchase.totalCents / 100);
    assert.doesNotMatch(JSON.stringify(saved), /private|https:|listing|seller|image|"title":|v1\|/i);
});

test("flow quotes cap Flip across More, deduplicate repeats and report all omissions", async () => {
    const saved = new Map<string, any>();
    const collect = flipQuoteRecorder({ kind: "raw" }, project => {
        for (const row of project()) saved.set(row.key, row.data);
    });
    const returned = Array.from({ length: 39 }, (_, i) => ({
        card: card("Pikachu", "1/200", "Test Set", { catalogId: "pkmnprices-" + i }).printing,
        key: "NM" as const, prices: { NM: { cents: 12500, sales: 5, windowDays: 30, source: "pokescout" as const } },
    }));
    collect(returned.slice(0, 8), []);
    collect(returned.slice(0, 34), []);
    collect(returned, []);
    await new Promise(setImmediate);
    assert.equal(saved.size, 33);
    const coverage = [...saved.values()].find(row => row.kind === "flow-quote-coverage");
    assert.deepEqual([coverage.eligible, coverage.selected, coverage.omitted], [39, 32, 7]);
});

test("a search reads the most valuable cards first, one eBay call each with room left for photos, and prices the best few", async () => {
    const { dependencies, calls } = market(45);
    let context: unknown, ai: unknown;
    const result = await findFlips("test set", SEARCH, undefined, { ...dependencies, prices: async (...input) => { context = getProviderContext(); ai = getAiUsageContext()?.searchId; return dependencies.prices(...input); } });
    assert.equal(calls.browse.length, 22);
    assert.equal(calls.browse[0], "45/200");
    assert.ok(!calls.browse.includes("23/200"));
    assert.equal(calls.priced.length, PRICED_CARDS);
    assert.deepEqual(context, { searchId: SEARCH, creditCap: FLIP_CREDIT_CAP, feature: "flip", browseMode: "interactive-card-search" });
    assert.equal(ai, SEARCH, "title reads are recorded under the search");
    assert.equal(result.cards.length, 22);
    assert.equal(result.partial, undefined);
    const best = bestCards(result.cards.map(entry => cardFlips(entry)));
    assert.equal(best.length, PRICED_CARDS);
    assert.equal(best[0]!.best!.copy.itemCents, 5000);
});

test("a search that hits a limit finishes with what it has; one that found nothing fails", async () => {
    const capped = market(20);
    let sent = 0;
    const result = await findFlips("test set", SEARCH, undefined, { ...capped.dependencies, browse: async parameters => { if (++sent > 3) throw new EbaySearchCapError(); return capped.dependencies.browse(parameters); } });
    assert.equal(result.cards.length, 3);
    assert.equal(result.partial, true);
    assert.ok(sent <= 8, "no new calls start once eBay says stop");
    await assert.rejects(findFlips("test set", SEARCH, undefined, { ...capped.dependencies, browse: async () => { throw new EbaySearchCapError(); } }), EbaySearchCapError);

    let priced = 0;
    const credits = await findFlips("test set", SEARCH, undefined, { ...capped.dependencies, prices: async (...input) => { if (++priced > 1) throw new PriceResearchBudgetError("cap", "LIMIT"); return capped.dependencies.prices(...input); } });
    assert.equal(credits.cards.filter(entry => entry.resale).length, 1);
    assert.equal(credits.partial, true);
});

test("every would-be flip has its photos checked first: worse copies move down, bad and unchecked ones are left out", async () => {
    const copies = (count: number) => async (parameters: URLSearchParams) => ({ itemSummaries: Array.from({ length: count }, () => item(`Pikachu ${/\((\d+\/200)/.exec(parameters.get("q")!)![1]} Test Set NM`, 50)) });
    const prices = async () => ({ prices: { NM: { cents: 12_000, source: "pokescout", sales: 400, windowDays: 30 }, HP: { cents: 5_000, source: "pokescout", sales: 400, windowDays: 30 } }, image: null });
    const worn = market(1, { browse: copies(1), prices, photos: async () => ({ condition: "HP", itemCents: 5200, shippingCents: null }) });
    const moved = await findFlips("test set", SEARCH, undefined, worn.dependencies);
    assert.deepEqual(moved.cards.map(entry => [entry.condition, entry.listings[0]!.itemCents, entry.listings[0]!.shippingCents]), [[{ kind: "raw", label: "Heavily Played" }, 5200, 500]]);
    assert.equal(bestCards(moved.cards.map(entry => cardFlips(entry))).length, 0);
    for (const photos of [async () => null, async () => ({ condition: "DMG" as const, itemCents: 5000, shippingCents: 0 }), async () => { throw new Error("one listing failed"); }])
        assert.deepEqual((await findFlips("test set", SEARCH, undefined, market(1, { browse: copies(1), prices, photos }).dependencies)).cards, []);
    const many = market(1, { browse: copies(20), prices });
    const some = await findFlips("test set", SEARCH, undefined, many.dependencies);
    assert.equal(many.calls.photos.length, PHOTO_CHECKS);
    assert.equal(some.cards[0]!.listings.length, PHOTO_CHECKS);
    // Every copy of the most profitable card is bad, and the other card still gets its checks.
    const asked: string[] = [];
    const shared = await findFlips("test set", SEARCH, undefined, market(2, { browse: copies(20), photos: async printing => { asked.push(printing.number); return printing.number === "2/200" ? null : { condition: "NM", itemCents: 5000, shippingCents: 500 }; },
        prices: async printing => ({ prices: { NM: { cents: printing.number === "2/200" ? 20_000 : 12_000, source: "pokescout", sales: 400, windowDays: 30 } }, image: null }) }).dependencies);
    assert.equal(asked.filter(number => number === "1/200").length, PHOTO_CHECKS / 2);
    assert.equal(shared.cards.find(entry => entry.number === "1/200")?.listings.length, PHOTO_CHECKS / 2);
});

test("copies worth their asking price get the photo checks before those that need an offer", async () => {
    const checked: string[] = [], cents = (number: string) => number === "2/200" ? 40_000 : 12_000;
    // The second card's copies promise far more, but only if a seller takes about 20% less.
    const asking = Math.round(mostAtGuide(400)! / 100 * 1.25);
    const { dependencies } = market(2, {
        browse: async parameters => ({ itemSummaries: Array.from({ length: PHOTO_CHECKS }, () => /\(2\/200/.test(parameters.get("q")!) ? item("Pikachu 2/200 Test Set NM", asking, { buyingOptions: ["FIXED_PRICE", "BEST_OFFER"] }) : item("Pikachu 1/200 Test Set NM", 45)) }),
        prices: async printing => ({ prices: { NM: { cents: cents(printing.number), source: "pokescout", sales: 400, windowDays: 30 } }, image: null }),
        photos: async printing => { checked.push(printing.number); return null; } });
    const catalog = await dependencies.catalog("test set");
    catalog.cards[1]!.printings[0]!.guide = { NM: 400 };
    await findFlips("test set", SEARCH, undefined, { ...dependencies, catalog: async () => catalog });
    assert.deepEqual(checked, Array(PHOTO_CHECKS).fill("1/200"));
    // Once the first card has nothing to buy, the offers get their turn.
    checked.length = 0;
    await findFlips("test set", SEARCH, undefined, { ...dependencies, catalog: async () => ({ ...catalog, cards: [catalog.cards[1]!] }) });
    assert.deepEqual(checked, Array(PHOTO_CHECKS).fill("2/200"));
});

test("a copy with no stated condition is shown only once its seller and photos settle it", async () => {
    const titles = (cheap: number) => async (parameters: URLSearchParams) => { const number = /\((\d+\/200)/.exec(parameters.get("q")!)![1]; return { itemSummaries: [item(`Pikachu ${number} Test Set`, cheap), item(`Pikachu ${number} Test Set NM`, 110)] }; };
    const run = async (cheap: number, seller: FlipDependencies["seller"]) => {
        const { dependencies, calls } = market(1, { browse: titles(cheap), seller });
        const { cards } = await findFlips("test set", SEARCH, undefined, dependencies);
        return [cards.flatMap(entry => entry.listings.map(listing => listing.itemCents)), calls.photos.length];
    };
    assert.deepEqual(await run(50, async () => "NM"), [[11_000, 5000], 1]);
    // No condition anywhere, or one that makes the price too high: no photo check, and nothing shown.
    assert.deepEqual(await run(50, async () => null), [[11_000], 0]);
    assert.deepEqual(await run(50, async () => "HP"), [[11_000, 5000], 0]);
    // One that isn't cheap enough to look into says nothing, so it isn't listed or counted.
    assert.deepEqual(await run(100, async () => { throw new Error("not asked"); }), [[11_000], 0]);
});

test("looser goals never turn a copy nobody looked at into a flip", async () => {
    const { cards } = await findFlips("test set", SEARCH, undefined, market(1, { browse: async () => ({ itemSummaries: [item("Pikachu 1/200 Test Set NM", 78), item("Pikachu 1/200 Test Set NM", 110)] }) }).dependencies);
    const loose = { costs: { ...FLIP_DEFAULTS.costs, purchaseTaxRate: 0 }, targets: { ...FLIP_DEFAULTS.targets, minProfitCents: 100, minReturn: .01 } };
    assert.deepEqual(cards[0]!.listings.map(({ unchecked }) => unchecked), [true, true]);
    assert.equal(cardFlips({ ...cards[0]!, listings: cards[0]!.listings.map(listing => ({ ...listing, unchecked: false })) }, loose).best?.copy.itemCents, 7800);
    const entry = cardFlips(cards[0]!, loose);
    assert.deepEqual([entry.best, entry.card.listings.map(listing => listing.itemCents)], [null, [11_000]]);
});

test("a set's name in a title counts only as whole words", () => {
    const found = (title: string) => matchListings([item(title, 40)], [card("Pikachu", "42", "XY Base Set")], { kind: "raw" }, NOW, () => 0).length;
    assert.deepEqual(["Pikachu 42 XY Base Set NM", "Pikachu 42 XY NM", "Pikachu 42 Galaxy Holo NM"].map(found), [1, 1, 0]);
});

test("the worse of the seller's condition and the photos counts", async () => {
    assert.deepEqual(["Near mint or better: Comparable to a fresh pack", "Lightly played (Excellent)", "Moderately played (Very good)", "Heavily played (Poor)", "Ungraded", null].map(sellerCondition), ["NM", "LP", "MP", "HP", null, null]);
    const check = async (cardCondition: string | null) => (await checkPhotos(card("Pikachu", "1/200", "Test Set").printing, { kind: "raw" }, "v1|200000000001|0", SEARCH, undefined, {
        review: async () => ({ ...FRONT, conditionAssessment: { condition: "lightly-played" } }) as never, details: async () => ({ cardCondition, price: 50, shipping: 5 }) as never, passes: () => true, number: async () => "1/200", strong: LIGHT_WEAR }))?.condition;
    assert.deepEqual([await check("Moderately played (Very good)"), await check("Near mint or better"), await check(null)], ["MP", "LP", "LP"]);
});

test("a card with one foil finish isn't turned away over which foil the photos show", async () => {
    const detail = (...variants: string[]) => ({ id: 7, name: "Pikachu", number: "RC7/RC25", set: { name: "Test Set" }, prices: variants.map(variant => ({ source: "tcgplayer", currency: "USD", condition: "Near Mint", variant, market_price: 90 })) });
    const flags = (...variants: string[]) => pricedPrintings(detail(...variants)).map(({ printing }) => printing.onlyFoil ?? false);
    assert.deepEqual([flags("Holofoil"), flags("Holofoil", "Reverse Holofoil"), flags("Holofoil", "Normal"), flags("Normal"), flags("Holofoil", "Cosmos Foil")], [[true], [false, false], [false, false], [false], [false]]);
    const asked: string[] = [];
    const check = async (seen: string, onlyFoil?: true) => await checkPhotos({ ...card("Pikachu", "1/200", "Test Set").printing, ...(onlyFoil && { onlyFoil }) }, { kind: "raw" }, "v1|200000000001|0", SEARCH, undefined, {
        review: async ({ criteria }) => { asked.push(criteria.finish!); return { ...FRONT, observations: [...FRONT.observations, { field: "finish", value: seen }], identityStatus: criteria.finish === "any" || criteria.finish === seen ? "confirmed" : "conflicting", conditionAssessment: { condition: "lightly-played" } } as never; },
        details: async () => ({ price: 50, shipping: 5, cardCondition: null }) as never, passes: () => true, number: async () => "1/200", strong: LIGHT_WEAR }) !== null;
    assert.deepEqual([await check("reverse-holo", true), await check("non-holo", true), await check("reverse-holo"), await check("holo")], [true, false, false, true]);
    assert.deepEqual([...new Set(asked)], ["any", "holo"]);
});

test("a delivery price only the full listing has doesn't rule out a copy; anything else still does", () => {
    const missing = "Delivery cost is not confirmed for your destination.";
    const review = { verdict: "likely-match", reviewStage: "condition", reviewStatus: "complete", eligibleForComparison: false, remainingQuestions: [missing], warnings: [missing] };
    const listing = { shipping: 6.03, availability: "ACTIVE" };
    const eligible = (changes: object = {}, terms: object = {}) => withKnownAnswers({ ...review, ...changes } as never, { ...listing, ...terms } as never).eligibleForComparison;
    assert.equal(eligible(), true);
    assert.equal(eligible({}, { shipping: 0 }), true);
    for (const changes of [{ remainingQuestions: [missing, "The photos may show more than one card; they do not establish which copy is for sale."] }, { remainingQuestions: [] },
        { verdict: "conflicting-evidence" }, { reviewStage: "identity" }, { reviewStatus: "insufficient-evidence" }]) assert.equal(eligible(changes), false, JSON.stringify(changes));
    for (const terms of [{ shipping: null }, { availability: "UNAVAILABLE" }]) assert.equal(eligible({}, terms), false, JSON.stringify(terms));
});

test("when nothing is cheap, only the nearest few cards are priced", async () => {
    const { dependencies, calls } = market(9, { browse: async parameters => ({ itemSummaries: [item(`Pikachu ${/\((\d+\/200)/.exec(parameters.get("q")!)![1]} NM`, 140)] }) });
    const result = await findFlips("test set", SEARCH, undefined, dependencies);
    assert.deepEqual(calls.priced.sort(), ["7/200", "8/200", "9/200"]);
    assert.equal(result.cards.filter(entry => entry.resale).length, NEAREST_PRICED);
});

test("a set name lists its dearest cards; other words go to the card finder", async () => {
    const detail = JSON.parse(await readFile("test/fixtures/value/charizard-base-detail.json", "utf8"));
    const paths: string[] = [];
    const get = async (path: string) => {
        paths.push(path);
        if (path.startsWith("/sets?")) return { data: path.includes("base+set") ? [{ id: 463, name: "Base Set" }, { id: 9, name: "Base Set 2" }] : [] };
        return path.startsWith("/cards?") ? { data: [{ id: detail.id }] } : detail;
    };
    const find = async () => ({ input: "", options: [{ catalogId: `pkmnprices-${detail.id}`, name: "Charizard", number: "4/102", set: "Base Set", finish: "holo" as const, firstEdition: false, edition: null, image: null }], target: null, notes: [], truncated: false });
    const asked: unknown[] = [];
    const printings = async (query: unknown) => { asked.push(query); return (await find()).options; };
    const set = await flipCatalog("Base Set PSA 9", undefined, { get, find, printings, popular: async () => [] });
    assert.equal(set.label, "Base Set");
    assert.deepEqual(set.target, { kind: "graded", grader: "PSA", grade: "9", qualifier: null });
    assert.equal(paths.filter(path => path.startsWith("/cards?")).length, 1);
    assert.match(paths[1]!, /set_id=463.*sort=price_desc.*per_page=22/);
    const one = await flipCatalog("charizard 4/102", undefined, { get, find: async () => { throw new Error("a typed number needs no AI"); }, printings, popular: async () => [] });
    assert.equal(one.label, "Charizard");
    assert.deepEqual(asked, [{ name: "charizard", number: "4/102" }]);
    assert.equal(one.cards.length, 1);
    assert.equal((await flipCatalog("the fire dragon", undefined, { get, find, printings, popular: async () => [] })).label, "Charizard");
    assert.deepEqual(pricedPrintings(detail)[0]!.guide, { NM: 1000.69, LP: 520.93, MP: 371.21, HP: 270.86 });
});

test("a condition's sales pace counts only its own recent sales", () => {
    const sale = (condition: string, soldOn: string, graph = true) => ({ condition, soldOn, graph });
    const prices = resalePrices({ target: { kind: "raw", condition: "NM" }, conditions: [{ condition: "any", price: 90, windowDays: 30 }, { condition: "NM", price: 100.5, windowDays: 30 }, { condition: "LP", price: null, windowDays: null }],
        sales: [sale("NM", "2026-12-20"), sale("NM", "2026-12-19"), sale("NM", "2026-12-18"), sale("NM", "2026-10-01"), sale("LP", "2026-12-20"), sale("NM", "2026-12-20", false)] } as unknown as CardValue, "2026-12-22");
    assert.deepEqual(prices, { NM: { cents: 10050, source: "pokescout", sales: 3, windowDays: 30 } });
});

test("sales that give no condition speed up the wait by the card's own mix, and never move its price", () => {
    const sales = (condition: string, count: number, price: number) => Array.from({ length: count }, () => ({ condition, price, soldOn: "2026-12-20", graph: true }));
    const priced = (...all: object[][]) => resalePrices({ target: { kind: "raw", condition: "NM" }, conditions: [{ condition: "LP", price: 100, windowDays: 30 }], sales: all.flat() } as unknown as CardValue, "2026-12-22").LP!;
    const stated = [sales("LP", 6, 100), sales("MP", 6, 70)], lp = priced(...stated, sales("unknown", 21, 90), sales("unknown", 30, 60));
    // Half the stated sales are LP, so half of the 21 near LP's price are; the 30 far under it aren't.
    assert.deepEqual(lp, { cents: 10000, source: "pokescout", sales: 6, windowDays: 30, likelySales: 10 });
    assert.deepEqual([daysToSell(lp, 0), daysToSell(priced(...stated), 0)], [2, 5]);
    assert.equal(roomFor("raw", lp.sales), roomFor("raw", 6), "a guess doesn't firm up the price");
    assert.equal(priced(sales("LP", 5, 100), sales("unknown", 40, 100)).likelySales, undefined, "too few stated sales to know the mix");
});

test("a busy card's pace covers only the days its saved sales reach back", () => {
    const sales = Array.from({ length: 34 }, (_, index) => ({ condition: "LP", soldOn: `2026-12-${String(22 - index % 17).padStart(2, "0")}`, graph: true }));
    const value = (complete: boolean) => ({ target: { kind: "raw", condition: "NM" }, conditions: [{ condition: "LP", price: 100, windowDays: 180 }], sales, salesCoverage: { sampled: 120, complete }, checkedAt: "2026-12-22T00:00:00.000Z" }) as unknown as CardValue;
    assert.deepEqual([true, false].map(complete => resalePrices(value(complete), "2026-12-22").LP?.windowDays), [180, 16]);
    const slab = { ...value(false), target: { kind: "graded" }, estimate: { price: 100, salesUsed: 34, windowDays: 90 } } as unknown as CardValue;
    assert.equal(resalePrices(slab, "2026-12-22").slab?.windowDays, 16);
});

test("a card that can't be looked up is left out and the search says it's partial; a limit starts no more", async () => {
    const detail = JSON.parse(await readFile("test/fixtures/value/charizard-base-detail.json", "utf8"));
    const popular = async () => Array.from({ length: 20 }, (_, index) => ({ tcgplayerId: String(index + 1), printing: "Holofoil", price: 100, sales30d: 50 - index }));
    let asked = 0;
    const run = (fail: (id: number) => void) => flipCatalog("Popular cards", undefined, { popular, find: async () => { throw new Error("no card finder"); }, printings: async () => [], get: async path => {
        const id = Number(/tcg_player_id=(\d+)/.exec(path)?.[1]);
        if (!id) return detail;
        asked++;
        fail(id);
        return { data: [{ id, tcg_player_id: id }] };
    } });
    const one = await run(id => { if (id === 7) throw new Error("bad gateway"); });
    assert.deepEqual([one.cards.length, one.partial], [19, true]);
    assert.equal((await run(() => {})).partial, undefined);
    await assert.rejects(run(() => { throw new Error("offline"); }), /offline/);
    asked = 0;
    await assert.rejects(run(() => { throw new PriceResearchBudgetError("cap", "LIMIT"); }), PriceResearchBudgetError);
    assert.ok(asked <= 8);
    const market = await findFlips("popular", SEARCH, undefined, { catalog: async () => one, browse: async () => ({ itemSummaries: [] }) });
    assert.equal(market.partial, true);
});

test("photos that couldn't be read are an error, not a verdict on the copy", async () => {
    const check = (result: object) => checkPhotos(card("Pikachu", "1/200", "Test Set").printing, { kind: "raw" }, "v1|200000000001|0", SEARCH, undefined, {
        review: async () => result as never, details: async () => ({ cardCondition: null, price: 50, shipping: 5 }) as never, passes: () => false, number: async () => "1/200", strong: LIGHT_WEAR });
    await assert.rejects(check({ analysisOutcome: "invalid-response" }));
    await assert.rejects(check({ analysisOutcome: "no-usable-photos", photoCoverage: { failed: 2 } }));
    assert.equal(await check({ analysisOutcome: "no-usable-photos", photoCoverage: { failed: 0 } }), null);
    assert.equal(await check({ analysisOutcome: "assessed" }), null);
});

test("the route stays off until it's enabled, and checks its input", async t => {
    let searched = 0;
    const asked: unknown[] = [];
    const app = express().use(express.json()).use("/off", flipsRouter({ enabled: false })).use("/on", flipsRouter({ enabled: true, find: async (query, _signals, options) => { searched++; asked.push(options); return { label: query, cards: [] }; } }));
    const server = app.listen(0, "127.0.0.1");
    t.after(() => server.close());
    await new Promise(resolve => server.once("listening", resolve));
    const post = (path: string, body: unknown) => fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}${path}/search`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const off = await post("/off", { query: "Base Set" });
    assert.equal(off.status, 404);
    assert.equal((await off.json() as { code: string }).code, "FLIPS_OFF");
    assert.equal((await post("/on", { query: "x" })).status, 400);
    assert.deepEqual(await (await post("/on", { query: "  Base   Set " })).json(), { label: "Base Set", cards: [] });
    await post("/on", { query: "Base Set", fresh: true, more: "yes" });
    assert.deepEqual([searched, asked], [2, [{ fresh: false, more: false, conditions: [] }, { fresh: true, more: false, conditions: [] }]]);
});

test("a listing two cards both claim counts once", async () => {
    const { dependencies } = market(1);
    const two = [100, 200].map((price, index) => ({ cardId: index + 1, printings: [card("Pikachu", "1/200", "Test Set", { catalogId: `pkmnprices-${index + 1}` }, { NM: price })] }));
    const shared = item("Pikachu 1/200 Test Set NM", 90);
    const result = await findFlips("test set", SEARCH, undefined, { ...dependencies, catalog: async () => ({ label: "Test Set", target: { kind: "raw" }, cards: two }), browse: async () => ({ itemSummaries: [shared] }) });
    assert.deepEqual(result.cards.map(entry => entry.id), ["pkmnprices-1-holo-NM"]);
});

test("a set's gallery cards come with it", async () => {
    const detail = JSON.parse(await readFile("test/fixtures/value/charizard-base-detail.json", "utf8"));
    const lists: string[] = [];
    await flipCatalog("Crown Zenith", undefined, { find: async () => { throw new Error("not a card"); }, printings: async () => [], popular: async () => [], get: async (path: string) => {
        if (path.startsWith("/sets?")) return { data: [{ id: 1, name: "Crown Zenith: Galarian Gallery" }, { id: 2, name: "Crown Zenith" }, { id: 3, name: "Zenith" }] };
        if (!path.startsWith("/cards?")) return detail;
        lists.push(path);
        return { data: [] };
    } });
    assert.deepEqual(lists.map(path => /set_id=(\d+)/.exec(path)![1]), ["1", "2"]);
    assert.ok(lists.every(path => path.includes("per_page=11")));
});

test("a set is found by the catalog's shorter name too", async () => {
    const detail = JSON.parse(await readFile("test/fixtures/value/charizard-base-detail.json", "utf8"));
    const catalog = [{ id: 1, name: "Expedition" }, { id: 2, name: "Dragon" }, { id: 3, name: "Dragon Frontiers" }];
    for (const [typed, id] of [["Expedition Base Set", 1], ["Expedition", 1], ["EX Dragon", 2], ["EX Dragon Frontiers", 3]] as const) {
        const lists: string[] = [];
        const { label } = await flipCatalog(typed, undefined, { find: async () => { throw new Error("not a card"); }, printings: async () => [], popular: async () => [], get: async (path: string) => {
            if (path.startsWith("/sets?")) return { data: catalog.filter(set => set.name.toLowerCase().includes(new URLSearchParams(path.slice(6)).get("name")!)) };
            if (!path.startsWith("/cards?")) return detail;
            lists.push(path);
            return { data: [{ id: 4 }] };
        } });
        assert.deepEqual(lists.map(path => Number(/set_id=(\d+)/.exec(path)![1])), [id], typed);
        assert.equal(label, catalog.find(set => set.id === id)!.name);
    }
});

test("popular cards start from what sells most often, a batch at a time", async () => {
    const row = (id: number, sales30d: number, price = 100, printing = "Holofoil") => ({ tcgplayerId: String(id), printing, price, sales30d });
    assert.deepEqual(mostPopular([row(1, 5), row(2, 50), row(2, 9, 300, "1st Edition Holofoil"), row(3, 90, 40), row(4, 0)]).map(card => [card.tcgplayerId, card.printing]), [["2", "Holofoil"], ["1", "Holofoil"]]);
    const detail = JSON.parse(await readFile("test/fixtures/value/charizard-base-detail.json", "utf8"));
    const asked: string[] = [];
    const deps = { find: async () => { throw new Error("no card finder"); }, printings: async () => [], popular: async () => Array.from({ length: 30 }, (_, index) => row(index + 1, 100 - index)),
        get: async (path: string) => {
            const id = /tcg_player_id=(\d+)/.exec(path)?.[1];
            if (id) asked.push(id);
            return id ? { data: [{ id: Number(id), tcg_player_id: Number(id) }] } : { ...detail, id: Number(/cards\/(\d+)/.exec(path)![1]) };
        } };
    const first = await flipCatalog("Popular cards", undefined, deps);
    assert.deepEqual([first.cards.length, first.next, asked[0]], [22, "Popular cards 2", "1"]);
    assert.deepEqual(first.cards[0]!.only, ["Holofoil"]);
    const last = await flipCatalog("popular cards 2", undefined, deps);
    assert.deepEqual([last.cards.length, last.next, asked[22]], [8, undefined, "23"]);
});

const MORE = "1c1d8f90-2e3f-4a4b-8c9d-8e7f6a5b4c3d";
/** The coverage as the page words it. */
const counts = ({ coverage }: FlipMarket) => coverage && { priced: coverage.priced, cards: coverage.cards, next: coverage.next, uncheckedCopies: coverage.uncheckedCopies };
const worthBuying = (cards: Parameters<typeof cardFlips>[0][]) => bestCards(cards.map(entry => cardFlips(entry))).length;

test("a search says how many cards it priced, and carries on without reading eBay's lists again", async () => {
    const { dependencies, calls } = market(22);
    const contexts: unknown[] = [];
    const search = await startFlips("test set", SEARCH, undefined, { ...dependencies, prices: async (...input) => { contexts.push(getProviderContext().searchId); return dependencies.prices(...input); } });
    assert.deepEqual(counts(search.market), { priced: 8, cards: 22, next: 8, uncheckedCopies: 0 });
    assert.equal(search.market.searchedAt, NOW.toISOString());
    assert.equal(worthBuying(search.market.cards), 8);
    const second = await search.more(MORE);
    assert.deepEqual([counts(second), worthBuying(second.cards)], [{ priced: 16, cards: 22, next: 6, uncheckedCopies: 0 }, 16]);
    assert.deepEqual([contexts[0], contexts.at(-1)], [SEARCH, MORE], "each round has its own spending limits");
    const third = await search.more(MORE);
    assert.deepEqual([third.coverage, worthBuying(third.cards)], [undefined, 22]);
    assert.deepEqual([calls.browse.length, new Set(calls.priced).size, calls.priced.length, new Set(calls.photos).size, calls.photos.length], [22, 22, 22, 22, 22]);
});

test("copies past the photo limit are counted, and checked in the next round", async () => {
    const one = market(1, { browse: async () => ({ itemSummaries: Array.from({ length: 12 }, () => item("Pikachu 1/200 Test Set NM", 50)) }), prices: async () => ({ prices: { NM: { cents: 12_000, source: "pokescout", sales: 400, windowDays: 30 } }, image: null }) });
    const search = await startFlips("test set", SEARCH, undefined, one.dependencies);
    assert.deepEqual([counts(search.market), search.market.cards[0]!.listings.length], [{ priced: 1, cards: 1, next: 0, uncheckedCopies: 4 }, PHOTO_CHECKS]);
    const rest = await search.more(MORE);
    assert.deepEqual([rest.coverage, rest.cards[0]!.listings.length, one.calls.photos.length], [undefined, 12, 12]);
});

test("a card whose price lookup fails is tried once more, then no longer offered", async () => {
    const { dependencies } = market(9);
    const search = await startFlips("test set", SEARCH, undefined, { ...dependencies, prices: async (...input) => { if (input[0].number === "9/200") throw new Error("bad gateway"); return dependencies.prices(...input); } });
    assert.deepEqual([search.market.partial, search.market.coverage?.priced, search.market.coverage?.next], [true, 7, 2]);
    const second = await search.more(MORE);
    assert.deepEqual([second.partial, second.coverage, worthBuying(second.cards)], [true, undefined, 8]);
});

test("when time runs out the search ends with what it has, and later rounds pick up the rest", async () => {
    const never = () => new Promise<never>(() => {});
    // Out of time while pricing: what was priced stays, and nothing new starts.
    const pricing = new AbortController(), slow = market(12);
    let arrive!: () => void, asked = 0;
    const priced = await startFlips("test set", SEARCH, undefined, { ...slow.dependencies, soon: pricing.signal, prices: async (...input) => {
        if (++asked === 3) { setTimeout(() => pricing.abort(), 5); await new Promise<void>(resolve => { arrive = resolve; }); }
        else if (asked > 3) await never();
        return slow.dependencies.prices(...input);
    } });
    assert.deepEqual([priced.market.coverage?.priced, priced.market.partial, slow.calls.photos.length], [2, undefined, 0]);
    assert.equal(worthBuying(priced.market.cards), 0, "a copy nobody has checked is never shown as a flip");
    assert.equal(priced.market.coverage?.uncheckedCopies, 2);
    // A price that arrives late is kept for the next round.
    arrive();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await priced.more(MORE, undefined, AbortSignal.abort())).coverage?.priced, 3);

    // Out of time during a photo check: the copy waits, and passes in the next round.
    const checking = new AbortController(), photo = market(1);
    let hang = true;
    const checked = await startFlips("test set", SEARCH, undefined, { ...photo.dependencies, soon: checking.signal, photos: async (...input) => { if (hang) { setTimeout(() => checking.abort(), 5); return never(); } return photo.dependencies.photos(...input); } });
    assert.deepEqual([checked.market.coverage?.uncheckedCopies, worthBuying(checked.market.cards)], [1, 0]);
    hang = false;
    const after = await checked.more(MORE);
    assert.deepEqual([after.coverage, worthBuying(after.cards)], [undefined, 1]);

    // Out of time while reading eBay: the cards that were read are kept, the search says some are missing, and the next round reads them.
    const reading = new AbortController(), lists = market(12);
    let read = 0;
    const some = await startFlips("test set", SEARCH, undefined, { ...lists.dependencies, soon: reading.signal, browse: async parameters => { if (++read > 4 && !reading.signal.aborted) { setTimeout(() => reading.abort(), 5); return never(); } return lists.dependencies.browse(parameters); } });
    assert.deepEqual([some.market.cards.length, some.market.partial, counts(some.market)], [4, true, { priced: 0, cards: 4, next: 4, uncheckedCopies: 0 }]);
    const rest = await some.more(MORE);
    assert.deepEqual([rest.checked, rest.partial, rest.coverage?.cards, worthBuying(rest.cards), new Set(lists.calls.browse).size, lists.calls.browse.length], [12, undefined, 12, 8, 12, 12]);
    await assert.rejects(startFlips("test set", SEARCH, undefined, { ...market(2).dependencies, soon: AbortSignal.abort() }));
});

test("cheaper copies with no stated condition are mentioned, not counted in the wait", async () => {
    const titles = async () => ({ itemSummaries: [item("Pikachu 1/200 Test Set NM", 50), item("Pikachu 1/200 Test Set", 100), item("Pikachu 1/200 Test Set", 114), item("Pikachu 1/200 Test Set", 116)] });
    const { cards } = await findFlips("test set", SEARCH, undefined, market(1, { browse: titles }).dependencies);
    // $5 shipping puts the last two at $119 and $121, against a $120 resale price.
    assert.equal(cards[0]!.unstatedCopies, 2);
    assert.equal(cardFlips(cards[0]!).daysToSell, 1);
});

test("a running search says where it is, and shows a flip only once its photos passed", async () => {
    const steps: FlipProgress[] = [], checking = new Set<string>(), passed = new Set<string>();
    const { dependencies } = market(12);
    const { market: answer } = await startFlips("test set", SEARCH, undefined, { ...dependencies, onProgress: step => {
        steps.push(step);
        for (const { listings } of step.flips) for (const { itemId, unchecked } of listings) assert.ok(unchecked || passed.has(itemId), "a copy still being checked isn't shown as passed");
    }, photos: async (printing, target, id, ...rest) => {
        assert.ok(!checking.has(id));
        checking.add(id);
        await new Promise(resolve => setTimeout(resolve, checking.size * 3));
        passed.add(id);
        // The first card's copy turns out damaged.
        return { ...await dependencies.photos(printing, target, id, ...rest), ...(checking.size === 1 && { condition: "DMG" as const }) };
    } });
    assert.deepEqual([...new Set(steps.map(({ stage }) => stage))], FLIP_STAGES);
    assert.deepEqual([steps[0]!.cards, steps[1]!.cards, steps[1]!.read], [0, 12, 0]);
    const last = (stage: FlipStage) => steps.findLast(step => step.stage === stage)!;
    assert.deepEqual([last("listings").read, last("listings").listings, last("listings").now?.name], [12, 24, "Pikachu"]);
    assert.deepEqual([last("prices").priced, last("prices").toPrice], [8, 8]);
    assert.deepEqual([last("photos").checked, last("photos").toCheck, last("photos").underLimit], [8, 8, 8]);
    const landed = steps.map(({ flips }) => flips.length).filter((count, index, all) => count !== all[index - 1]);
    assert.ok(landed.length > 3 && landed.every((count, index) => count === index), "flips arrive one at a time and stay");
    assert.deepEqual(last("photos").flips, answer.cards.filter(card => cardFlips(card).best), "the last step is the answer");
    // A page that went away doesn't stop the search.
    await startFlips("test set", SEARCH, undefined, { ...market(1).dependencies, onProgress: () => { throw new Error("gone"); } });
});

test("a streamed search reports each step, and Stop ends it with the flips it has", async t => {
    const { dependencies } = market(6);
    let held = 0, passed = 0;
    const find = createFlipSearches({ start: (query, id, signal, options) => startFlips(query, id, signal, { ...dependencies, ...options, photos: async (...input) => {
        if (passed >= 2 && !options?.soon?.aborted) { held++; return new Promise<never>(() => {}); }
        passed++;
        return dependencies.photos(...input);
    } }) });
    const server = express().use(express.json()).use("/", flipsRouter({ enabled: true, find })).listen(0, "127.0.0.1");
    t.after(() => server.close());
    await new Promise(resolve => server.once("listening", resolve));
    const post = (path: string, body: unknown, accept = "application/x-ndjson") => fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Accept: accept }, body: JSON.stringify(body) });
    const events: FlipEvent[] = [];
    const response = await post("/search", { query: "Test Set" });
    let buffer = "", stopped = false;
    for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
        buffer += chunk;
        const lines = buffer.split("\n");
        buffer = lines.pop()!;
        events.push(...lines.map(line => JSON.parse(line) as FlipEvent));
        const last = events.at(-1)!;
        if (!stopped && "progress" in last && last.progress.flips.length === 2) {
            stopped = true;
            assert.equal((await post("/stop", { id: (events[0] as { id: string }).id })).status, 204);
        }
    }
    const answer = events.at(-1) as { market: FlipMarket };
    assert.ok(held > 0 && "id" in events[0]!);
    assert.deepEqual([worthBuying(answer.market.cards), answer.market.coverage?.uncheckedCopies, answer.market.partial], [2, 4, undefined]);
    // The plain answer is the saved one, and asking for more checks the copies that were left.
    assert.deepEqual(await (await post("/search", { query: "Test Set" }, "application/json")).json(), answer.market);
    assert.equal((await post("/stop", { id: "unknown" })).status, 204);
});

test("a recent answer is given again; asking afresh, or a late return, searches again", async () => {
    let started = 0, rounds = 0, time = 0, release!: () => void;
    const start = async (query: string): Promise<FlipSearch> => {
        const id = ++started;
        return { market: { label: `${query} ${id}`, cards: [], coverage: { priced: 8, cards: 20, next: 8, uncheckedCopies: 0 } },
            more: async () => { rounds++; await new Promise<void>(resolve => { release = resolve; }); return { label: `${query} ${id} more`, cards: [] }; } };
    };
    const find = createFlipSearches({ start, now: () => time }), signals = { asked: new AbortController().signal, server: new AbortController().signal };
    const label = async (query: string, options = {}) => (await find(query, signals, options)).label;
    assert.deepEqual([await label("Jungle"), await label("jungle"), started], ["Jungle 1", "Jungle 1", 1]);
    assert.equal(await label("Jungle", { fresh: true }), "Jungle 2");
    // Two taps run one round, and its answer replaces the saved one.
    const taps = [label("Jungle", { more: true }), label("Jungle", { more: true })];
    await new Promise(resolve => setImmediate(resolve));
    release();
    assert.deepEqual([await Promise.all(taps), rounds, await label("Jungle"), await label("Jungle", { more: true }), rounds], [["Jungle 2 more", "Jungle 2 more"], 1, "Jungle 2 more", "Jungle 2 more", 1]);
    time = KEEP_SEARCH_MS;
    assert.equal(await label("Jungle"), "Jungle 3");
    for (let index = 0; index < 10; index++) await label(`Set ${index}`);
    const before = started;
    await label("Jungle");
    assert.equal(started, before + 1, "only the last few searches are kept");
});

test("a failed search or round isn't saved over a good answer", async () => {
    let fail = true;
    const find = createFlipSearches({ start: async () => { if (fail) throw new Error("down"); return { market: { label: "ok", cards: [], coverage: { priced: 1, cards: 2, next: 1, uncheckedCopies: 0 } }, more: async () => { throw new Error("down"); } }; } });
    const signals = { asked: new AbortController().signal, server: new AbortController().signal };
    await assert.rejects(find("Jungle", signals));
    fail = false;
    assert.equal((await find("Jungle", signals)).label, "ok");
    await assert.rejects(find("Jungle", signals, { more: true }));
    await assert.rejects(find("Jungle", signals, { more: true }));
    assert.equal((await find("Jungle", signals)).label, "ok");
});

test("each stage logs what it kept and left out, and why, without a title or a seller", async t => {
    const lines: Record<string, any>[] = [];
    t.mock.method(console, "info", (name: string, text: string) => { if (name === "flip-stage") lines.push(JSON.parse(text)); });
    const { dependencies } = market(1, { browse: async () => ({ itemSummaries: [item("Pikachu 1/200 NM", 50), item("Pikachu 1/200 NM Japanese", 50), item("Raichu 2/200 NM", 30), item("Pikachu 1/200 NM", 2), item("Pikachu 1/200 NM", 30, { buyingOptions: ["AUCTION"] })] }) });
    await findFlips("test set", SEARCH, undefined, dependencies);
    assert.ok(lines.every(line => line.searchId === SEARCH));
    assert.deepEqual([...new Set(lines.map(({ stage }) => stage))], ["cards", "listings", "price", "answer"]);
    const listings = lines.find(({ stage }) => stage === "listings")!;
    assert.deepEqual([listings.read, listings.kept], [5, 1]);
    assert.equal(Object.values(listings.leftOut as Record<string, number>).reduce((sum, count) => sum + count, 0), 4);
    assert.equal(listings.leftOut["too cheap to be this card"], 1);
    assert.doesNotMatch(JSON.stringify(lines), /Japanese|Raichu/);
});

/** Cards 1 to 12 have a cheap Near Mint copy, 13 to 22 a cheap Lightly Played one. */
const mixed = () => {
    const seen = { priced: [] as string[], photos: [] as string[] }, codeOf = (number: string) => Number(number.split("/")[0]) <= 12 ? "NM" : "LP";
    const { dependencies, calls } = market(22);
    const ids = new Map<string, string>();
    dependencies.browse = async parameters => {
        const number = /\((\d+\/200)/.exec(parameters.get("q")!)![1]!, copy = item(`Pikachu ${number} Test Set ${codeOf(number)}`, 50);
        calls.browse.push(number);
        ids.set(copy.itemId, number);
        return { itemSummaries: [copy] };
    };
    dependencies.catalog = async () => ({ label: "Test Set", target: { kind: "raw" }, cards: Array.from({ length: 22 }, (_, index) => ({ cardId: index + 1, printings: [card("Pikachu", `${index + 1}/200`, "Test Set", { catalogId: `pkmnprices-${index + 1}`, cardId: index + 1 }, { NM: 115, LP: 110 })] })) });
    const resale = { cents: 12_000, source: "pokescout" as const, sales: 40, windowDays: 30 };
    dependencies.prices = async printing => { seen.priced.push(codeOf(printing.number)); return { prices: { NM: resale, LP: resale }, image: null }; };
    dependencies.photos = async (_printing, _target, id) => { const code = codeOf(ids.get(id)!) as "NM" | "LP"; seen.photos.push(code); return { condition: code, itemCents: 5000, shippingCents: 500 }; };
    return { dependencies, calls, seen };
};

test("a chosen condition is priced and checked first, and changing it later reads nothing again", async () => {
    const { dependencies, calls, seen } = mixed();
    const search = await startFlips("test set", SEARCH, undefined, { ...dependencies, conditions: ["LP"] });
    assert.deepEqual([new Set(seen.priced), new Set(seen.photos), seen.priced.length], [new Set(["LP"]), new Set(["LP"]), 8]);
    assert.equal(search.market.cards.length, 22, "the answer still holds every condition");
    const played = inConditions(search.market, ["LP"]), mint = inConditions(search.market, ["NM"]);
    assert.deepEqual([played.cards.length, counts(played)], [10, { priced: 8, cards: 10, next: 2, uncheckedCopies: 0 }]);
    assert.deepEqual([mint.cards.length, counts(mint)], [12, { priced: 0, cards: 12, next: 8, uncheckedCopies: 0 }]);
    assert.deepEqual(counts(inConditions(search.market, [])), { priced: 8, cards: 22, next: 8, uncheckedCopies: 0 });
    const rest = await search.more(MORE, undefined, undefined, undefined, ["LP"]);
    assert.deepEqual([seen.priced.length, inConditions(rest, ["LP"]).coverage, worthBuying(inConditions(rest, ["LP"]).cards)], [10, undefined, 10]);
    const other = await search.more(MORE, undefined, undefined, undefined, ["NM"]);
    assert.deepEqual([counts(inConditions(other, ["NM"]))?.priced, calls.browse.length], [8, 22]);
});

test("a copy whose title gives no condition is read whatever is chosen, then counts only where it belongs", async () => {
    const { dependencies } = market(1), resale = { cents: 12_000, source: "pokescout" as const, sales: 40, windowDays: 30 };
    const find = (said: "LP" | "MP", photos: "LP" | "MP") => findFlips("test set", SEARCH, undefined, { ...dependencies, conditions: ["LP"],
        catalog: async () => ({ label: "Test Set", target: { kind: "raw" }, cards: [{ cardId: 1, printings: [card("Pikachu", "1/200", "Test Set", {}, { NM: 115, LP: 112, MP: 110 })] }] }),
        browse: async () => ({ itemSummaries: [item("Pikachu 1/200 Test Set", 47)] }), seller: async () => said,
        prices: async () => ({ prices: { NM: resale, LP: resale, MP: resale }, image: null }), photos: async () => ({ condition: photos, itemCents: 5000, shippingCents: 500 }) });
    assert.equal(worthBuying(inConditions(await find("LP", "LP"), ["LP"]).cards), 1);
    assert.equal(inConditions(await find("MP", "MP"), ["LP"]).cards.length, 0, "the seller calls it something else");
    assert.equal(inConditions(await find("LP", "MP"), ["LP"]).cards.length, 0, "its photos show more wear than was asked for");
});

test("a chosen condition the catalog has no price for is still priced on request", async () => {
    const { dependencies, seen } = mixed(), { catalog } = dependencies;
    const search = await startFlips("test set", SEARCH, undefined, { ...dependencies, conditions: ["LP"], catalog: async (...input) => {
        const found = await catalog(...input);
        for (const { printings } of found.cards.slice(20)) printings[0]!.guide = { NM: 115 };
        return found;
    } });
    let market = search.market;
    for (let round = 0; round < 3 && inConditions(market, ["LP"]).coverage; round++) market = await search.more(MORE, undefined, undefined, undefined, ["LP"]);
    assert.equal(inConditions(market, ["LP"]).coverage, undefined, "nothing stays counted as left once it can't be priced");
    assert.ok(seen.priced.length <= 10);
});

test("conditions reach the search as known codes, and one saved answer serves every choice", async () => {
    const started: unknown[] = [];
    const find = createFlipSearches({ start: async (_query, _id, _signal, { conditions } = {}) => {
        started.push(conditions);
        return { market: { label: "ok", cards: [], coverage: { priced: 1, cards: 2, next: 1, uncheckedCopies: 0 } }, more: async (_more, _stop, _late, _listen, conditions) => { started.push(conditions); return { label: "more", cards: [] }; } };
    } });
    const app = express().use(express.json()).use("/flips", flipsRouter({ enabled: true, find }));
    const server = app.listen(0);
    try {
        const ask = (body: object) => fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/flips/search`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: "test set", ...body }) }).then(response => response.json());
        await ask({ conditions: ["MP", "DMG", "NM", 7] });
        await ask({ conditions: ["HP"] });
        await ask({ conditions: ["HP"], more: true });
        await ask({ conditions: "NM", fresh: true });
        await ask({ conditions: ["HP", "MP", "LP", "NM"], fresh: true });
        assert.deepEqual(started, [["NM", "MP"], ["HP"], [], []]);
    } finally { server.close(); }
});
