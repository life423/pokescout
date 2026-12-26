import { test } from "node:test";
import assert from "node:assert/strict";
import { auctionRoom, mostRoomFirst, pastWorth } from "../../shared/auctions/room.ts";
import { byTitleHint } from "../../server/auctions/search.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";

const now = Date.parse("2026-12-26T18:00:00Z");
const auction = (id: string, worth: number | null, nextBid: number, hours: number, shipping: number | null = 0) =>
    ({ id, worth, nextBid, shipping, predicted: worth && Math.round(worth * 0.91), endTime: new Date(now + hours * 3_600_000).toISOString() });

test("the most dollars of room comes first, then the soonest, and an unknown worth last", () => {
    const rows = [auction("dear", 120, 250, 0.4), auction("cheap", 440, 286, 6.4), auction("small", 80, 20, 0.5), auction("unpriced", null, 5, 0.2)];
    assert.deepEqual(mostRoomFirst(rows, now).map(row => row.id), ["cheap", "small", "dear", "unpriced"]);
    assert.deepEqual(mostRoomFirst([auction("late", 100, 95, 8), auction("soon", 100, 95, 4)], now).map(row => row.id), ["soon", "late"]);
});

test("a low bid long before the end says less than one close to it, and shipping counts", () => {
    assert.ok(auctionRoom(auction("a", 100, 10, 0.5), now)! > auctionRoom(auction("a", 100, 10, 9), now)!);
    assert.equal(auctionRoom(auction("a", 100, 95, 9, 6), now), -1);
    assert.equal(auctionRoom(auction("a", 100, 95, 9, null), now), 0, "shipping nobody stated counts as $5");
});

test("past its worth counts the next bid and stated shipping, and says nothing without a worth", () => {
    assert.deepEqual([auction("a", 100, 95, 9, 6), auction("a", 100, 95, 9, 5), auction("a", 100, 100, 9, null), auction("a", null, 500, 9)].map(pastWorth), [true, false, false, false]);
});

test("reprints and other releases of the card wait behind the original for a photo check", () => {
    const base = parseCardSearch({ name: "Charizard", number: "4/102", set: "Base Set", finish: "holo", edition: "unlimited" });
    const titles = (rows: string[], request = base) => byTitleHint(rows.map(title => ({ title })), request).map(row => row.title);
    const original = "Charizard 4/102 Base Set Holo 1999", bare = "Charizard Base Set Holo";
    for (const other of ["Charizard 4/102 Celebrations Classic Collection Holo", "Charizard 4/102 30th Anniversary", "Charizard 4/130 Base Set 2 Holo", "Charizard 4/102 Gold Metal"])
        assert.deepEqual(titles([other, original, bare]), [original, bare, other]);
    const reprint = "Charizard 4/102 Celebrations Classic Collection";
    assert.deepEqual(titles([reprint, original], { ...base, set: "Celebrations Classic Collection" }), [reprint, original], "unless the reprint is what was asked for");
});
