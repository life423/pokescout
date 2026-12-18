import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { cardSearchRoutes } from "../../server/search/routes.ts";
import { createGradedStream } from "../../server/search/graded/run.ts";
import { parseCardSearch, SearchInputError } from "../../server/search/card-search.ts";
import { EbayError } from "../../server/ebay/api.ts";
import { EbayBudgetError } from "../../server/ebay/daily-budget.ts";
import { StorageUnavailableError } from "../../server/storage/config.ts";
import { localApi } from "../../server/lib/local-api.ts";
import { AiSpendingError, SearchCostLimitError } from "../../server/ai/spending.ts";
import { getBudgetContext } from "../../server/ai/usage-context.ts";
import { getProviderContext, withProviderContext } from "../../server/lib/provider-context.ts";

test("graded streams check ownership, ignore client scheduling and stream provisional results before completion", async t => {
    const id = "fa50dba1-f336-49c6-81d2-6324c83c50b7";
    let runs = 0;
    const gate = Promise.withResolvers<void>();
    const app = express().use(express.json()).use(cardSearchRoutes({
        access: { allowed: async (_res, value) => value === id } as any,
        graded: async (search, emit) => {
            runs++;
            assert.equal(getProviderContext().searchId, id);
            assert.equal(getProviderContext().browseMode, "interactive-card-search");
            assert.equal(search, id);
            emit({ type: "started", id: "one" });
            await gate.promise;
            return { status: "no-eligible", note: "", evaluation: null };
        },
    }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => { gate.resolve(); server.closeAllConnections(); server.close(); });
    const post = (body: object) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/graded`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(4000) });
    assert.equal((await post({ searchId: "other" })).status, 404);
    assert.equal((await post({ searchId: id, listingIds: ["one"] })).status, 400);
    assert.equal((await post({ searchId: id, printing: { name: "x" } })).status, 400);
    assert.equal(runs, 0);
    const response = await post({ searchId: id });
    assert.match(response.headers.get("content-type")!, /ndjson/);
    const reader = response.body!.getReader();
    assert.equal(JSON.parse(new TextDecoder().decode((await reader.read()).value)).type, "started");
    gate.resolve();
    assert.equal(JSON.parse(new TextDecoder().decode((await reader.read()).value)).type, "complete");
    assert.equal(runs, 1);
});

test("a second tab replays progress and shares one job until the last subscriber leaves", async () => {
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let runs = 0, cancelled = false;
    const queue = createGradedStream(async (_id, emit, signal) => {
        runs++;
        emit({ type: "started", id: "one" });
        signal.addEventListener("abort", () => { cancelled = true; });
        started.resolve(); await finish.promise;
        emit({ type: "comparing" });
        return { status: "complete", note: "", evaluation: null };
    });
    const tab = new AbortController(), other = new AbortController();
    const events: string[] = [];
    const first = queue("same", () => {}, tab.signal);
    await started.promise;
    const second = queue("same", e => events.push(e.type), other.signal);
    tab.abort(); await assert.rejects(first);
    assert.equal(cancelled, false);
    finish.resolve(); await second;
    assert.equal(runs, 1);
    assert.deepEqual(events, ["started", "comparing"]);
});

test("an immediate graded retry waits for an accepted label to save and never replays the abandoned stream", async () => {
    const started = Promise.withResolvers<void>(), save = Promise.withResolvers<void>();
    let runs = 0, paid = 0, saved = false;
    const queue = createGradedStream(async (_id, emit, signal) => {
        runs++;
        if (!saved) {
            paid++;
            emit({ type: "started", id: "first" });
            started.resolve();
            await save.promise;
            saved = true;
            signal.throwIfAborted();
        }
        emit({ type: "comparing" });
        return { status: "complete", note: "", evaluation: null };
    });
    const controller = new AbortController();
    const first = queue("a", () => {}, controller.signal);
    await started.promise;
    controller.abort();
    const events: string[] = [];
    const retry = queue("a", event => events.push(event.type), new AbortController().signal);
    await assert.rejects(first, { name: "AbortError" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(runs, 1);
    save.resolve();
    await retry;
    assert.equal(runs, 2);
    assert.equal(paid, 1);
    assert.deepEqual(events, ["comparing"]);
});

test("search planning has a shared server budget and review caps are distinct from provider outages", async t => {
    const limited = async () => { throw new SearchCostLimitError(); };
    const prepare = async () => {
        const id = getBudgetContext().searchId;
        assert.ok(id);
        await Promise.resolve();
        assert.equal(getBudgetContext().searchId, id);
        return { input: "Ampharos", criteria: { name: "Ampharos" }, year: null, source: "ai" as const,
            requiresReview: false, catalogStatus: "skipped" as const, choices: [], notes: [id] };
    };
    const app = express().use(express.json()).use("/api/card-search", cardSearchRoutes({ prepare, review: limited, deals: limited }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const post = (route: string) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search/${route}`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"searchId":"client"}' });
    const plan = await (await post("interpret")).json();
    assert.ok(plan.notes[0] && plan.notes[0] !== "client");
    for (const route of ["review", "deals"]) {
        const response = await post(route);
        assert.equal(response.status, 409);
        assert.equal((await response.json()).failureScope, "limit");
    }
});

test("only the card-search server route assigns interactive Browse scope across asynchronous nested work", async t => {
    const modes: unknown[] = [];
    const action = async () => {
        await Promise.resolve();
        await withProviderContext({ searchId: "fixture-scope", listingId: "fixture-listing" }, async () => {
            await Promise.resolve(); modes.push(getProviderContext().browseMode);
        });
        throw new Error("Offline route reached");
    };
    const app = express().use(express.json()).use("/api/card-search", cardSearchRoutes({ search: action, review: action, details: action, refresh: action, deals: action, chat: action, prepare: action }));
    app.post("/automation", (_req, res) => res.json({ mode: getProviderContext().browseMode ?? null }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const results = await Promise.all(["", "/review", "/details", "/refresh", "/deals", "/chat", "/interpret"].map(route => fetch(`${base}/api/card-search${route}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ browseMode: "client-controlled-value" }),
    })));
    assert.ok(results.every(response => response.status === 503));
    assert.deepEqual(modes, Array(7).fill("interactive-card-search"));
    const outside = await fetch(`${base}/automation`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ browseMode: "interactive-card-search" }) });
    assert.deepEqual(await outside.json(), { mode: null });
    assert.equal(getProviderContext().browseMode, undefined);
});

test("a first-page Browse rate limit explains why the search has no listings", async t => {
    const app = express().use(express.json()).use(cardSearchRoutes({
        search: async () => { throw new EbayError("Too many requests", 429); },
    }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, {
        method: "POST", headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" }, body: "{}",
    });
    assert.equal(response.status, 429);
    assert.match((await response.json()).error, /eBay is temporarily limiting listing searches/);
});

test("card chat and deal selection require same-origin headers and never return cached/private failures", async t => {
    let calls = 0;
    const fail = async () => { calls++; throw new Error("secret provider detail"); };
    const app = express().use("/api", localApi).use(express.json()).use("/api/card-search", cardSearchRoutes({ chat: fail, deals: fail }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search`;
    for (const route of ["chat", "deals"]) {
        assert.equal((await fetch(`${base}/${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 403);
        const reply = await fetch(`${base}/${route}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" }, body: "{}" });
        assert.equal(reply.status, 503); assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.doesNotMatch(await reply.text(), /secret provider/);
    }
    assert.equal(calls, 2);
});

test("gallery and offer-refresh endpoints remain local, uncached and independent of AI", async t => {
    let reviews = 0, details = 0, refreshes = 0;
    const app = express().use("/api", localApi).use(express.json()).use("/api/card-search", cardSearchRoutes({
        review: async () => { reviews++; throw new Error("AI must not run"); },
        details: async () => { details++; return { id: "fixture", title: "Listing", image: null, url: "https://www.ebay.com/itm/123456789012", images: [],
            price: 20, shipping: 0, total: 20, condition: null, seller: null, checkedAt: "2026-11-27T16:00:00Z", match: "candidate", reasons: [] }; },
        refresh: async () => { refreshes++; return { listingId: "fixture", sourceFingerprint: "a".repeat(64), offerAvailable: true, reasons: [],
            refreshedTerms: { price: 20, shipping: 0, total: 20, shippingDestination: null, checkedAt: "2026-11-27T16:00:00Z", availability: "ACTIVE" } }; },
    }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search`;
    for (const route of ["details", "refresh"]) {
        const denied = await fetch(`${base}/${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        assert.equal(denied.status, 403);
        const result = await fetch(`${base}/${route}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" }, body: "{}" });
        assert.equal(result.status, 200); assert.equal(result.headers.get("cache-control"), "no-store");
    }
    assert.equal(details, 1); assert.equal(refreshes, 1); assert.equal(reviews, 0);
});

test("card search is same-origin protected and returns uncached validation/provider errors", async t => {
    let failure: Error | null = null;
    let calls = 0;
    const app = express().use("/api", localApi).use(express.json()).use("/api/card-search", cardSearchRoutes({ search: async input => {
        calls++; parseCardSearch(input); if (failure) throw failure;
        return { searchId: "offline", query: "Eevee", checkedAt: "2026-11-27T16:00:00Z", shippingDestination: null, totalFound: 0, searched: 0, detailChecks: 0, excluded: 0, verified: [], candidates: [], best: null, notice: "Offline fixture" };
    } }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search`;
    const headers = { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" };
    const denied = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Eevee" }) });
    assert.equal(denied.status, 403); assert.equal(calls, 0);
    const crossOrigin = await fetch(url, { method: "POST", headers: { ...headers, Origin: "https://untrusted.example" }, body: JSON.stringify({ name: "Eevee" }) });
    assert.equal(crossOrigin.status, 403); assert.equal(calls, 0);
    const success = await fetch(url, { method: "POST", headers, body: JSON.stringify({ name: "Eevee" }) });
    assert.equal(success.status, 200); assert.equal(success.headers.get("cache-control"), "no-store");
    for (const [error, status] of [[new SearchInputError("Check input"), 400], [new EbayBudgetError("Daily reserve", "QUOTA"), 429], [new StorageUnavailableError(), 503], [new Error("secret upstream message"), 503]] as const) {
        failure = error;
        const response = await fetch(url, { method: "POST", headers, body: JSON.stringify({ name: "Eevee" }) });
        assert.equal(response.status, status);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.doesNotMatch(await response.text(), /secret upstream message/);
    }
});

test("a disconnected client cancels the search signal", async t => {
    let started!: () => void, aborted!: () => void;
    const began = new Promise<void>(resolve => { started = resolve; });
    const stopped = new Promise<void>(resolve => { aborted = resolve; });
    const app = express().use(express.json()).use("/api/card-search", cardSearchRoutes({ search: async (_input, signal) => {
        started();
        return await new Promise((_resolve, reject) => signal!.addEventListener("abort", () => { aborted(); reject(signal!.reason); }, { once: true }));
    } }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const controller = new AbortController();
    const pending = fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search`, { method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Eevee" }) });
    await began; controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    await stopped;
});

test("photo review is same-origin protected and does not expose provider errors", async t => {
    let calls = 0, failure: Error | null = null;
    const app = express().use("/api", localApi).use(express.json()).use("/api/card-search", cardSearchRoutes({ review: async () => {
        calls++; if (failure) throw failure;
        return { listingId: "v1|120000000001|0", checkedAt: "2026-11-27T19:00:00Z", verdict: "unclear", summary: "Offline fixture", observations: [], warnings: [], photos: [], limitations: "Offline" };
    } }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search/review`;
    const headers = { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" };
    assert.equal((await fetch(url, { method: "POST", headers: { ...headers, Origin: "https://untrusted.example" }, body: "{}" })).status, 403);
    assert.equal(calls, 0);
    const success = await fetch(url, { method: "POST", headers, body: "{}" });
    assert.equal(success.status, 200); assert.equal(success.headers.get("cache-control"), "no-store");
    for (const error of [new AiSpendingError("AI_PAUSED", "secret upstream message"), new Error("secret upstream message")]) {
        failure = error; const response = await fetch(url, { method: "POST", headers, body: "{}" });
        assert.equal(response.status, 503); assert.doesNotMatch(await response.text(), /secret upstream message/);
    }
});

test("review work admission runs before provider work and rejects an unplanned listing", async t => {
    const events: string[] = [];
    const app = express().use(express.json()).use("/api/card-search", cardSearchRoutes({
        admitReview: async input => { events.push("admit"); if ((input as any).listingId !== "planned") throw new SearchInputError("Choose a planned listing."); },
        review: async () => { events.push("review"); return { listingId: "planned" } as any; },
    }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search/review`;
    const send = (listingId: string) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ listingId }) });
    assert.equal((await send("arbitrary")).status, 400); assert.deepEqual(events, ["admit"]);
    assert.equal((await send("planned")).status, 200); assert.deepEqual(events, ["admit", "admit", "review"]);
});

test("all search routes finish their response when aborted work ignores cancellation", async t => {
    for (const endpoint of ["", "/interpret", "/review", "/details", "/refresh"]) await t.test(endpoint || "/", async child => {
        const deadline = new AbortController();
        let announce!: () => void, finish!: (value: any) => void, workFinished = false;
        const started = new Promise<void>(resolve => { announce = resolve; });
        const work = new Promise<any>(resolve => { finish = resolve; });
        const ignoresAbort = async () => { announce(); const result = await work; workFinished = true; return result; };
        const app = express().use(express.json()).use("/api/card-search", cardSearchRoutes({
            shutdownSignal: deadline.signal, search: ignoresAbort, prepare: ignoresAbort, review: ignoresAbort, details: ignoresAbort, refresh: ignoresAbort,
        }));
        const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
        child.after(() => new Promise<void>(resolve => server.close(() => resolve())));
        const pending = fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search${endpoint}`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(2_000),
        });
        await started;
        deadline.abort(new DOMException("Offline deadline fixture", "TimeoutError"));
        try {
            const response = await pending;
            assert.equal(response.status, 504);
            assert.equal(response.headers.get("cache-control"), "no-store");
            assert.match((await response.json()).error, /took too long/);
            assert.equal(workFinished, false, "The HTTP response must not wait for ignored cancellation.");
        } finally { finish({ late: "provider answer must not replace the timeout response" }); }
        await work;
    });
});

test("a streamed search with several batches finishes with a complete event", async t => {
    const batch = (searched: number) => ({ searchId: "offline", query: "Eevee", checkedAt: "2026-11-27T16:00:00Z", shippingDestination: null, totalFound: searched,
        searched, detailChecks: 0, excluded: 0, verified: [], candidates: [], best: null, notice: "Offline fixture" });
    const app = express().use("/api", localApi).use(express.json()).use("/api/card-search", cardSearchRoutes({ search: (async (_input: unknown, _signal?: AbortSignal, onBatch?: (value: unknown) => Promise<void>) => {
        await onBatch?.(batch(200)); await onBatch?.(batch(400));
        return batch(400);
    }) as any }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const reply = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search`, { method: "POST",
        headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1", Accept: "application/x-ndjson" }, body: JSON.stringify({ name: "Eevee" }) });
    const events = (await reply.text()).trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(events.map(event => event.type), ["batch", "batch", "complete"]);
});

test("the cost route reports what a search has spent so far, for that search's owner only", async t => {
    const searchId = "4b3a2c1d-0e9f-4a8b-8c7d-6e5f4a3b2c1d";
    const access = { allowed: async (_res: unknown, id: unknown) => id === searchId } as any;
    const app = express().use(express.json()).use("/api/card-search", cardSearchRoutes({ access,
        spending: async id => { assert.equal(id, searchId); return { settledUsd: 0.1234, heldUsd: 0.01 }; } }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const post = (body: unknown) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search/cost`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.deepEqual(await (await post({ searchId })).json(), { searchId, costUsd: 0.1234, pendingUsd: 0.01 });
    assert.equal((await post({ searchId: "9b3a2c1d-0e9f-4a8b-8c7d-6e5f4a3b2c1d" })).status, 404);
});
