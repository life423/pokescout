import { test } from "node:test";
import assert from "node:assert/strict";
import type { CardPrinting } from "../../shared/market-value.ts";
import type { FlipMarket } from "../../shared/calculators/market.ts";
import { flipWatchEnabled } from "../../server/flips/enabled.ts";
import type { FlipItem } from "../../server/flips/match.ts";
import { EbayError } from "../../server/ebay/api.ts";
import { findFlips } from "../../server/flips/run.ts";
import { guideCeiling } from "../../server/flips/ceiling.ts";
import { flipParameters, newestParameters, numberGroups, type FlipCandidate } from "../../server/flips/search.ts";
import { checkNewListings, newFlips, startFlipWatch, WATCH_DAILY_CALLS, type WatchDependencies, type WatchState } from "../../server/flips/watch.ts";

// Every listing here is made up.
const NOW = new Date("2026-12-22T18:00:00.000Z");
const candidate = (cardId: number, number = `${cardId}/200`): FlipCandidate => ({ cardId, printings: [{ guide: { NM: 100 }, printing: { catalogId: `pkmnprices-${cardId}`, cardId, name: "Pikachu", number, set: "Test Set", finish: "holo", edition: null, variant: "Holofoil", image: null } as CardPrinting }] });
const listing = (id: number, number: string, price: number): FlipItem => ({ itemId: `v1|${300000000000 + id}|0`, title: `Pikachu ${number} Test Set NM`, price: { value: String(price), currency: "USD" }, buyingOptions: ["FIXED_PRICE"], itemCreationDate: "2026-12-22T17:40:00.000Z" });

function watch(overrides: Partial<WatchDependencies> = {}, listings: FlipItem[] = [listing(1, "2/200", 45), listing(2, "3/200", 98)]) {
    let state: WatchState = { version: 1, checkedAt: null, cards: 0, finds: [], handled: [], failed: [], calls: { resetsAt: 0, used: 0 } };
    const searched: number[][] = [], browsed: URLSearchParams[] = [];
    const dependencies: Partial<WatchDependencies> = {
        store: { load: async () => state, save: async next => { state = next; } }, now: () => NOW,
        ebay: async () => ({ limit: 5000, remaining: 4000 }), credits: async () => 15_000, candidates: async () => ({ cards: [1, 2, 3].map(id => candidate(id)), missed: 0 }),
        browse: async parameters => { browsed.push(parameters); return { itemSummaries: listings }; }, quoteShipping: () => 0, used: async () => 4, seller: async () => "NM",
        find: async (_query, _id, _signal, deps): Promise<FlipMarket> => {
            const { cards } = await deps!.catalog!("");
            searched.push(cards.map(card => card.cardId));
            for (const card of cards) await deps!.browse!(flipParameters(card, { kind: "raw" }));
            return { label: "New listings", cards: cards.flatMap(({ cardId }) => listings.filter(item => item.title!.includes(` ${cardId}/`)).map(item => ({ id: `pkmnprices-${cardId}-holo-NM`, name: "Pikachu", set: "Test Set", number: `${cardId}/200`, imageUrl: null,
                condition: { kind: "raw" as const, label: "Near Mint" }, resale: { cents: 10_000, source: "pokescout" as const, sales: 40, windowDays: 30 }, listings: [{ itemId: item.itemId, url: "https://www.ebay.com/itm/1", itemCents: Number(item.price!.value) * 100, shippingCents: 0, acceptsOffers: false }] }))) };
        }, ...overrides,
    };
    return { dependencies, searched, browsed, listings, state: () => state, set: (next: Partial<WatchState>) => { state = { ...state, ...next }; } };
}

test("cards share searches by number, newest listings first", () => {
    const groups = numberGroups([...Array.from({ length: 30 }, (_, index) => candidate(index + 1, `${index + 101}/198`)), candidate(40, "131"), candidate(41, "56/094")]);
    assert.ok(groups.every(({ query }) => query.length <= 100));
    assert.equal(groups.reduce((sum, { cards }) => sum + cards.length, 0), 31);
    assert.ok(groups.length <= 4);
    assert.match(groups.at(-1)!.query, /56\/094,056\/094/);
    const parameters = newestParameters(groups[0]!);
    assert.equal(parameters.get("sort"), "newlyListed");
    assert.match(parameters.get("filter")!, /price:\[40\.\.100\]/);
});

test("only a card with a new cheap copy gets the full search, once, and a sold find leaves the page", async () => {
    const run = watch();
    assert.equal(await checkNewListings(undefined, run.dependencies), "checked");
    assert.deepEqual([run.browsed.length, run.searched], [2, [[2]]]);
    assert.deepEqual([run.state().finds.map(find => find.cardId), run.state().cards, run.state().calls.used], [[2], 3, 8]);
    const page = await newFlips(run.dependencies.store, true, NOW.getTime());
    assert.deepEqual([page.cards.length, page.watch], [1, { checkedAt: NOW.toISOString(), cards: 3 }]);
    assert.deepEqual(await newFlips(run.dependencies.store, true, NOW.getTime() + 7 * 3600_000), { label: "new listings", cards: [] });
    assert.deepEqual(await newFlips(run.dependencies.store, false, NOW.getTime()), { label: "new listings", cards: [] });
    // It sold: the find is searched again and goes, and then nothing is left to look into.
    run.listings.shift();
    await checkNewListings(undefined, run.dependencies);
    await checkNewListings(undefined, run.dependencies);
    assert.deepEqual([run.searched, run.state().finds], [[[2], [2]], []]);
});

test("a copy that failed its checks isn't looked into again until its price changes", async () => {
    let searches = 0;
    const run = watch({ find: async () => { searches++; return { label: "New listings", cards: [] }; } });
    await checkNewListings(undefined, run.dependencies);
    await checkNewListings(undefined, run.dependencies);
    assert.equal(searches, 1);
    run.listings[0] = listing(1, "2/200", 42);
    await checkNewListings(undefined, run.dependencies);
    assert.equal(searches, 2);
});

test("a copy its photos ruled out is left out of later searches of the same card", async () => {
    const offered: number[] = [];
    const run = watch({ photos: async () => null, find: async (_query, _id, signal, deps) => {
        const { cards } = await deps!.catalog!(""), { itemSummaries = [] } = await deps!.browse!(new URLSearchParams(), signal);
        offered.push(itemSummaries.length);
        for (const item of itemSummaries) if (item.title!.includes(" 2/")) await deps!.photos!(cards[0]!.printings[0]!.printing, { kind: "raw" }, item.itemId, "x");
        return { label: "New listings", cards: [] };
    } });
    await checkNewListings(undefined, run.dependencies);
    run.listings.push(listing(3, "2/200", 44));
    await checkNewListings(undefined, run.dependencies);
    assert.deepEqual([offered, run.state().failed.length], [[2, 2], 2]);
});

test("a title with no condition is settled by the seller's listing before any price is paid for", async () => {
    const silent = (id: number, number: string, price: number) => ({ ...listing(id, number, price), title: `Pikachu ${number} Test Set` });
    const asked: string[] = [], said: Record<string, "NM" | "HP" | null> = { "v1|300000000001|0": "HP", "v1|300000000002|0": null, "v1|300000000003|0": "NM" };
    const run = watch({ seller: async id => { asked.push(id); if (id.endsWith("4|0")) throw new EbayError("ended", 404); return said[id]!; }, find: async (_query, _id, _signal, deps) => { run.searched.push((await deps!.catalog!("")).cards.map(card => card.cardId)); return { label: "New listings", cards: [] }; } },
        [silent(1, "1/200", 45), silent(2, "2/200", 45), silent(3, "3/200", 45), silent(4, "1/200", 46)]);
    await checkNewListings(undefined, run.dependencies);
    assert.deepEqual([asked.length, run.searched], [4, [[3]]]);
    // Nothing is asked or searched twice.
    await checkNewListings(undefined, run.dependencies);
    assert.deepEqual([asked.length, run.searched.length], [4, 1]);
});

/** The watch with the real flip search behind it. Each full search reads only its own card's page. */
function realWatch(listings: FlipItem[], overrides: Partial<WatchDependencies> = {}) {
    const checks = { photos: 0 }, prices = async () => ({ prices: { NM: { cents: 12_000, source: "pokescout", sales: 40, windowDays: 30 } }, image: null });
    const run = watch({ photos: async () => { checks.photos++; return { condition: "NM", itemCents: 4500, shippingCents: 0 }; },
        browse: async parameters => { const own = /^pikachu \((\d+)\//.exec(parameters.get("q")!)?.[1]; return { itemSummaries: listings.filter(({ title }) => !own || title!.includes(` ${own}/`)) }; },
        find: (query, id, signal, deps) => findFlips(query, id, signal, { prices, quoteShipping: () => 0, now: () => NOW, ...deps }), ...overrides }, listings);
    const check = async (at = NOW) => { await checkNewListings(undefined, { ...run.dependencies, now: () => at }); return run.state().finds.map(find => find.cardId); };
    return { ...run, checks, check };
}
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

test("a copy whose check fails for a passing reason is checked again, up to a limit", async () => {
    let asked = 0;
    const blip = realWatch([{ ...listing(1, "2/200", 45), title: "Pikachu 2/200 Test Set" }], { seller: async () => { if (++asked === 1) throw new Error("timeout"); return "NM"; } });
    assert.deepEqual([await blip.check(), blip.state().failed, await blip.check()], [[], [], [2]]);
    let tries = 0;
    const photo = realWatch([listing(1, "2/200", 45)], { photos: async () => { if (++tries === 1) throw new Error("timeout"); return { condition: "NM", itemCents: 4500, shippingCents: 0 }; } });
    assert.deepEqual([await photo.check(), await photo.check(), photo.state().tries], [[], [2], {}]);
    let broken = 0;
    const never = realWatch([listing(1, "2/200", 45)], { photos: async () => { broken++; throw new Error("timeout"); } });
    for (let check = 0; check < 10; check++) await never.check();
    assert.equal(broken, 6);
    // A spent budget isn't the copy's fault, so it doesn't count.
    let refused = 0;
    const spent = realWatch([listing(1, "2/200", 45)], { photos: async () => { refused++; throw new EbayError("limit", 429); } });
    for (let check = 0; check < 8; check++) await spent.check();
    assert.equal(refused, 8);
});

test("a flip already found stays while its recheck can't tell, for six hours at most, and goes once it's sold", async () => {
    const listings = [listing(1, "2/200", 45), listing(2, "3/200", 45)];
    let failing = "";
    const pages = realWatch(listings);
    const browse = pages.dependencies.browse!;
    pages.dependencies.browse = async (parameters, signal) => { if (failing && parameters.get("q")!.startsWith(failing)) throw new Error("bad gateway"); return browse(parameters, signal); };
    assert.deepEqual(await pages.check(), [2, 3]);
    failing = "pikachu (2/";
    assert.deepEqual((await pages.check(later(30))).sort(), [2, 3]);
    // Its own time is the last check that confirmed it, so the page drops it before the rest.
    assert.equal((await newFlips(pages.dependencies.store, true, later(370).getTime())).cards.length, 1);
    assert.deepEqual(await pages.check(later(370)), [3]);
    failing = "";
    listings.splice(1, 1);
    assert.deepEqual(await pages.check(later(400)), [2], "one sold, and the other's page can be read again");

    let down = false;
    const photo = realWatch([listing(1, "2/200", 45)], { photos: async () => { if (down) throw new Error("timeout"); return { condition: "NM", itemCents: 4500, shippingCents: 0 }; } });
    await photo.check();
    down = true;
    assert.deepEqual(await photo.check(later(30)), [2]);
    photo.listings[0] = listing(1, "2/200", 47);
    assert.deepEqual(await photo.check(later(60)), [], "its price changed");
    down = false;
    assert.deepEqual(await photo.check(later(90)), [2]);
    // Its card couldn't be looked up this time.
    photo.dependencies.candidates = async () => ({ cards: [candidate(1)], missed: 1 });
    assert.deepEqual(await photo.check(later(120)), [2]);
});

test("credits that turn out low once the cards are read stop the check before the full search", async () => {
    let asked = 0;
    const run = watch({ credits: async () => ++asked === 1 ? null : 9_000 });
    assert.equal(await checkNewListings(undefined, run.dependencies), "waiting");
    assert.deepEqual([run.searched, run.state().calls.used, run.state().checkedAt], [[], 8, null]);
});

test("the watch leaves calls and credits for searches, and counts what a failed check spent", async () => {
    for (const low of [{ ebay: async () => ({ limit: 5000, remaining: 2400 }) }, { ebay: async () => null }, { credits: async () => 9_000 }]) {
        const run = watch(low);
        assert.equal(await checkNewListings(undefined, run.dependencies), "waiting");
        assert.equal(run.browsed.length, 0);
    }
    const spent = watch();
    spent.set({ calls: { resetsAt: NOW.getTime() + 1000, used: WATCH_DAILY_CALLS - 10 } });
    assert.equal(await checkNewListings(undefined, spent.dependencies), "waiting");
    // A new eBay day starts the count again.
    spent.set({ calls: { resetsAt: NOW.getTime() - 1000, used: WATCH_DAILY_CALLS } });
    assert.equal(await checkNewListings(undefined, spent.dependencies), "checked");
    const failed = watch({ find: async () => { throw new Error("offline"); } });
    await assert.rejects(checkNewListings(undefined, failed.dependencies), /offline/);
    assert.deepEqual([failed.state().checkedAt, failed.state().handled, failed.state().calls.used], [null, [], 8]);
});

test("the watch needs both settings, keeps going after a failure and stops at shutdown", async () => {
    assert.deepEqual([{ FLIPS_ENABLED: "true" }, { FLIP_WATCH_ENABLED: "true" }, { FLIPS_ENABLED: "true", FLIP_WATCH_ENABLED: "true" }].map(env => flipWatchEnabled(env)), [false, false, true]);
    const stop = new AbortController();
    let checks = 0;
    await new Promise<void>(resolve => {
        const keepAlive = setTimeout(() => {}, 5000);
        startFlipWatch(stop.signal, { enabled: true, firstMs: 1, everyMs: 1, log: { warn() {} }, check: async () => { if (++checks === 2) { stop.abort(); clearTimeout(keepAlive); resolve(); } throw new Error("offline"); } });
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(checks, 2);
});

test("a copy that takes offers can ask for more and still get the full search", async () => {
    const limit = (guideCeiling(100, { kind: "raw" }).breakEvenCents ?? 0) / 100, offers = (id: number, number: string, price: number): FlipItem => ({ ...listing(id, number, price), buyingOptions: ["FIXED_PRICE", "BEST_OFFER"] });
    const run = watch({}, [listing(1, "1/200", Math.floor(limit * 1.15)), offers(2, "2/200", Math.floor(limit * 1.15)), offers(3, "3/200", Math.ceil(limit * 1.25))]);
    await checkNewListings(undefined, run.dependencies);
    assert.deepEqual(run.searched, [[2]]);
});
