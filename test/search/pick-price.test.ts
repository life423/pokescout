import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { pickedPrinting, salesLikePick } from "../../client/src/components/find/pick-price.ts";
import type { MarketComparison } from "../../shared/deals.ts";
import type { ListingReview } from "../../shared/listing-review.ts";

const fact = (field: string, value: string) => ({ field, value, source: "photo", photoIndices: [1], evidence: "", sellerCorrections: [] });
const raw = (condition: string, edition = "Unlimited") => ({ conditionAssessment: { condition }, resolvedIdentity: [fact("edition", edition), fact("finish", "Holo")] }) as unknown as ListingReview;
const comparison = (sales: [number, string | null][], extra = {}) => ({ grader: "raw", identity: { edition: "unlimited", finish: "holo" }, median: 1, sampleSize: sales.length,
    sales: sales.map(([price, condition], id) => ({ id, price, condition })), ...extra }) as unknown as MarketComparison;

test("a pick is priced as its own condition and printing", () => {
    assert.deepEqual(pickedPrinting(raw("mint")), { condition: "NM", edition: "unlimited", finish: "holo" });
    assert.deepEqual(pickedPrinting(raw("lightly-played", "1st Edition")), { condition: "LP", edition: "first-edition", finish: "holo" });
    assert.deepEqual(pickedPrinting({ slabLabel: { grader: "PSA", grade: "9", edition: "first-edition", finish: "non-holo" } } as ListingReview), { condition: null, edition: "first-edition", finish: "non-holo" });
    assert.deepEqual(pickedPrinting({} as ListingReview), { condition: null, edition: null, finish: null });
    assert.equal(pickedPrinting(undefined), null);
});

test("an ungraded pick's sales are only those in its condition, and too few show nothing", () => {
    const mixed = comparison([[200, "NM"], [50, "DMG"], [120, "LP"], [220, "NM"], [210, "NM"], [90, null]]);
    const [near] = salesLikePick([mixed], pickedPrinting(raw("near-mint")));
    assert.deepEqual([near!.median, near!.sampleSize, near!.sales.map(sale => sale.price)], [210, 3, [200, 220, 210]]);
    assert.deepEqual(salesLikePick([mixed], pickedPrinting(raw("lightly-played"))), []);
    assert.deepEqual(salesLikePick([mixed], pickedPrinting({} as ListingReview)), []);
});

test("another printing's sales never stand beside the pick, and a slab keeps its own grade's", () => {
    const first = comparison([[900, "NM"], [950, "NM"], [990, "NM"]], { identity: { edition: "first-edition", finish: "holo" } });
    assert.deepEqual(salesLikePick([first], pickedPrinting(raw("near-mint"))), []);
    const slab = comparison([[465, null]], { grader: "PSA", grade: "9" });
    assert.deepEqual(salesLikePick([slab], pickedPrinting({ slabLabel: { edition: "unlimited", finish: "holo" } } as ListingReview)), [slab]);
});

test("old Find comparisons cannot bring reprints back into the Aquapolis Lugia estimate", () => {
    const mixed = comparison([[115, "NM"], [120, "NM"], [125, "NM"]], {
        identity: { name: "Lugia", number: "149/147", set: "Aquapolis", edition: "unlimited", finish: "holo" }
    });
    const pick = pickedPrinting(raw("near-mint"));
    assert.deepEqual(salesLikePick([mixed], pick), []);
    assert.equal(salesLikePick([{ ...mixed, originalPhotosChecked: true }], pick).length, 1);
});

test("the estimate uses distinct matching sales and never combines competing printings", async () => {
    const { searchEstimate } = await import("../../client/src/components/find/search-estimate.ts");
    const pick = pickedPrinting(raw("near-mint"));
    const group = comparison([[80, "NM"], [84, "NM"], [90, "NM"], [5, "DMG"]]);
    group.checkedAt = "2026-12-27T10:00:00Z";
    for (const sale of group.sales) Object.assign(sale, { soldAt: group.checkedAt, saleType: "fixed_price", url: "https://www.ebay.com/itm/12345678900" + sale.id });
    assert.equal(searchEstimate([group], pick)?.price, 84);
    assert.equal(searchEstimate([group, group], pick), null);
    group.sales[1]!.url = group.sales[0]!.url;
    assert.equal(searchEstimate([group], pick), null);
});
