import { test } from "node:test";
import assert from "node:assert/strict";
import { checkingMore, reduceAuctionEvent, type AuctionRunState } from "../../client/src/components/auctions/useAuctionRun.ts";
import { endingSoon, timeLeft } from "../../client/src/components/auctions/format.ts";
import type { AuctionCard } from "../../shared/auctions/types.ts";

const start: AuctionRunState = { status: "finding", request: null, total: 0, checked: 0, market: undefined, auctions: [], nextEndTime: null, stopped: null, error: null };
const card = (id: string, endTime: string) => ({ id, endTime }) as AuctionCard;

test("auctions are kept soonest first and a repeat replaces the earlier copy", () => {
    let state = reduceAuctionEvent(start, { type: "started", searchId: "s", found: 3, at: "2026-12-21T00:00:00Z" });
    assert.equal(state.status, "checking");
    state = reduceAuctionEvent(state, { type: "auction", auction: card("b", "2026-12-21T05:00:00Z") });
    state = reduceAuctionEvent(state, { type: "auction", auction: card("a", "2026-12-21T02:00:00Z") });
    state = reduceAuctionEvent(state, { type: "auction", auction: card("b", "2026-12-21T05:00:00Z") });
    assert.deepEqual(state.auctions.map(row => row.id), ["a", "b"]);
    state = reduceAuctionEvent(state, { type: "done", shown: 2, checked: 3, nextEndTime: null, stopped: "ebay-limit" });
    assert.deepEqual([state.status, state.checked, state.stopped], ["done", 3, "ebay-limit"]);
});

test("no auctions found keeps the page in its finding state until done", () => {
    assert.equal(reduceAuctionEvent(start, { type: "started", searchId: "s", found: 0, at: "2026-12-21T00:00:00Z" }).status, "finding");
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

test("checking more keeps what is on the page and adds the new counts", () => {
    const play = (state: AuctionRunState, events: Parameters<typeof reduceAuctionEvent>[1][]) => events.reduce((before, event) => reduceAuctionEvent(before, event), state);
    const market = { label: "Near Mint", price: 300, salesUsed: 9, windowDays: 90, others: [] };
    const first = play(start, [{ type: "started", searchId: "s", found: 16, at: "2026-12-21T00:00:00Z" }, { type: "market", market }, { type: "auction", auction: card("a", "2026-12-21T02:00:00Z") },
        { type: "coverage", checked: ["a", "x"], left: 24 }, { type: "done", shown: 1, checked: 15, nextEndTime: null, stopped: null }]);
    assert.deepEqual([first.left, first.seen], [24, ["a", "x"]]);
    const more = checkingMore(first);
    assert.deepEqual([more.status, more.auctions.length, more.left], ["finding", 1, 24]);
    const second = play(more, [{ type: "started", searchId: "t", found: 16, at: "2026-12-21T00:00:00Z" }, { type: "market", market: null }, { type: "auction", auction: card("b", "2026-12-21T01:00:00Z") },
        { type: "coverage", checked: ["b"], left: 8 }, { type: "done", shown: 1, checked: 14, nextEndTime: null, stopped: null }]);
    assert.deepEqual([second.found, second.checked, second.left, second.seen], [32, 29, 8, ["a", "x", "b"]]);
    assert.deepEqual(second.auctions.map(row => row.id), ["b", "a"]);
    assert.equal(second.market, market, "a failed price lookup doesn't erase the reference already shown");
    const failed = play(checkingMore(second), [{ type: "error", message: "No" }]);
    assert.deepEqual([failed.status, failed.auctions.length, failed.left], ["error", 2, 8]);
});

test("a newer bid replaces the one on the page, an older one doesn't", () => {
    const evidence = { quoteAt: "2026-12-21T00:00:00Z", bidCountKnown: true, hasCurrentBid: true, nextSource: "listing", forecast: "supported" };
    const shown = { ...card("a", "2026-12-21T02:00:00Z"), currentBid: 50, bids: 3, nextBid: 51, predicted: 100, aboveUsual: false, evidence } as AuctionCard;
    const bid = { id: "a", endTime: shown.endTime, currentBid: 110, bids: 9, nextBid: 112.5, quoteAt: "2026-12-21T00:20:00Z", bidCountKnown: true, hasCurrentBid: true, nextSource: "listing" } as const;
    const after = reduceAuctionEvent({ ...start, auctions: [shown] }, { type: "bids", bids: [bid, { ...bid, id: "not-shown" }] });
    assert.deepEqual(after.auctions, [{ ...shown, currentBid: 110, bids: 9, nextBid: 112.5, aboveUsual: true, evidence: { ...evidence, quoteAt: bid.quoteAt } }]);
    assert.equal(reduceAuctionEvent(after, { type: "bids", bids: [{ ...bid, currentBid: 90, quoteAt: "2026-12-21T00:10:00Z" }] }).auctions[0]!.currentBid, 110);
});

test("the page learns how far this device's clock is from the server's", () => {
    const started = { type: "started", searchId: "s", found: 1, at: "2026-12-21T00:00:00Z" } as const;
    assert.equal(reduceAuctionEvent(start, started, Date.parse("2026-12-21T03:00:00Z")).clockOffset, -3 * 3_600_000);
    assert.equal(reduceAuctionEvent(start, { ...started, at: undefined as never }, 5).clockOffset, 0, "a server from before this change");
});
