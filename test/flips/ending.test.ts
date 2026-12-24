import { test } from "node:test";
import assert from "node:assert/strict";
import { auctionBatch, auctionQuery } from "../../shared/flips.ts";
import { cardFlips, isFlip } from "../../shared/calculators/market.ts";
import type { CardPrinting } from "../../shared/market-value.ts";
import { EbayError } from "../../server/ebay/api.ts";
import { EBAY_SEARCH_CALL_CAP } from "../../server/ebay/search-budget.ts";
import { AUCTION_CARDS, startEndingAuctions, type EndingDependencies } from "../../server/flips/ending.ts";
import type { FlipItem } from "../../server/flips/match.ts";
import { PHOTO_CHECKS, type FlipCandidate } from "../../server/flips/search.ts";
import { getProviderContext } from "../../server/lib/provider-context.ts";

// Every listing here is made up.
const NOW = new Date("2026-12-24T18:00:00.000Z");
const candidate = (cardId: number): FlipCandidate => ({ cardId, printings: [{ guide: { NM: 200 }, printing: { catalogId: `pkmnprices-${cardId}`, cardId, name: "Pikachu", number: `${cardId}/200`, set: "Test Set", finish: "holo", edition: null, variant: "Holofoil", image: null } as CardPrinting }] });
let next = 0;
const auction = (cardId: number, bid: number, hours: number, words = "NM"): FlipItem => ({ itemId: `v1|${400000000000 + ++next}|0`, title: `Pikachu ${cardId}/200 Test Set ${words}`, currentBidPrice: { value: String(bid), currency: "USD" }, bidCount: 3,
    buyingOptions: ["AUCTION"], itemEndDate: new Date(NOW.getTime() + hours * 3_600_000).toISOString() });
const forSale = (cardId: number, price: number): FlipItem => ({ itemId: `v1|${400000000000 + ++next}|0`, title: `Pikachu ${cardId}/200 Test Set NM`, price: { value: String(price), currency: "USD" }, buyingOptions: ["FIXED_PRICE"] });

async function run(auctions: FlipItem[], fixed: FlipItem[] = [], overrides: Partial<EndingDependencies> = {}) {
    const browsed: URLSearchParams[] = [], checked: string[] = [], contexts: unknown[] = [];
    const { market } = await startEndingAuctions("Auctions ending soon", "3b0c7e8f-1d2e-4f3a-9b8c-7d6e5f4a3b2c", undefined, {
        popular: async () => Array.from({ length: AUCTION_CARDS + 1 }, (_, index) => ({ tcgplayerId: String(index), printing: "Holofoil", price: 200, sales30d: 50 })),
        vintage: async () => [], candidates: async () => ({ cards: [1, 2, 3].map(candidate), missed: 0 }), now: () => NOW, quoteShipping: () => 5,
        browse: async parameters => {
            browsed.push(parameters);
            return { itemSummaries: parameters.get("sort") === "endingSoonest" ? auctions : fixed.filter(item => item.title!.includes(parameters.get("q")!.match(/\d+\/200/)![0])) };
        },
        prices: async () => ({ prices: { NM: { cents: 20_000, source: "pokescout", sales: 40, windowDays: 90 }, LP: { cents: 15_000, source: "pokescout", sales: 40, windowDays: 90 } }, image: null }),
        photos: async (_printing, _target, id) => {
            checked.push(id);
            contexts.push(getProviderContext().listingType);
            return { condition: "NM", shippingCents: 500, itemCents: 4500 };
        },
        seller: async () => "NM", ...overrides });
    return { market, browsed, checked, contexts };
}
const flips = (market: Awaited<ReturnType<typeof run>>["market"]) => market.cards.flatMap(card => cardFlips(card).flips.filter(isFlip).map(({ copy }) => copy.itemId));

test("the search is asked for by name, a batch of cards at a time", () => {
    assert.deepEqual(["Auctions ending soon", "auctions ending soon 3", "Auctions"].map(auctionBatch), [1, 3, null]);
    assert.equal(auctionBatch(auctionQuery(2)), 2);
});

test("auctions under the limit are photo-checked and shown, soonest first; dear, ended and far ones aren't", async () => {
    const late = auction(1, 20, 9), soon = auction(2, 40, 1), dear = auction(3, 150, 2), over = auction(3, 20, -1);
    const { market, browsed, checked, contexts } = await run([late, soon, dear, over]);
    assert.deepEqual([market.auctions, market.next], [true, "Auctions ending soon 2"]);
    assert.deepEqual(checked, [soon.itemId, late.itemId]);
    assert.deepEqual(new Set(contexts), new Set(["auction"]));
    assert.deepEqual(new Set(flips(market)), new Set([soon.itemId, late.itemId]));
    // The price comes from the photo check's fresh read of the listing.
    const listing = market.cards.flatMap(card => card.listings).find(({ itemId }) => itemId === soon.itemId)!;
    assert.deepEqual([listing.itemCents, listing.auction], [4500, { endsAt: soon.itemEndDate, bids: 3 }]);
    // One call for the auctions of all three cards, then one for each card that has one.
    assert.equal(browsed.length, 3);
    assert.match(browsed[0]!.get("filter")!, /buyingOptions:\{AUCTION\}.*itemEndDate:\[\.\.2026-12-25T06:00:00Z\]/);
});

test("copies already for sale lengthen the wait but are never flips here, and nothing passes unchecked", async () => {
    const live = auction(1, 20, 2), cheap = forSale(1, 60);
    const { market, checked } = await run([live], [cheap, forSale(1, 150), forSale(1, 160)]);
    assert.deepEqual(checked, [live.itemId]);
    assert.deepEqual(flips(market), [live.itemId]);
    const card = market.cards.find(({ listings }) => listings.some(({ itemId }) => itemId === live.itemId))!;
    assert.ok(cardFlips(card).flips.find(({ copy }) => copy.itemId === live.itemId)!.cheaperCopies >= 2);
    assert.deepEqual(flips((await run([live], [], { photos: async () => null })).market), []);
});

test("a full search stays within its eBay calls", async () => {
    let calls = 0;
    const cards = Array.from({ length: AUCTION_CARDS }, (_, index) => candidate(index + 1));
    const many = cards.flatMap(({ cardId }) => [auction(cardId, 20, 2, ""), auction(cardId, 21, 3, ""), auction(cardId, 22, 4)]);
    await run(many, [], { candidates: async () => ({ cards, missed: 0 }), browse: async parameters => { calls++; return { itemSummaries: parameters.get("sort") === "endingSoonest" ? many : [] }; },
        photos: async () => { calls++; return null; }, seller: async () => { calls++; return null; } });
    assert.ok(calls > 15 && calls <= EBAY_SEARCH_CALL_CAP, String(calls));
});

test("a search eBay calls too large is split until it fits, and one that never fits only leaves its card out", async () => {
    const cards = Array.from({ length: 8 }, (_, index) => candidate(index + 1)), sent = cards.map(({ cardId }) => auction(cardId, 20, cardId));
    let calls = 0;
    const { market } = await run([], [], { candidates: async () => ({ cards, missed: 0 }), browse: async parameters => {
        calls++;
        const query = parameters.get("q")!;
        if (parameters.get("sort") !== "endingSoonest") return { itemSummaries: [] };
        if (/\b3\/200/.test(query)) throw new EbayError("too large to return", 400);
        return { itemSummaries: sent.filter(item => query.includes(item.title!.match(/\d+\/200/)![0])) };
    } });
    assert.deepEqual(new Set(flips(market)), new Set(sent.filter((_, index) => index !== 2).map(item => item.itemId)));
    assert.equal(market.partial, true);
    assert.ok(calls <= EBAY_SEARCH_CALL_CAP - PHOTO_CHECKS);
    await assert.rejects(run([], [], { browse: async () => { throw new EbayError("busy", 429); } }), /busy/);
});

test("a card whose number has no total gets a search of its own by name and set", async () => {
    const mew = candidate(9);
    mew.printings[0]!.printing = { ...mew.printings[0]!.printing, name: "Mewtwo", number: "1", set: "Test Set" };
    const live = { ...auction(9, 20, 2), title: "Mewtwo #1 Test Set NM" };
    const { market } = await run([], [], { candidates: async () => ({ cards: [candidate(1), mew], missed: 0 }),
        browse: async parameters => ({ itemSummaries: parameters.get("sort") === "endingSoonest" && /Mewtwo 1 Test Set/i.test(parameters.get("q")!) ? [live] : [] }) });
    assert.deepEqual([flips(market), market.partial ?? false], [[live.itemId], false]);
    // Ancient Mew is the only card of its name, and nobody writes the catch-all set it's filed under.
    const ancient = candidate(9), found = { ...live, title: "Pokémon TCG Ancient Mew Movie Promo NM" };
    ancient.printings[0]!.printing = { ...mew.printings[0]!.printing, name: "Ancient Mew", set: "Miscellaneous Cards & Products" };
    const byName = await run([], [], { candidates: async () => ({ cards: [ancient], missed: 0 }),
        browse: async parameters => ({ itemSummaries: parameters.get("sort") === "endingSoonest" && parameters.get("q") === "ancient mew" ? [found] : [] }) });
    assert.deepEqual(flips(byName.market), [found.itemId]);
});

test("a batch with nothing to bid on leads to the next one, while its calls fit", async () => {
    const popular = async () => Array.from({ length: AUCTION_CARDS * 9 }, (_, index) => ({ tcgplayerId: String(index), printing: "Holofoil", price: 200, sales30d: 50 }));
    const live = auction(2, 20, 2), batches: number[] = [];
    const candidates: EndingDependencies["candidates"] = async cards => { batches.push(cards.length); return { cards: [candidate(batches.length)], missed: 0 }; };
    const { market } = await run([live], [], { popular, candidates });
    assert.deepEqual([flips(market), market.next, batches.length], [[live.itemId], "Auctions ending soon 3", 2]);
    // Several batches fit in the 22 calls that finding auctions may use.
    batches.length = 0;
    const wide = Array.from({ length: AUCTION_CARDS }, (_, index) => candidate(index + 101));
    const none = await run([], [], { popular, candidates: async cards => { batches.push(cards.length); return { cards: wide, missed: 0 }; } });
    assert.ok(none.browsed.length <= EBAY_SEARCH_CALL_CAP - 8, String(none.browsed.length));
    assert.ok(batches.length > 1);
    assert.equal(none.market.next, `Auctions ending soon ${batches.length + 1}`);
});

test("an auction that meets the auction goals but not the usual ones is still priced and photo-checked", async () => {
    // At $200 the usual goals stop at $111.25 delivered and the auction goals at $116.08.
    const { mostAtGuide } = await import("../../server/flips/run.ts"), { AUCTION_TARGETS } = await import("../../shared/calculators/costs.ts");
    const usual = mostAtGuide(200)!, looser = mostAtGuide(200, AUCTION_TARGETS)!;
    assert.ok(looser > usual + 100);
    const between = auction(1, (looser - 500) / 100, 2), above = auction(2, (looser - 499) / 100, 2);
    assert.deepEqual((await run([between, above])).checked, [between.itemId]);
});

test("an auction with no shipping quote costs the usual guess more", async () => {
    // $116.08 delivered is the limit at $200, and unquoted shipping is taken as $7.
    const live = auction(1, 109, 2), over = auction(2, 109.5, 2);
    assert.deepEqual((await run([live, over], [], { quoteShipping: () => null })).checked, [live.itemId]);
});

test("a card's other printings count too, so a cheap 1st Edition auction isn't missed", async () => {
    const card = candidate(1), first = { ...card.printings[0]!, guide: { NM: 400 }, printing: { ...card.printings[0]!.printing, edition: "first-edition" as const, variant: "1st Edition Holofoil" } };
    const live = auction(1, 80, 2, "1st Edition NM");
    const { market } = await run([live], [], { candidates: async () => ({ cards: [{ ...card, printings: [card.printings[0]!, first], only: ["Holofoil"] }, { ...card, printings: [card.printings[0]!, first], only: ["1st Edition Holofoil"] }], missed: 0 }) });
    assert.deepEqual([flips(market), market.checked], [[live.itemId], 1]);
});

test("after the fast-selling cards come the older sets' cards, each once and only when a batch gets there", async () => {
    const asked: string[][] = [];
    const candidates: EndingDependencies["candidates"] = async cards => { asked.push(cards.map(({ tcgplayerId }) => tcgplayerId)); return { cards: [], missed: 0 }; };
    const popular = async () => Array.from({ length: AUCTION_CARDS + 1 }, (_, index) => ({ tcgplayerId: String(index), printing: "Holofoil", price: 200, sales30d: 50 }));
    let read = 0;
    const vintage = async () => { read++; return [{ cardId: 1, tcgplayerId: "3" }, { cardId: 2, tcgplayerId: "v1" }]; };
    const { market } = await run([], [], { popular, candidates, vintage });
    assert.deepEqual([asked.length, asked[1], market.next, read], [2, [String(AUCTION_CARDS), "v1"], undefined, 1]);
    const found = await run([auction(1, 20, 2)], [], { popular, vintage: async () => { throw new Error("read too early"); } });
    assert.equal(found.market.next, "Auctions ending soon 2");
});

test("without a fast-selling list the older sets are searched, and with neither the search ends", async () => {
    const asked: number[] = [], candidates: EndingDependencies["candidates"] = async cards => { asked.push(cards.length); return { cards: [], missed: 0 }; };
    const none = await run([], [], { popular: async () => [], candidates });
    assert.deepEqual([asked, none.market.cards, none.market.next], [[0], [], undefined]);
    await run([], [], { popular: async () => [], candidates, vintage: async () => [{ cardId: 1, tcgplayerId: "v1" }] });
    assert.deepEqual(asked, [0, 1]);
});

test("an auction ending days from now isn't shown because it also has a Buy It Now price", async () => {
    const live = auction(1, 20, 2), far = { ...auction(1, 21, 200), price: { value: "90", currency: "USD" }, buyingOptions: ["AUCTION", "FIXED_PRICE"] };
    const { market } = await run([live], [far]);
    assert.deepEqual(market.cards.flatMap(card => card.listings.map(({ itemId }) => itemId)), [live.itemId]);
});

test("an auction whose photos show the Shadowless card is priced as that card", async () => {
    const live = auction(1, 20, 2), twin = candidate(501).printings[0]!, asked: number[] = [];
    twin.printing = { ...twin.printing, set: "Base Set (Shadowless)", edition: "shadowless" };
    const { market } = await run([live], [], {
        prices: async printing => { asked.push(printing.cardId); return { prices: { NM: { cents: 20_000, source: "pokescout", sales: 40, windowDays: 90 }, HP: { cents: printing.cardId === 501 ? 30_000 : 4_000, source: "pokescout", sales: 40, windowDays: 90 } }, image: null }; },
        photos: async () => ({ condition: "HP", shippingCents: 500, itemCents: 4500, printing: twin }) });
    const card = market.cards.find(({ listings }) => listings.some(({ itemId }) => itemId === live.itemId))!;
    assert.deepEqual([card.set, card.resale?.cents, card.condition], ["Base Set (Shadowless)", 30_000, { kind: "raw", label: "Heavily Played" }]);
    assert.deepEqual([asked, flips(market), market.checked], [[1, 501], [live.itemId], 3]);
});
