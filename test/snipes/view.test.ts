import assert from "node:assert/strict";
import test from "node:test";
import type { SniperJob, SniperStatus } from "../../shared/sniper.ts";
import { groupProgress, snipeChip, sortSnipes, timeLeft } from "../../shared/snipes/view.ts";

const now = Date.parse("2026-12-20T20:00:00Z");
function job(id: string, status: SniperStatus, endOffset: number, message = ""): SniperJob {
    return { id, status, message, updatedAt: "", mode: "sandbox", maxBid: 10, leadSeconds: 6,
        quote: { itemId: `v1|${id}|0`, url: "", title: id, endTime: new Date(now + endOffset).toISOString(), checkedAt: "", currentBid: 1, minimumBid: 2, shipping: 0 } };
}

test("one chip per snipe, results win over scheduler state", () => {
    assert.deepEqual(snipeChip(job("a", "SUBMITTED", -1), "WON", now), { tone: "won", label: "Won" });
    assert.equal(snipeChip(job("a", "SUBMITTED", -1), "OUTBID", now).label, "Outbid");
    assert.equal(snipeChip(job("a", "SKIPPED", -1, "The bid needed exceeds your maximum."), "BID_TOO_LOW", now).label, "Bid too low");
    assert.equal(snipeChip(job("a", "ARMED", 60_000), undefined, now).tone, "scheduled");
    assert.equal(snipeChip(job("a", "SUBMITTED", 2_000), undefined, now).label, "Bid placed");
    assert.equal(snipeChip(job("a", "SUBMITTED", -2_000), undefined, now).label, "Checking result");
    assert.equal(snipeChip(job("a", "SUBMITTED", -1), "ENDED", now).label, "Check eBay", "result checking gave up");
    assert.equal(snipeChip(job("a", "SKIPPED", -1, "The auction quote is stale."), "ENDED", now).detail, "The auction quote is stale.");
    assert.equal(snipeChip(job("a", "CANCELLED", 1), undefined, now, true).label, "Group done");
    assert.equal(snipeChip(job("a", "REMINDER", 30_000), undefined, now).label, "Bid now");
});

test("live snipes sort first by soonest end, then finished by most recent", () => {
    const order = sortSnipes([job("old", "SUBMITTED", -90_000), job("later", "ARMED", 600_000), job("recent", "SKIPPED", -10_000), job("soon", "ARMED", 60_000)], now);
    assert.deepEqual(order.map(entry => entry.id), ["soon", "later", "recent", "old"]);
});

test("group progress and time left", () => {
    const jobs = [job("a", "SUBMITTED", -1), job("b", "ARMED", 1), job("c", "CANCELLED", 1)];
    assert.deepEqual(groupProgress({ id: "g", name: "g", winLimit: 1, jobIds: ["a", "b", "c"] }, jobs, new Map([["a", "WON"]])), { won: 1, waiting: 1, total: 3, done: true });
    assert.equal(timeLeft(new Date(now + 7_509_000).toISOString(), now), "2h 05m");
    assert.equal(timeLeft(new Date(now + 249_000).toISOString(), now), "4m 09s");
    assert.equal(timeLeft(new Date(now + 12_000).toISOString(), now), "12s");
    assert.equal(timeLeft(new Date(now + 3 * 86_400_000).toISOString(), now), "3d 0h");
    assert.equal(timeLeft(new Date(now - 1).toISOString(), now), "Ended");
});
