import { test } from "node:test";
import assert from "node:assert/strict";
import { reduceAuctionEvent, type AuctionRunState } from "../../client/src/components/auctions/useAuctionRun.ts";
import { endingSoon, timeLeft } from "../../client/src/components/auctions/format.ts";
import type { AuctionCard } from "../../shared/auctions/types.ts";

const start: AuctionRunState = { status: "finding", request: null, total: 0, checked: 0, market: undefined, auctions: [], nextEndTime: null, stopped: null, error: null };
const card = (id: string, endTime: string) => ({ id, endTime }) as AuctionCard;

test("auctions are kept soonest first and a repeat replaces the earlier copy", () => {
    let state = reduceAuctionEvent(start, { type: "started", searchId: "s", found: 3 });
    assert.equal(state.status, "checking");
    state = reduceAuctionEvent(state, { type: "auction", auction: card("b", "2026-12-21T05:00:00Z") });
    state = reduceAuctionEvent(state, { type: "auction", auction: card("a", "2026-12-21T02:00:00Z") });
    state = reduceAuctionEvent(state, { type: "auction", auction: card("b", "2026-12-21T05:00:00Z") });
    assert.deepEqual(state.auctions.map(row => row.id), ["a", "b"]);
    state = reduceAuctionEvent(state, { type: "done", shown: 2, checked: 3, nextEndTime: null, stopped: "ebay-limit" });
    assert.deepEqual([state.status, state.checked, state.stopped], ["done", 3, "ebay-limit"]);
});

test("no auctions found keeps the page in its finding state until done", () => {
    assert.equal(reduceAuctionEvent(start, { type: "started", searchId: "s", found: 0 }).status, "finding");
});

test("time left reads plainly and flags the final three hours", () => {
    const now = Date.parse("2026-12-21T00:00:00Z");
    assert.equal(timeLeft("2026-12-21T00:00:30Z", now), "Ending now");
    assert.equal(timeLeft("2026-12-21T00:41:00Z", now), "41m left");
    assert.equal(timeLeft("2026-12-21T02:23:00Z", now), "2h 23m left");
    assert.equal(timeLeft("2026-12-21T23:59:00Z", now), "23h 59m left");
    assert.equal(timeLeft("2026-12-23T04:10:00Z", now), "2d 4h left");
    assert.equal(endingSoon("2026-12-21T02:59:00Z", now), true);
    assert.equal(endingSoon("2026-12-21T03:01:00Z", now), false);
});
