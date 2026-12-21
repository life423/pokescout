import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { SniperJob, SniperStatus } from "../../shared/sniper.ts";
import { createSnipeOutcomes, decideOutcome, GIVE_UP_MS, type BiddingResult } from "../../server/snipes/outcomes.ts";

const end = Date.parse("2026-12-20T20:00:00Z");
function job(id: string, status: SniperStatus, message = "", mode: SniperJob["mode"] = "sandbox"): SniperJob {
    return {
        id, status, message, updatedAt: "", mode, maxBid: 100, leadSeconds: 6,
        quote: { itemId: `v1|${id}|0`, url: "", title: id, endTime: new Date(end).toISOString(), checkedAt: "", currentBid: 10, minimumBid: 11, shipping: 5 },
    };
}
const ended = (highBidder: boolean | null): BiddingResult => ({ auctionStatus: "ENDED", highBidder, currentPrice: 88 });

test("outcome rules", () => {
    assert.equal(decideOutcome(job("a", "SUBMITTED"), ended(true)), "WON");
    assert.equal(decideOutcome(job("a", "SUBMITTED"), ended(false)), "OUTBID");
    assert.equal(decideOutcome(job("a", "SUBMITTED"), { auctionStatus: "ACTIVE", highBidder: true, currentPrice: 1 }), null);
    assert.equal(decideOutcome(job("a", "SUBMITTED"), null), null);
    assert.equal(decideOutcome(job("a", "SKIPPED", "The bid needed exceeds your maximum."), null), "BID_TOO_LOW");
    assert.equal(decideOutcome(job("a", "SKIPPED", "The auction quote is stale."), null), "ENDED");
    assert.equal(decideOutcome(job("a", "REMINDER", "", "reminder"), null), "ENDED");
});

test("the watcher saves each result once, waits for eBay to settle, and gives up honestly", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "snipe-outcomes-"));
    let clock = end - 60_000;
    let bidding: BiddingResult = { auctionStatus: "ACTIVE", highBidder: true, currentPrice: 50 };
    const jobs = [job("won", "SUBMITTED"), job("low", "SKIPPED", "The bid needed exceeds your maximum."), job("gone", "CANCELLED"), job("slow", "SUBMITTED")];
    const told: string[] = [];
    const outcomes = createSnipeOutcomes({
        file: path.join(dir, "o.json"), now: () => clock, jobs: async () => jobs,
        readBidding: async item => item.id === "slow" ? Promise.reject(new Error("eBay down")) : bidding,
        onOutcome: record => { told.push(`${record.jobId}:${record.outcome}`); },
    });
    try {
        assert.equal(await outcomes.check(), end + 5_000, "nothing is read before the auction settles");
        clock = end + 6_000;
        await outcomes.check();
        assert.deepEqual(told, ["low:BID_TOO_LOW"], "an unsettled auction waits");
        bidding = ended(true);
        clock += 30_000;
        await outcomes.check();
        await outcomes.check();
        assert.deepEqual(told, ["low:BID_TOO_LOW", "won:WON"]);
        clock = end + GIVE_UP_MS + 1;
        assert.equal(await outcomes.check(), null);
        assert.deepEqual(told.at(-1), "slow:ENDED");
        assert.equal((await outcomes.list()).find(entry => entry.jobId === "won")?.finalPrice, 88);
    } finally { await rm(dir, { recursive: true, force: true }); }
});
