import assert from "node:assert/strict";
import test from "node:test";
import { purchaseCost, saleProceeds } from "../../shared/calculators/flip.ts";
import { bestCards, cardFlips, FLIP_DEFAULTS, nearMisses, type FlipCard, type FlipListing } from "../../shared/calculators/market.ts";
import { days, dollars, parseDollars, parsePercent, percent, signed, wait } from "../../client/src/components/flips/format.ts";
import { readSettings, saveSettings } from "../../client/src/components/flips/settings.ts";
import { sampleMarket } from "../../client/src/components/flips/sample.ts";

const listing = (itemId: string, itemCents: number, more: Partial<FlipListing> = {}): FlipListing => ({ itemId, url: `https://www.ebay.com/itm/${itemId}`, itemCents, shippingCents: 0, acceptsOffers: false, ...more });
const card = (id: string, listings: FlipListing[], more: Partial<FlipCard> = {}): FlipCard => ({ id, name: id, set: "Set", number: "1", imageUrl: null, condition: { kind: "raw", label: "Near Mint" },
    resale: { cents: 20_000, source: "test", sales: 30, windowDays: 30 }, listings, ...more });

test("each copy waits behind its cheaper copies, never behind itself", () => {
    const entry = cardFlips(card("a", [listing("low", 9_000), listing("mid", 9_500), listing("high", 21_000)]));
    const waits = Object.fromEntries(entry.flips.map(f => [f.copy.itemId, f.cheaperCopies]));
    assert.deepEqual(waits, { low: 1, mid: 1, high: 2 });
    assert.equal(entry.best?.copy.itemId, "low");
});

test("the limit includes shipping, meets the goals at the cautious price, and one cent more doesn't", () => {
    const entry = cardFlips(card("a", [listing("1", 9_000)])), { targets } = FLIP_DEFAULTS, limit = entry.limitCents!;
    const keep = saleProceeds(Math.floor(20_000 * (1 - entry.room)), "raw").keepCents;
    const meets = (cents: number) => { const cost = purchaseCost(cents, 0).totalCents; return keep - cost >= targets.minProfitCents && keep - cost >= cost * targets.minReturn; };
    assert.ok(meets(limit) && !meets(limit + 1));
    // At the break-even price the estimate still leaves something; a cent or two more doesn't.
    const full = saleProceeds(20_000, "raw").keepCents;
    assert.ok(full - purchaseCost(entry.breakEvenCents!, 0).totalCents > 0 && full - purchaseCost(entry.breakEvenCents! + 1, 0).totalCents <= 0);
});

test("a card with no price, no copies or no workable price is never a flip", () => {
    const unpriced = cardFlips(card("a", [listing("1", 100)], { resale: null }));
    assert.deepEqual([unpriced.best, unpriced.flips.length, unpriced.limitCents], [null, 0, null]);
    const unlisted = cardFlips(card("b", []));
    assert.equal(unlisted.best, null);
    assert.ok(unlisted.limitCents! > 0 && unlisted.daysToSell === 1);
    const cheap = cardFlips(card("c", [listing("2", 100)], { resale: { cents: 600, source: "test", sales: 30, windowDays: 30 } }));
    assert.deepEqual([cheap.best, cheap.limitCents, cheap.breakEvenCents], [null, null, null]);
    assert.deepEqual(bestCards([unpriced, unlisted, cheap]), []);
    assert.deepEqual(nearMisses([unpriced, unlisted, cheap]), []);
});

test("few sales mark the price as estimated and lower the limit", () => {
    const resale = { cents: 20_000, source: "test", windowDays: 30 };
    const firm = cardFlips(card("a", [listing("1", 9_000)], { resale: { ...resale, sales: 10 } })), thin = cardFlips(card("a", [listing("1", 9_000)], { resale: { ...resale, sales: 9 } }));
    assert.deepEqual([firm.estimated, thin.estimated], [false, true]);
    assert.ok(thin.limitCents! < firm.limitCents!);
});

test("an offer is ranked by what it makes at the offer, below anything to buy outright", () => {
    const ask = cardFlips(card("ask", [listing("1", 9_800)])).limitCents!;
    const small = cardFlips(card("small", [listing("1", ask + 200, { acceptsOffers: true })]));
    const large = cardFlips(card("large", [listing("2", Math.floor(ask * 1.15), { acceptsOffers: true })]));
    const buy = cardFlips(card("buy", [listing("3", ask)]));
    assert.deepEqual([small.best?.verdict, large.best?.verdict, buy.best?.verdict], ["offer", "offer", "buy"]);
    const order = bestCards([large, small, buy]);
    assert.equal(order[0].card.id, "buy");
    assert.ok(order[1].best!.profitAtOfferCents! >= order[2].best!.profitAtOfferCents!);
});

test("near misses are the cards closest to their limit, leaving out slow sellers", () => {
    const over = (id: string, by: number, more?: Partial<FlipCard>) => { const limit = cardFlips(card(id, [], more)).limitCents!; return cardFlips(card(id, [listing(id, Math.round(limit * by))], more)); };
    const slow = over("slow", 1.01, { resale: { cents: 20_000, source: "test", sales: 1, windowDays: 180 } });
    const near = nearMisses([over("far", 1.6), over("close", 1.05), slow, over("middle", 1.2)], FLIP_DEFAULTS, 2);
    assert.deepEqual(near.map(({ entry }) => entry.card.id), ["close", "middle"]);
    assert.ok(near[0].cheapestCents > near[0].limitCents);
});

test("the sample sets cover flips, offers, an estimated price and a set with none", async () => {
    const flips = async (query: string) => { const market = await sampleMarket(query); assert.equal(market.sample, true); return market.cards.map(entry => cardFlips(entry)); };
    const delta = bestCards(await flips("delta reign"));
    assert.ok(delta.some(entry => entry.best!.verdict === "buy") && delta.some(entry => entry.best!.verdict === "offer") && delta.some(entry => entry.estimated));
    const celebration = await flips("30th Celebration");
    assert.equal(bestCards(celebration).length, 0);
    assert.equal(nearMisses(celebration).length, 3);
    assert.equal((await sampleMarket("kecleon")).cards.length, 1);
    assert.deepEqual((await sampleMarket("nothing like it")).cards, []);
    assert.deepEqual((await sampleMarket(" !? ")).cards, []);
});

test("amounts are written and read back without losing a cent", () => {
    assert.deepEqual([dollars(12_900), dollars(5_248), dollars(125_005), dollars(-477), signed(2_000), signed(-50)], ["$129", "$52.48", "$1,250.05", "\u2212$4.77", "+$20", "\u2212$0.50"]);
    for (const cents of [0, 5, 1_999, 5_509, 1_234_567]) assert.equal(parseDollars(dollars(cents)), cents);
    assert.deepEqual(["", "abc", "-5", "1.234", "1e3"].map(parseDollars), [null, null, null, null, null]);
    for (const rate of [0, 0.0753, 0.1325, 0.99]) assert.equal(parsePercent(percent(rate)), rate);
    assert.deepEqual(["100", "", "-1", "13.255"].map(parsePercent), [null, null, null, null]);
    assert.deepEqual([days(1), days(6), days(21), days(90), wait(30)], ["1 day", "6 days", "3 weeks", "3 months", "1 month"]);
});

test("saved settings keep only changes, and damaged ones fall back to the defaults", t => {
    const store = new Map<string, string>();
    const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) } });
    t.after(() => { if (before) Object.defineProperty(globalThis, "localStorage", before); else delete (globalThis as { localStorage?: unknown }).localStorage; });
    const mine = { costs: { ...FLIP_DEFAULTS.costs, feeRate: 0.1 }, targets: { ...FLIP_DEFAULTS.targets, sellWithinDays: 30 }, conditions: "all" as const };
    saveSettings(mine);
    assert.deepEqual(JSON.parse([...store.values()][0]), { costs: { feeRate: 0.1 }, targets: { sellWithinDays: 30 } });
    assert.deepEqual(readSettings(), mine);
    saveSettings(FLIP_DEFAULTS);
    assert.equal(store.size, 0);
    for (const bad of ["{", '{"costs":{"feeRate":13}}', '{"targets":{"sellWithinDays":0}}', '{"costs":{"shipOutCents":{"raw":-1}}}']) { store.set("pokescout:flip-settings", bad); assert.deepEqual(readSettings(), FLIP_DEFAULTS); }
});
