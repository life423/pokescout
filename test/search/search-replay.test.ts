import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSearchRuns } from "../../server/search/search-run.ts";
import { createSearchRecordings } from "../../server/search/search-recordings.ts";
import { assertEbayApiAllowed, isDevelopmentProcess, recordingEnabled, ReplayBlockedError, replayMode } from "../../server/lib/dev-replay.ts";
import { createCacheStore } from "../../server/lib/cache.ts";
import { ebayGet } from "../../server/ebay/api.ts";
import type { SearchRunEvent } from "../../shared/search-pipeline.ts";

const recordedId = "0d6c1a3e-8f7b-4a2c-9e1d-5b4a3c2d1e0f", replayId = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ids = ["v1|123456789012|0", "v1|223456789012|0"];
const listing = (searchId: string) => (id: string) => ({ id, title: "Lugia 9/111", image: "https://i.ebayimg.com/x.jpg", url: `https://www.ebay.com/itm/${id}`, images: [],
    price: 100, shipping: 0, total: 100, condition: null, seller: { username: "private-seller", feedbackPercentage: 99.5, feedbackScore: 40 },
    checkedAt: "2026-12-18T00:00:00Z", match: "candidate", reasons: [], searchId });
const data = (searchId: string) => ({ searchId, query: "Lugia", checkedAt: "2026-12-18T00:00:00Z", shippingDestination: null, totalFound: ids.length,
    searched: ids.length, detailChecks: 0, excluded: 0, verified: [], candidates: ids.map(listing(searchId)), best: null, identityCandidateIds: ids }) as any;
const criteria = { name: "Lugia", grader: "raw" };
const temporary = () => fs.mkdtempSync(path.join(os.tmpdir(), "pokescout-replay-"));
async function collect(runs: ReturnType<typeof createSearchRuns>, searchId: string) {
    const events: SearchRunEvent[] = [];
    await runs.watch(searchId, event => events.push(event))!.done;
    return events;
}
async function recorded(recordings: ReturnType<typeof createSearchRecordings>) {
    for (let attempt = 0; attempt < 100; attempt++) {
        if ((await recordings.list()).length) return;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail("the finished search was never recorded");
}
async function recordOne(recordings: ReturnType<typeof createSearchRecordings>) {
    const runs = createSearchRuns({
        search: (async (_body: unknown, _signal: AbortSignal, onBatch: (batch: unknown) => Promise<void>) => { await onBatch(data(recordedId)); return data(recordedId); }) as any,
        admit: async () => {}, review: async () => { throw new Error("offline"); }, workers: 1,
        recordings, record: () => true, replay: () => "off",
    });
    await runs.start(recordedId, { kind: "new", criteria });
    const events = await collect(runs, recordedId);
    await recorded(recordings);
    return events;
}

test("replay can never be turned on in production or on a hosted server", () => {
    assert.equal(replayMode({ POKESCOUT_REPLAY: "events", NODE_ENV: "production" }), "off");
    assert.equal(replayMode({ POKESCOUT_REPLAY: "pipeline", CONTAINER_APP_NAME: "pokescout" }), "off");
    assert.equal(replayMode({ POKESCOUT_REPLAY: "pipeline", WEBSITE_INSTANCE_ID: "abc" }), "off");
    assert.equal(isDevelopmentProcess({ NODE_ENV: "production" }), false);
    assert.equal(replayMode({ POKESCOUT_REPLAY: "events", NODE_ENV: "development" }), "events");
    assert.equal(replayMode({}), "off");
    assert.throws(() => replayMode({ POKESCOUT_REPLAY: "yes", NODE_ENV: "development" }), /events.*pipeline/);
    assert.equal(recordingEnabled({ NODE_ENV: "production" }), false);
    assert.equal(recordingEnabled({ NODE_ENV: "development", NODE_TEST_CONTEXT: "child" }), false);
    assert.equal(recordingEnabled({ NODE_ENV: "development", POKESCOUT_REPLAY: "events" }), false);
});

test("while replaying, every eBay API call is refused before a token, quota or request", async () => {
    const before = process.env.POKESCOUT_REPLAY;
    process.env.POKESCOUT_REPLAY = "events";
    const fetchBefore = globalThis.fetch;
    let sent = 0;
    globalThis.fetch = (async () => { sent++; throw new Error("network"); }) as typeof fetch;
    try {
        assert.throws(() => assertEbayApiAllowed(), ReplayBlockedError);
        await assert.rejects(ebayGet("/buy/browse/v1/item_summary/search?q=lugia"), ReplayBlockedError);
        assert.equal(sent, 0);
    } finally {
        globalThis.fetch = fetchBefore;
        if (before === undefined) delete process.env.POKESCOUT_REPLAY; else process.env.POKESCOUT_REPLAY = before;
    }
    assert.doesNotThrow(() => assertEbayApiAllowed());
});

test("a recorded search replays its events under the new search ID, without seller names, eBay or AI", async () => {
    const recordings = createSearchRecordings(temporary());
    const original = await recordOne(recordings);
    const [summary] = await recordings.list();
    assert.equal(summary!.label, "Lugia");
    const runs = createSearchRuns({
        search: (async () => assert.fail("replay must not search eBay")) as any,
        admit: async () => assert.fail("replay must not admit reviews"), review: async () => assert.fail("replay must not review"),
        recordings, record: () => false, replay: () => "events", speed: () => 0,
    });
    await runs.start(replayId, { kind: "new", criteria: { grader: "raw", name: "Lugia" } });
    const replayed = await collect(runs, replayId);
    assert.deepEqual(replayed.map(event => event.type), original.map(event => event.type));
    const text = JSON.stringify(replayed);
    assert.doesNotMatch(text, new RegExp(recordedId));
    assert.match(text, new RegExp(replayId));
    assert.doesNotMatch(text, /private-seller/);
    assert.match(text, /"feedbackPercentage":99.5/);
});

test("pipeline replay feeds the recorded listings through today's checks instead of eBay", async () => {
    const recordings = createSearchRecordings(temporary());
    await recordOne(recordings);
    const reviewed: string[] = [];
    const runs = createSearchRuns({
        search: (async () => assert.fail("replay must not search eBay")) as any,
        admit: async () => {}, review: async body => { reviewed.push((body as any).listingId); throw new Error("offline"); }, workers: 1,
        recordings, record: () => false, replay: () => "pipeline",
    });
    await runs.start(replayId, { kind: "new", criteria });
    const events = await collect(runs, replayId);
    assert.equal(events[0]!.type, "batch");
    assert.equal((events[0] as Extract<SearchRunEvent, { type: "batch" }>).data.searchId, replayId);
    assert.deepEqual([...new Set(reviewed)].sort(), [...ids].sort());
    assert.equal(events.at(-1)!.type, "outcome");
});

test("a search with no recording says so and sends nothing", async () => {
    const recordings = createSearchRecordings(temporary());
    await recordOne(recordings);
    const runs = createSearchRuns({
        search: (async () => assert.fail("replay must not search eBay")) as any,
        recordings, record: () => false, replay: () => "events", speed: () => 0,
    });
    await runs.start(replayId, { kind: "new", criteria: { name: "Raichu", grader: "raw" } });
    const events = await collect(runs, replayId);
    const last = events.at(-1) as Extract<SearchRunEvent, { type: "error" }>;
    assert.equal(last.type, "error");
    assert.match(last.message, /no recording of this search/);
    assert.match(last.message, /Lugia/);
});

test("an old recording stops replaying but its files stay: they are collected data", async () => {
    const directory = temporary();
    let clock = Date.parse("2026-12-01T00:00:00Z");
    const recordings = createSearchRecordings(directory, () => clock);
    await recordings.save(recordedId, criteria as any, { batches: [], result: data(recordedId) }, { job: { kind: "new" }, events: [] });
    assert.equal((await recordings.list()).length, 1);
    const files = fs.readdirSync(directory).sort();
    clock += 400 * 24 * 3600_000;
    assert.equal((await recordings.list()).length, 0);
    assert.deepEqual(fs.readdirSync(directory).sort(), files);
    assert.equal(files.length, 2);
});

test("replay serves saved answers whatever their age; a zero lifetime still means never reuse", async () => {
    const directory = temporary();
    let clock = Date.parse("2026-12-01T00:00:00Z"), replaying = false;
    const cache = createCacheStore({ directory, backend: () => "file", now: () => clock, ignoreAge: () => replaying });
    await cache.write("ebay:item:v1|123456789012|0", { title: "Lugia" });
    clock += 30 * 24 * 3600_000;
    assert.equal(await cache.read("ebay:item:v1|123456789012|0", 1), null);
    replaying = true;
    assert.deepEqual(await cache.read("ebay:item:v1|123456789012|0", 1), { title: "Lugia" });
    assert.equal(await cache.read("ebay:item:v1|123456789012|0", 0), null);
});

test("in replay, typing a recorded search plans exactly that search without asking the AI", async () => {
    const { replayPlanner } = await import("../../server/search/search-recordings.ts");
    const recordings = createSearchRecordings(temporary());
    await recordOne(recordings);
    let interpreted = 0;
    const plan = replayPlanner((async () => { interpreted++; return { criteria: { name: "Other" } } as any; }) as any, recordings);
    const matched = await plan({ input: "lugia" });
    assert.equal(matched.criteria.name, "Lugia");
    assert.equal(matched.requiresReview, false);
    assert.equal(interpreted, 0);
    await plan({ input: "Raichu 1999" });
    assert.equal(interpreted, 1, "an unrecorded search is planned as usual");
});
