import { SpendingLeaseError } from "../../server/lib/spending-lease.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { createSearchRuns, optionalLookup, reviewFailure } from "../../server/search/search-run.ts";
import { SearchInputError } from "../../server/search/card-search.ts";
import { AiSpendingError, SearchCostLimitError } from "../../server/ai/spending.ts";
import { StorageUnavailableError } from "../../server/storage/config.ts";
import { EbayError } from "../../server/ebay/api.ts";
import type { SearchRunEvent } from "../../shared/search-pipeline.ts";

const searchId = "0d6c1a3e-8f7b-4a2c-9e1d-5b4a3c2d1e0f";
const listing = (id: string) => ({ id, title: "Lugia 9/111", image: "https://i.ebayimg.com/x.jpg", url: `https://www.ebay.com/itm/${id}`, images: [],
    price: 100, shipping: 0, total: 100, condition: null, seller: null, checkedAt: "2026-12-18T00:00:00Z", match: "candidate", reasons: [] });
const data = (ids: string[]) => ({ searchId, query: "Lugia", checkedAt: "2026-12-18T00:00:00Z", shippingDestination: null, totalFound: ids.length,
    searched: ids.length, detailChecks: 0, excluded: 0, verified: [], candidates: ids.map(listing), best: null, identityCandidateIds: ids }) as any;

test("flow quotes run after the final Find outcome without blocking on storage", async () => {
    const saved: any[] = [], events: SearchRunEvent[] = [];
    const runs = createSearchRuns({ search: (async () => data([])) as any, asks: async () => {}, workers: 1,
        saveQuotes: project => { saved.push(...project()); return new Promise(() => {}); } });
    await runs.start(searchId, { kind: "new", criteria: { name: "private@example.test", grader: "raw" } });
    await runs.watch(searchId, event => events.push(event))!.done;
    assert.equal(events.at(-1)?.type, "outcome");
    assert.deepEqual(saved, []);
    await new Promise(setImmediate);
    assert.deepEqual(saved.map(row => [row.data.flow, row.data.price, row.data.reason]), [["find", null, "no-final-pick"]]);
    assert.doesNotMatch(JSON.stringify(saved), /private|example|listing|seller|https:/i);
});

test("eBay refusing an optional page costs only that page, while a refused delivery lookup still stops the search", async () => {
    const { signal } = new AbortController(), refused = async () => { throw new EbayError("Too many requests", 429); };
    assert.equal(await optionalLookup(signal, refused, true), null);
    await assert.rejects(optionalLookup(signal, refused), { scope: "search" });
    for (const evenRefused of [false, true]) {
        assert.equal(await optionalLookup(signal, async () => { throw new Error("offline"); }, evenRefused), null);
        await assert.rejects(optionalLookup(signal, async () => { throw new StorageUnavailableError(); }, evenRefused), { scope: "search" });
    }
});

test("review failures keep the listing-or-search scope and never expose provider text", () => {
    assert.equal(reviewFailure(new SearchCostLimitError()).scope, "limit");
    assert.equal(reviewFailure(new StorageUnavailableError()).scope, "search");
    const unavailable = reviewFailure(new SpendingLeaseError());
    assert.equal(unavailable.scope, "search");
    assert.doesNotMatch(unavailable.message, /shared data directory/i);
    assert.equal(reviewFailure(new EbayError("Too many requests", 429)).scope, "search");
    const paused = reviewFailure(new AiSpendingError("AI_PAUSED", "secret upstream message"));
    assert.equal(paused.scope, "search"); assert.doesNotMatch(paused.message, /secret/);
    const plain = reviewFailure(new Error("secret upstream message"));
    assert.equal(plain.scope, "listing"); assert.doesNotMatch(plain.message, /secret/);
    assert.equal(reviewFailure(new SearchInputError("Choose a planned listing.")).message, "Choose a planned listing.");
});

test("Pixel Magneton: blank price fields prioritize delivered offers and preserve explicit ceilings", async () => {
    const batch = { ...data(["unknown", "higher", "lower"]), query: "Magneton", candidates: [
        { ...listing("unknown"), shipping: null, total: null, price: 1 },
        { ...listing("higher"), price: 12, total: 12 },
        { ...listing("lower"), price: 8, shipping: 1.25, total: 9.25 },
    ].map(row => ({ ...row, title: "Magneton 9/102 Base Set Holo" })) };
    for (const [maxPrice, expected, limit] of [
        ["", ["lower", "higher", "unknown"], null],
        ["  ", ["lower", "higher", "unknown"], null],
        ["10", ["lower", "unknown", "higher"], 10],
        ["0", ["unknown", "lower", "higher"], 0],
    ] as const) {
        const order: string[] = [], events: SearchRunEvent[] = [];
        const runs = createSearchRuns({
            search: (async (_body: unknown, _signal: AbortSignal, onBatch: (batch: unknown) => Promise<void>) => {
                await onBatch(batch); return batch;
            }) as any,
            admit: async () => {},
            review: async body => { order.push((body as { listingId: string }).listingId); throw new Error("offline"); },
            workers: 1,
        });
        await runs.start(searchId, { kind: "new", criteria: { name: "Magneton", number: "009/102", set: "Base Set",
            grader: "raw", minPrice: "", maxPrice, year: 0, grade: "", finish: "holo", edition: "unlimited" } });
        await runs.watch(searchId, event => events.push(event))!.done;
        assert.deepEqual(order, expected, JSON.stringify(maxPrice));
        const first = events.find(event => event.type === "batch");
        assert.equal(first?.criteria.minPrice, null);
        assert.equal(first?.criteria.maxPrice, limit);
    }
});

test("a run admits each review before paying for it and streams the listings, phases and every review", async () => {
    const order: string[] = [];
    const runs = createSearchRuns({
        search: (async (_body: unknown, _signal: AbortSignal, onBatch: (batch: unknown) => Promise<void>) => { await onBatch(data(["a", "b"])); return data(["a", "b"]); }) as any,
        admit: async body => { order.push(`admit ${(body as any).listingId}`); if ((body as any).listingId === "b") throw new SearchInputError("Choose a planned listing."); },
        review: async body => { order.push(`review ${(body as any).listingId}`); throw new Error("offline"); },
        workers: 1,
    });
    await runs.start(searchId, { kind: "new", criteria: { name: "Lugia", grader: "raw" } });
    const events: SearchRunEvent[] = [];
    await runs.watch(searchId, event => events.push(event))!.done;
    // A partial run does not silently repeat paid work.
    assert.deepEqual(order, ["admit a", "review a", "admit b"]);
    assert.equal(events[0]!.type, "batch");
    assert.ok(events.some(event => event.type === "phase" && event.phase === "reviewing"));
    const reviewed = events.filter(event => event.type === "reviewed") as Extract<SearchRunEvent, { type: "reviewed" }>[];
    assert.deepEqual(reviewed.map(event => event.listingId).sort(), ["a", "b"]);
    assert.equal(reviewed.find(event => event.listingId === "b")!.entry.error, "Choose a planned listing.");
    assert.equal(events.at(-1)!.type, "outcome");
    assert.equal(runs.replayable(searchId), false, "a search that ended partial continues as a fresh run");
});

test("stopping a run ends it with a stopped event; a later watcher replays what happened", async () => {
    let reviewing!: () => void;
    const started = new Promise<void>(resolve => { reviewing = resolve; });
    const runs = createSearchRuns({
        search: (async () => data(["a"])) as any,
        admit: async () => {},
        review: (async (_body: unknown, signal: AbortSignal) => { reviewing(); await new Promise((_r, reject) => signal.addEventListener("abort", () => reject(signal.reason))); }) as any,
    });
    await runs.start(searchId, { kind: "new", criteria: { name: "Lugia", grader: "raw" } });
    await started;
    runs.stop(searchId);
    const events: SearchRunEvent[] = [];
    await runs.watch(searchId, event => events.push(event))!.done;
    assert.equal(events.at(-1)!.type, "stopped");
    assert.equal(runs.replayable(searchId), false, "a stopped search continues as a fresh run");
});

test("repeated continue requests do not abort an active run or buy the same review twice", async () => {
    let started!: () => void, activeSignal: AbortSignal | undefined, calls = 0;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const runs = createSearchRuns({
        search: (async () => data(["a"])) as any,
        admit: async () => {}, workers: 1,
        review: (async (_body: unknown, signal: AbortSignal) => { calls++; activeSignal = signal; started(); await new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))); }) as any,
    });
    await runs.start(searchId, { kind: "new", criteria: { name: "Lugia", grader: "raw" } });
    await ready;
    await Promise.all([runs.start(searchId, { kind: "continue" }), runs.start(searchId, { kind: "continue" })]);
    assert.equal(activeSignal?.aborted, false);
    assert.equal(calls, 1);
    const done = runs.watch(searchId, () => {})!.done;
    runs.stop(searchId);
    await done;
});

test("raw inventory alone cannot restart paid work without restored review evidence", async () => {
    let calls = 0;
    const runs = createSearchRuns({
        inventory: (async () => ({ data: data(["a"]), criteria: { name: "Lugia", grader: "raw" } })) as any,
        admit: async () => { calls++; }, review: async () => { calls++; throw new Error("unexpected"); },
    });
    await runs.start(searchId, { kind: "continue" });
    const events: SearchRunEvent[] = [];
    await runs.watch(searchId, event => events.push(event))!.done;
    assert.equal(calls, 0);
    assert.ok(events.some(event => event.type === "error" && /cannot safely resume/i.test(event.message)));
});

test("reattaching sends only the latest growing inventory and retains review events", async () => {
    const runs = createSearchRuns({
        search: (async (_body: unknown, _signal: AbortSignal, onBatch: (batch: unknown) => Promise<void>) => {
            await onBatch(data(["a"])); await onBatch(data(["a", "b"])); await onBatch(data(["a", "b", "c"]));
            return data(["a", "b", "c"]);
        }) as any,
        admit: async () => {}, workers: 1,
        review: async () => { throw new Error("offline fixture"); },
    });
    await runs.start(searchId, { kind: "new", criteria: { name: "Lugia", grader: "raw" } });
    await runs.watch(searchId, () => {})!.done;
    const events: SearchRunEvent[] = [];
    await runs.watch(searchId, event => events.push(event))!.done;
    const batches = events.filter(event => event.type === "batch");
    assert.equal(batches.length, 1);
    assert.deepEqual(batches[0]!.data.identityCandidateIds, ["a", "b", "c"]);
    assert.deepEqual(events.filter(event => event.type === "reviewed").map(event => event.listingId).sort(), ["a", "b", "c"]);
});
test("changed destination blocks raw continuation before spending", async () => {
    let calls = 0;
    const runs = createSearchRuns({
        inventory: (async () => ({ seed: {}, data: { ...data(["a"]), shippingDestination: "10001-1234" }, criteria: { name: "Lugia", grader: "raw" } })) as any,
        admit: async () => { calls++; }, review: async () => { calls++; throw new Error("unexpected"); },
    });
    await runs.start(searchId, { kind: "continue" });
    const events: SearchRunEvent[] = [];
    await runs.watch(searchId, event => events.push(event))!.done;
    assert.equal(calls, 0);
    assert.ok(events.some(event => event.type === "error" && /delivery destination changed/i.test(event.message)));
});

test("Charizard before discovery distinguishes a spending lock from an empty retry without promising saved checks", async () => {
    for (const error of [new SpendingLeaseError(), new Error("private provider detail")]) {
        const events: SearchRunEvent[] = [];
        const runs = createSearchRuns({ search: async () => { throw error; } });
        await runs.start(searchId, { kind: "new", criteria: { name: "Charizard", number: "4/102", set: "Base Set",
            grader: "raw", minPrice: "", maxPrice: "", year: 0, grade: "", finish: "holo", edition: "unlimited" } });
        await runs.watch(searchId, event => events.push(event))!.done;
        const failure = events.find(event => event.type === "error");
        assert.match(failure?.message ?? "", error instanceof SpendingLeaseError ? /spending lock/ : /before any listings/);
        assert.doesNotMatch(failure!.message, /retained|private provider|shared data directory/);
    }
});

test("a search that ends without picks still hands its checked copies on for the day's asking prices; a stopped one doesn't", async () => {
    const asked: string[] = [];
    const start = async (review: any, stop = false) => {
        const runs = createSearchRuns({ search: (async () => data(["a"])) as any, admit: async () => {}, review, workers: 1,
            asks: async (_id, outcome, listings) => { asked.push(`${outcome.status} ${Object.keys(outcome.reviews)} of ${listings.totalFound}`); } });
        await runs.start(searchId, { kind: "new", criteria: { name: "Lugia", number: "9/111", set: "Neo Genesis", grader: "raw" } });
        const watching = runs.watch(searchId, () => {})!.done;
        if (stop) setImmediate(() => runs.stop(searchId));
        await watching;
        await new Promise(resolve => setImmediate(resolve));
    };
    await start(async () => { throw new Error("offline"); });
    assert.deepEqual(asked, ["partial a of 1"]);
    await start((_body: unknown, signal: AbortSignal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))), true);
    assert.equal(asked.length, 1);
});
