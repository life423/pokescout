import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { auctionParameters, auctionQuery, auctionsInWindow } from "../../server/auctions/search.ts";

const now = new Date("2026-12-21T00:00:00.000Z");
const raw = parseCardSearch({ name: "Dark Charizard", number: "4/82", set: "Team Rocket" });
const slab = parseCardSearch({ name: "Dark Charizard", number: "4/82", set: "Team Rocket", grader: "PSA", grade: "8" });

test("the query names the card and its number or set, plus the slab grade", () => {
    assert.equal(auctionQuery(raw), "Dark Charizard (4/82,Team Rocket)");
    assert.equal(auctionQuery(slab), "Dark Charizard (4/82,Team Rocket) PSA 8");
    assert.equal(auctionQuery(parseCardSearch({ name: "Pikachu" })), "Pikachu");
});

test("Browse asks only for auctions ending inside the window, soonest first", () => {
    const params = auctionParameters(raw, now, 10, 1);
    assert.equal(params.get("sort"), "endingSoonest");
    assert.equal(params.get("category_ids"), "183454");
    assert.equal(params.get("filter"), "buyingOptions:{AUCTION},deliveryCountry:US,conditionIds:{4000},itemEndDate:[..2026-12-21T10:00:00Z]");
    assert.equal(params.get("offset"), "200");
    assert.match(auctionParameters(slab, now, 12, 0).get("filter")!, /conditionIds:\{2750\},itemEndDate:\[\.\.2026-12-21T12:00:00Z\]$/);
});

test("only running auctions inside the window are kept, once each, soonest first", () => {
    const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();
    const item = (id: number, hours: number, extra = {}) => ({ itemId: `v1|1000000000${id}|0`, buyingOptions: ["AUCTION"], itemEndDate: at(hours), ...extra });
    const kept = auctionsInWindow([
        item(1, 9), item(2, 0.5), item(2, 0.5), item(3, 11), item(4, -0.1),
        item(5, 2, { buyingOptions: ["FIXED_PRICE"] }), item(6, 2, { itemGroupType: "SELLER_DEFINED_VARIATIONS" }),
        { itemId: "bad", buyingOptions: ["AUCTION"], itemEndDate: at(1) },
    ], now, 10);
    assert.deepEqual(kept.map(row => row.itemId), ["v1|10000000002|0", "v1|10000000001|0"]);
});
