import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { lowestCheckedPick, salesCaution } from "../../client/src/components/find/price-context.ts";
import { arrivalText, copyTerms, pinnedCopies, salesScale } from "../../client/src/components/find/leader-facts.ts";
import type { Copy } from "../../client/src/components/find/cards-to-beat.ts";
import { recentSales } from "../../server/search/recent-sales.ts";
import { recordFindPrices } from "../../server/search/final-prices.ts";
import { deliveryTerms } from "../../server/ebay/listings.ts";
import type { ListingReview } from "../../shared/listing-review.ts";

const copy = (id: string, price: number): Copy => ({ id, price, image: "", delivered: true, spot: 0 });

test("the leader is always marked, and copies too close to it are left off", () => {
    const sales = { usual: 465, prices: [431, 520] }, copies = [copy("a", 407), copy("b", 410), copy("c", 500), copy("d", 505)];
    assert.deepEqual(pinnedCopies(copies, salesScale(sales, copies)).map(pin => pin.id), ["a", "c"]);
    const scale = salesScale(sales, copies);
    for (const price of [407, 465, 520]) assert.ok(scale(price) >= 7 && scale(price) <= 93);
    assert.equal(salesScale({ usual: 5, prices: [5] }, [copy("a", 5)])(5), 50);
});

test("only checked matching slab offers count, with shipping included once", () => {
    const slabLabel = { grader: "PSA", grade: "8", edition: "unlimited", finish: "holo" };
    const quote = (id: string, total: number, label = slabLabel, availability = "ACTIVE", shipping: number | null = 6.13) =>
        ({ offerChecked: true, result: { sourceFingerprint: id, slabLabel: label, refreshedTerms: { total, availability, shipping } } });
    const picks = [126.13, 95, 80, 65, 50, 33].map((total, i) => ({ listing: { id: String(i), total, sourceFingerprint: String(i) } }));
    const reviews = { 0: quote("0", 126.13), 1: quote("1", 95, { ...slabLabel, grade: "7" }),
        2: quote("2", 80, { ...slabLabel, edition: "first-edition" }), 3: quote("3", 65, slabLabel, "UNKNOWN"),
        4: quote("4", 50, slabLabel, "ACTIVE", null), 5: { ...quote("5", 33), offerChecked: false } };
    assert.equal(lowestCheckedPick(picks as never, reviews as never), 126.13);
    reviews[0].offerChecked = false;
    assert.equal(lowestCheckedPick(picks as never, reviews as never), null);
});

test("thin and stale sales are flagged without adjusting the price", () => {
    assert.equal(salesCaution(7, 180, 9), "Limited sales");
    assert.equal(salesCaution(15, 90, 31), "Last sale 31 days ago");
    assert.equal(salesCaution(10, 90, 1), null);
});

test("delivery dates read as days, whatever the time zone, and past ones are dropped", () => {
    const now = new Date("2026-12-24T12:00:00Z");
    assert.equal(arrivalText({ from: "2026-12-29", to: "2027-01-02" }, now), "Dec 29 to Jan 2");
    assert.equal(arrivalText({ from: null, to: "2026-12-24" }, now), "By Dec 24");
    assert.equal(arrivalText({ from: null, to: "2026-12-23" }, now), null);
    assert.equal(arrivalText(undefined, now), null);
});

test("only a plain eBay listing address becomes a link", () => {
    const listing = { url: "https://www.ebay.com/itm/120000000001", shipping: 5, seller: null } as Parameters<typeof copyTerms>[0];
    assert.deepEqual(copyTerms(listing), { url: listing.url, shipping: 5, feedback: null, feedbackScore: null, arrives: undefined, returnDays: undefined });
    const few = copyTerms({ ...listing, seller: { username: "new", feedbackPercentage: 100, feedbackScore: 1 } } as typeof listing);
    assert.deepEqual([few?.feedback, few?.feedbackScore], [100, 1], "a perfect score comes with how few sales are behind it");
    assert.equal(copyTerms({ ...listing, url: "javascript:alert(1)" }), undefined);
    assert.equal(copyTerms({ ...listing, url: "https://www.ebay.com.example.com/itm/1" }), undefined);
});

test("delivery dates come from the option that sets the price, and returns only when eBay states them", () => {
    const option = { shippingCostType: "FIXED", shippingCost: { value: "5", currency: "USD" }, minEstimatedDeliveryDate: "2026-12-29T08:00:00.000Z", maxEstimatedDeliveryDate: "2027-01-02T08:00:00.000Z" };
    const returns = (value: number) => ({ returnsAccepted: true, returnPeriod: { value, unit: "CALENDAR_DAY" } });
    assert.deepEqual(deliveryTerms({ shippingOptions: [{ ...option, shippingCost: { value: "5", currency: "CAD" }, maxEstimatedDeliveryDate: "2026-12-26" }, option], returnTerms: returns(30) }, "10001"),
        { arrives: { from: "2026-12-29", to: "2027-01-02" }, returnDays: 30 });
    assert.deepEqual(deliveryTerms({ shippingOptions: [{ ...option, minEstimatedDeliveryDate: undefined }], returnTerms: { returnsAccepted: false } }, "10001"), { arrives: { from: null, to: "2027-01-02" }, returnDays: 0 });
    assert.deepEqual(deliveryTerms({ shippingOptions: [{ ...option, maxEstimatedDeliveryDate: "soon" }], returnTerms: { returnsAccepted: true } }, "10001"), {});
    assert.deepEqual(deliveryTerms({}, null), {});
});

const criteria = { name: "Growlithe", number: "28/102", set: "Base Set", condition: "any" as const, grader: "PSA" as const, grade: "9", finish: "non-holo" as const, edition: "unlimited" as const };
const review = { slabLabel: { grader: "PSA", grade: "9", edition: "unlimited", finish: "non-holo", photoIndex: 1 } } as ListingReview;
const card = { catalogId: "pkmnprices-7", name: "Growlithe", number: "28/102", set: "Base Set", year: 1999, finishes: ["non-holo"], sourceUrl: "", provider: "PKMNPrices" };
const sale = (price: number, day: number, type = "fixed_price", counted = true) => ({ price, soldOn: `2026-12-${String(day).padStart(2, "0")}`, saleType: type, counted });
function sources(sales: unknown[], price: number | null = 465) {
    const asked: unknown[] = [];
    return { asked, deps: { catalog: async () => ({ status: "matched", truncated: false, candidates: [card] }),
        value: async (request: unknown) => { asked.push(request); return { pokescout: price === null ? null : { price }, sales, checkedAt: "2026-12-10T18:00:00Z" }; } } as unknown as Parameters<typeof recentSales>[3] };
}

test("recent sales are the ones behind Check value's price for the same slab, newest first", async () => {
    const { asked, deps } = sources([sale(450, 2), sale(480, 9), sale(9, 5, "fixed_price", false), sale(465, 4), ...[1, 2, 3].map(day => sale(500, day))]);
    const found = await recentSales(criteria, review, new AbortController().signal, deps);
    assert.deepEqual({ ...found, prices: found?.prices.slice(0, 2) }, { label: "PSA 9", usual: 465, count: 6, days: 180, lastSaleDays: 1, prices: [480, 465] });
    // Once the Buy It Now sales are old, a slab's price rests on its auctions too, and so do these.
    const old = sources([...[1, 2, 3, 4, 5].map(day => ({ ...sale(2400, day), soldOn: `2026-09-0${day}` })), ...[7, 8].map(day => sale(1450, day, "auction"))]);
    assert.equal((await recentSales(criteria, review, new AbortController().signal, old.deps))?.count, 7);
    assert.deepEqual(asked, [{ catalogId: "pkmnprices-7", finish: "non-holo", firstEdition: false, target: { kind: "graded", grader: "PSA", grade: "9", qualifier: null } }]);
});

test("flow quotes use only an emitted slab price and the sales behind that preview", async () => {
    const history = [1, 2, 3, 4, 5].map(id => ({ ...sale(465, id), id, title: "private", itemId: "hidden" }));
    const { deps } = sources(history);
    const sales = await recentSales(criteria, review, new AbortController().signal, { ...deps!,
        value: async () => ({ printing: { ...card, finish: "non-holo", edition: "unlimited" }, sales: history,
            pokescout: { price: 465, basis: "buy-it-now" }, checkedAt: "2026-12-10T18:00:00Z" }) as never });
    const saved: any[] = [], data = { verified: [], candidates: [] } as never;
    const outcome = { criteria, reviews: {}, evaluation: null } as never;
    recordFindPrices(data, outcome, [{ type: "sales", sales }], project => saved.push(...project()));
    recordFindPrices(data, outcome, [], project => saved.push(...project()));
    await new Promise(setImmediate);
    assert.deepEqual(saved.map(({ data }) => [data.price, data.basis, data.target.grade]), [[465, "buy-it-now", "9"], [null, null, "9"]]);
    assert.deepEqual(saved[0].data.used.map((s: any) => s.id), [5, 4, 3, 2, 1]);
    assert.doesNotMatch(JSON.stringify(saved), /private|hidden|itemId|seller|url|photo/i);
});

test("too few sales, no price, or an ungraded search show nothing", async () => {
    const signal = new AbortController().signal;
    assert.equal(await recentSales(criteria, review, signal, sources([sale(450, 2), sale(480, 9)]).deps), null);
    assert.equal(await recentSales(criteria, review, signal, sources([1, 2, 3, 4].map(day => sale(450, day)), null).deps), null);
    const raw = sources([1, 2, 3, 4].map(day => sale(450, day)));
    assert.equal(await recentSales({ ...criteria, grader: "raw" }, review, signal, raw.deps), null);
    assert.deepEqual(raw.asked, []);
});
