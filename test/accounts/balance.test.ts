import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { centralDay, createBalanceStore, nextCentralMidnight, NoSearchesLeftError } from "../../server/accounts/balance.ts";
import { createSearchAccess } from "../../server/accounts/search-access.ts";
import { cardSearchRoutes } from "../../server/search/routes.ts";

const fresh = (clock: { now: number }) => createBalanceStore(path.join(isolatedDataDir, `balance-${Math.random()}.json`), () => clock.now);
const criteria = (name: string) => JSON.stringify({ name });

test("free searches reset at midnight Central, through daylight saving changes", () => {
    assert.equal(centralDay(Date.parse("2026-12-02T05:59:00Z")), "2026-12-01", "11:59 PM CST is still Dec 1");
    assert.equal(new Date(nextCentralMidnight(Date.parse("2026-12-02T05:59:00Z"))).toISOString(), "2026-12-02T06:00:00.000Z");
    assert.equal(new Date(nextCentralMidnight(Date.parse("2026-07-01T04:30:00Z"))).toISOString(), "2026-07-01T05:00:00.000Z", "CDT is UTC-5");
});

test("one free search a day; a repeat within 12 hours is free; a refund gives the search back", async () => {
    const clock = { now: Date.parse("2026-12-01T19:00:00Z") };
    const balance = fresh(clock);
    assert.equal((await balance.status("a")).freeToday, true);
    assert.equal(await balance.charge("a", "s1", criteria("Blastoise")), "free");
    assert.equal((await balance.status("a")).freeToday, false);
    await assert.rejects(balance.charge("a", "s2", criteria("Ampharos")), NoSearchesLeftError);
    assert.equal(await balance.charge("a", "s3", criteria("Blastoise")), "repeat", "the same search again within 12 hours");
    assert.equal(await balance.owner("s3"), "a");
    assert.equal(await balance.owner("s2"), null, "a refused search belongs to nobody");
    assert.equal(await balance.charge("b", "s4", criteria("Ampharos")), "free", "each account has its own free search");

    assert.equal(await balance.refund("s1"), true);
    assert.equal(await balance.refund("s1"), false, "refunds happen once");
    assert.equal((await balance.status("a")).freeToday, true);
    assert.equal(await balance.charge("a", "s5", criteria("Ampharos")), "free");

    clock.now = Date.parse("2026-12-02T06:00:00Z");
    assert.equal((await balance.status("a")).freeToday, true, "midnight Central brings a new free search");
    assert.equal(await balance.charge("a", "s6", criteria("Ampharos")), "repeat", "still within 12 hours of the last Ampharos search");
    assert.equal(await balance.charge("a", "s7", criteria("Magikarp")), "free");
    await assert.rejects(balance.charge("b", "s8", criteria("Lugia"), false), NoSearchesLeftError, "no free search while free searches are paused");
});

async function serve(t: test.TestContext, search: (body: any, signal?: AbortSignal, onBatch?: any, options?: { searchId?: string }) => Promise<any>, spentUsd = async () => 0) {
    const clock = { now: Date.parse("2026-12-01T18:00:00Z") };
    const balance = fresh(clock);
    const access = createSearchAccess({ required: () => true, balance, freeDailyUsd: () => 10, spentUsd });
    const seen: string[] = [];
    const app = express().use(express.json());
    app.use((req, res, next) => { res.locals.account = { id: req.get("x-account") ?? "a", status: "active" }; next(); });
    app.use("/api/card-search", cardSearchRoutes({ access, search: async (body, signal, onBatch, options) => { seen.push(options!.searchId!); return search(body, signal, onBatch, options); },
        review: async () => ({ reviewed: true }) as any, deals: async () => ({ status: "complete", recommendations: [] }) as any }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search`;
    const post = (route: string, body: unknown, account = "a") => fetch(base + route, { method: "POST", headers: { "Content-Type": "application/json", "x-account": account }, body: JSON.stringify(body) });
    return { post, seen, balance };
}
const card = (name: string) => ({ name, number: "2/102", set: "Base Set", grader: "raw" });
const found = { candidates: [{ id: "v1|123456789|0" }] };

test("the search route charges once, refuses the second free search, and checks ownership of follow-up work", async t => {
    const { post, seen } = await serve(t, async () => found);
    assert.equal((await post("", card("Blastoise"))).status, 200);
    const refused = await post("", card("Ampharos"));
    assert.equal(refused.status, 402);
    const body = await refused.json();
    assert.equal(body.code, "NO_SEARCHES_LEFT");
    assert.match(body.nextFreeAt, /^2026-12-02T06:00:00/);
    assert.equal(seen.length, 1, "a refused search never runs");
    assert.equal((await post("/review", { searchId: seen[0] })).status, 200, "the owner can continue their search");
    assert.equal((await post("/review", { searchId: seen[0] }, "someone-else")).status, 404, "nobody else can use it");
    assert.equal((await post("/review", { searchId: "made-up" })).status, 404);
});

test("searches that find nothing, fail, or end with no recommendation are given back", async t => {
    let mode: "empty" | "fail" | "found" = "empty";
    const { post, seen } = await serve(t, async () => { if (mode === "fail") throw new Error("eBay down"); return mode === "empty" ? { candidates: [] } : found; });
    assert.equal((await post("", card("Blastoise"))).status, 200);
    mode = "fail";
    assert.equal((await post("", card("Ampharos"))).status, 503);
    mode = "found";
    assert.equal((await post("", card("Lugia"))).status, 200, "the free search is still available after an empty and a failed search");
    assert.equal((await post("", card("Celebi"))).status, 402);
    assert.equal((await post("/deals", { searchId: seen[2] })).status, 200);
    assert.equal((await post("", card("Celebi"))).status, 200, "a comparison with nothing to recommend refunds the search");
});

test("free searches pause for everyone once today's free searches reach the daily spending limit", async t => {
    const { post } = await serve(t, async () => found, async () => 12);
    assert.equal((await post("", card("Blastoise"), "a")).status, 200);
    const paused = await post("", card("Ampharos"), "b");
    assert.equal(paused.status, 402, "the first account's free search already spent past the $10 test limit");
});
