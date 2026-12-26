import { streamSearchRun } from "../../client/src/components/find/search-run.ts";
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

test("a search run streams every stage from the server, checks ownership and keeps going without a watcher", async t => {
    const id = "fa50dba1-f336-49c6-81d2-6324c83c50b7";
    const criteria = { name: "Charizard", set: "Base Set", number: "4", grader: "PSA", grade: "9" };
    const data = { searchId: id, query: "Charizard", checkedAt: "2026-11-27T16:00:00Z", shippingDestination: null, totalFound: 0, searched: 0,
        detailChecks: 0, excluded: 0, verified: [], candidates: [], best: null, identityCandidateIds: [] };
    let runs = 0;
    const gate = Promise.withResolvers<void>(), finished = Promise.withResolvers<void>();
    const app = express().use(express.json()).use(cardSearchRoutes({
        access: { allowed: async (_res, value) => value === id } as any,
        run: {
            inventory: (async () => ({ data, criteria })) as any,
            graded: async (search, emit) => {
                runs++;
                assert.equal(getProviderContext().searchId, id);
                assert.equal(getProviderContext().browseMode, "interactive-card-search");
                assert.equal(search, id);
                emit({ type: "started", id: "one" });
                await gate.promise;
                finished.resolve();
                return { status: "no-eligible", note: "", evaluation: null };
            },
        },
    }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => { gate.resolve(); server.closeAllConnections(); server.close(); });
    const post = (body: object) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/run/continue`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(4000) });
    assert.equal((await post({ searchId: "9b3a2c1d-0e9f-4a8b-8c7d-6e5f4a3b2c1d" })).status, 404);
    assert.equal(runs, 0);
    const watcher = new AbortController();
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/run/continue`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ searchId: id }), signal: watcher.signal });
    assert.match(response.headers.get("content-type")!, /ndjson/);
    const reader = response.body!.getReader(), decoder = new TextDecoder();
    let text = "";
    while (!text.includes('"started"')) text += decoder.decode((await reader.read()).value);
    assert.deepEqual(text.trim().split("\n").map(line => JSON.parse(line).type), ["batch", "phase", "started"]);
    // Leaving the page does not stop the search; reattaching replays it to the end.
    watcher.abort();
    gate.resolve(); await finished.promise;
    const replay = (await (await post({ searchId: id })).text()).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(replay.at(-1).type, "outcome");
    assert.equal(replay.at(-1).outcome.status, "no-eligible");
    assert.equal(runs, 1);
});

test("a search longer than one connection continues on the next one: nothing is lost, repeated or started again", async t => {
    const id = "5b3a2c1d-0e9f-4a8b-8c7d-6e5f4a3b2c1d";
    const criteria = { name: "Charizard", number: "4/102", set: "Base Set", year: 1999, grader: "PSA", grade: "9", minPrice: null, maxPrice: null };
    const data = { searchId: id, query: "Charizard", checkedAt: "2026-11-27T16:00:00Z", shippingDestination: null, totalFound: 0, searched: 0,
        detailChecks: 0, excluded: 0, verified: [], candidates: [], best: null, identityCandidateIds: [] };
    let runs = 0;
    const app = express().use(express.json()).use("/api/card-search", cardSearchRoutes({ followMs: 60, run: {
        inventory: (async () => ({ data, criteria })) as any,
        graded: async (_search, emit) => {
            runs++;
            for (let i = 0; i < 12; i++) { emit({ type: "started", id: String(i) }); await new Promise(resolve => setTimeout(resolve, 25)); }
            // A partial end is the one a plain reattach would start over.
            return { status: "partial", note: "Some listings could not be checked.", evaluation: null };
        },
    } }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => { server.closeAllConnections(); server.close(); });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, real = globalThis.fetch;
    const bodies: any[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        // The last connection opens only after the search has already finished.
        if (bodies.length === 3) await new Promise(resolve => setTimeout(resolve, 400));
        return real(origin + url, init);
    });
    const started: string[] = [], none = () => {};
    let batches = 0;
    const result = await streamSearchRun("run/continue", { searchId: id }, { batch: () => { batches++; }, phase: none, reviewed: none, resolved: none, preview: none, sales: none,
        started: listingId => started.push(listingId) }, AbortSignal.timeout(8000));
    assert.equal(result.kind === "outcome" && result.outcome.status, "partial");
    assert.deepEqual(started, Array.from({ length: 12 }, (_, i) => String(i)));
    assert.equal(batches, 1);
    assert.equal(runs, 1);
    assert.ok(bodies.length >= 3);
    assert.ok(bodies.slice(1).every(body => body.searchId === id && body.from.run === bodies[1].from.run && body.from.after > 0));
    const bad = await real(`${origin}/api/card-search/run/continue`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ searchId: id, from: { run: 1, after: -1 } }) });
    assert.equal(bad.status, 400);
});

test("a lost connection watches the same search again, and never starts more checks", async t => {
    const id = "7c3a2c1d-0e9f-4a8b-8c7d-6e5f4a3b2c1d";
    const criteria = { name: "Charizard", number: "4/102", set: "Base Set", year: 1999, grader: "PSA", grade: "9", minPrice: null, maxPrice: null };
    const data = { searchId: id, query: "Charizard", checkedAt: "2026-11-27T16:00:00Z", shippingDestination: null, totalFound: 0, searched: 0,
        detailChecks: 0, excluded: 0, verified: [], candidates: [], best: null, identityCandidateIds: [] };
    let runs = 0;
    const app = express().use(express.json()).use("/api/card-search", cardSearchRoutes({ run: {
        inventory: (async () => ({ data, criteria })) as any,
        graded: async (_search, emit) => {
            runs++;
            emit({ type: "started", id: "one" });
            await new Promise(resolve => setTimeout(resolve, 150));
            return { status: "partial", note: "Some listings could not be checked.", evaluation: null };
        },
    } }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => { server.closeAllConnections(); server.close(); });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, real = globalThis.fetch;
    // The page is in the background when the connection goes, and comes back after the search has ended partial.
    const page = Object.assign(new EventTarget(), { hidden: false });
    Object.assign(globalThis, { document: page });
    t.after(() => { delete (globalThis as any).document; });
    const bodies: any[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        const response = await real(origin + url, init);
        if (bodies.length > 1) return response;
        page.hidden = true;
        setTimeout(() => { page.hidden = false; page.dispatchEvent(new Event("visibilitychange")); }, 400);
        await response.body!.cancel();
        return new Response(new ReadableStream({ start: controller => controller.error(new TypeError("network error")) }), { headers: response.headers });
    });
    const none = () => {};
    const watch = () => streamSearchRun("run/continue", { searchId: id }, { batch: none, phase: none, started: none, reviewed: none, resolved: none, preview: none, sales: none }, AbortSignal.timeout(8000));
    const result = await watch();
    assert.equal(result.kind === "outcome" && result.outcome.status, "partial");
    assert.deepEqual(bodies, [{ searchId: id }, { searchId: id, follow: true }]);
    assert.equal(runs, 1);
    // A server that no longer has the search says so instead of starting it.
    const gone = await real(`${origin}/api/card-search/run/continue`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ searchId: "8c3a2c1d-0e9f-4a8b-8c7d-6e5f4a3b2c1d", follow: true }) });
    assert.equal(gone.status, 409);
    assert.equal(runs, 1);
});

test("a handover whose place is gone asks the person, and never starts the search again", async t => {
    const id = "bd3a2c1d-0e9f-4a8b-8c7d-6e5f4a3b2c1d";
    const criteria = { name: "Charizard", number: "4/102", set: "Base Set", year: 1999, grader: "PSA", grade: "9", minPrice: null, maxPrice: null };
    const data = { searchId: id, query: "Charizard", checkedAt: "2026-11-27T16:00:00Z", shippingDestination: null, totalFound: 0, searched: 0,
        detailChecks: 0, excluded: 0, verified: [], candidates: [], best: null, identityCandidateIds: [] };
    let runs = 0;
    const routes = () => cardSearchRoutes({ followMs: 60, run: {
        inventory: (async () => ({ data, criteria })) as any,
        graded: async (_search, emit) => { runs++; emit({ type: "started", id: "one" }); await new Promise(resolve => setTimeout(resolve, 300)); return { status: "partial", note: "", evaluation: null }; },
    } });
    let current = routes();
    const app = express().use(express.json()).use("/api/card-search", (req, res, next) => current(req, res, next));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => { server.closeAllConnections(); server.close(); });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, real = globalThis.fetch, bodies: any[] = [];
    Object.assign(globalThis, { document: Object.assign(new EventTarget(), { hidden: false }) });
    t.after(() => { delete (globalThis as any).document; });
    t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        // The app is updated between the two connections, so the new server holds no runs.
        if (bodies.length === 2) current = routes();
        return real(origin + url, init);
    });
    const none = () => {};
    await assert.rejects(streamSearchRun("run/continue", { searchId: id }, { batch: none, phase: none, started: none, reviewed: none, resolved: none, preview: none, sales: none, skipped: none },
        AbortSignal.timeout(8000)), { ended: true });
    assert.equal(bodies.length, 2);
    assert.equal(bodies[1].follow, true);
    assert.equal(runs, 1, "no checks start without a press");
    // A page from before this change sends its place without saying it only follows.
    const old = await real(`${origin}/api/card-search/run/continue`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ searchId: id, from: { run: "gone", after: 3 } }) });
    assert.equal(old.status, 409);
    assert.equal(runs, 1);
});

test("a search that has nothing to say still shows the page its connection is alive", async t => {
    const id = "ad3a2c1d-0e9f-4a8b-8c7d-6e5f4a3b2c1d";
    const criteria = { name: "Charizard", number: "4/102", set: "Base Set", year: 1999, grader: "PSA", grade: "9", minPrice: null, maxPrice: null };
    const data = { searchId: id, query: "Charizard", checkedAt: "2026-11-27T16:00:00Z", shippingDestination: null, totalFound: 0, searched: 0,
        detailChecks: 0, excluded: 0, verified: [], candidates: [], best: null, identityCandidateIds: [] };
    const app = express().use(express.json()).use("/api/card-search", cardSearchRoutes({ pulseMs: 20, run: {
        inventory: (async () => ({ data, criteria })) as any,
        graded: async () => { await new Promise(resolve => setTimeout(resolve, 200)); return { status: "partial", note: "", evaluation: null }; },
    } }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => { server.closeAllConnections(); server.close(); });
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search/run/continue`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ searchId: id }) });
    const lines = (await response.text()).split("\n");
    assert.ok(lines.filter(line => !line).length > 3);
    assert.equal(JSON.parse(lines.filter(Boolean).at(-1)!).type, "outcome");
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

test("asking for the same search again while it works joins it instead of starting another", async t => {
    let started = 0;
    const gate = Promise.withResolvers<void>();
    const owners = new Map<string, string>();
    const app = express().use(express.json()).use((req, res, next) => { res.locals.account = { id: req.get("X-Account") ?? "one" }; next(); }).use(cardSearchRoutes({
        withFinish: async body => body,
        access: { begin: async (_req: unknown, res: any, searchId: string) => { owners.set(searchId, res.locals.account.id); return searchId; },
            allowed: async (res: any, searchId: string) => owners.get(searchId) === res.locals.account.id } as any,
        search: (async (_criteria: unknown, signal: AbortSignal) => { started++; await Promise.race([gate.promise, once(signal, "abort")]); throw new Error("Nothing to show"); }) as any,
    }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => { gate.resolve(); server.closeAllConnections(); server.close(); });
    const post = (body: object, account = "one") => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/run`,
        { method: "POST", headers: { "Content-Type": "application/json", "X-Account": account }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    const card = { name: "Shining Gyarados", set: "Neo Revelation", number: "65/64", grader: "raw", finish: "holo", condition: "any" };
    const id = (response: Response) => response.headers.get("X-Search-Id");
    const [first, second] = await Promise.all([post(card), post({ ...card, preparationId: "fa50dba1-f336-49c6-81d2-6324c83c50b7" })]);
    const third = await post(card);
    assert.ok(id(first));
    assert.deepEqual([id(second), id(third)], [id(first), id(first)]);
    const [filtered, someoneElse] = [await post({ ...card, condition: "near-mint" }), await post(card, "two")];
    assert.equal(new Set([first, filtered, someoneElse].map(id)).size, 3);
    gate.resolve();
    await Promise.all([first, second, third, filtered, someoneElse].map(response => response.text()));
    assert.equal(started, 3);
    // Once it has ended, asking again is a new search.
    const again = await post(card); await again.text();
    assert.notEqual(id(again), id(first));
});

test("repeated search planning shares the server permit across AI and catalog credits", async t => {
    const permit = "fa50dba1-f336-49c6-81d2-6324c83c50b7";
    const prepare = async () => {
        const id = getBudgetContext().searchId;
        assert.ok(id);
        await Promise.resolve();
        assert.equal(getBudgetContext().searchId, id);
        return { input: "Ampharos", criteria: { name: "Ampharos" }, year: null, source: "ai" as const,
            requiresReview: false, catalogStatus: "skipped" as const, choices: [], notes: [id, getProviderContext().searchId ?? "missing"] };
    };
    const app = express().use(express.json()).use("/api/card-search", cardSearchRoutes({ prepare, access: { prepare: async () => permit } as any }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    for (const searchId of ["client-a", "client-b"]) {
        const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search/interpret`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ input: "Ampharos", searchId }),
        });
        assert.equal(response.status, 200);
        const plan = await response.json();
        assert.equal(plan.preparationId, permit);
        assert.deepEqual(plan.notes, [permit, permit]);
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
    const app = express().use(express.json()).use("/api/card-search", cardSearchRoutes({ search: action, details: action, chat: action, prepare: action }));
    app.post("/automation", (_req, res) => res.json({ mode: getProviderContext().browseMode ?? null }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const results = await Promise.all(["", "/details", "/chat", "/interpret"].map(route => fetch(`${base}/api/card-search${route}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ browseMode: "client-controlled-value" }),
    })));
    assert.ok(results.every(response => response.status === 503));
    assert.deepEqual(modes, Array(4).fill("interactive-card-search"));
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

test("card chat requires same-origin headers and never return cached/private failures", async t => {
    let calls = 0;
    const fail = async () => { calls++; throw new Error("secret provider detail"); };
    const app = express().use("/api", localApi).use(express.json()).use("/api/card-search", cardSearchRoutes({ chat: fail }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search`;
    for (const route of ["chat"]) {
        assert.equal((await fetch(`${base}/${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 403);
        const reply = await fetch(`${base}/${route}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" }, body: "{}" });
        assert.equal(reply.status, 503); assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.doesNotMatch(await reply.text(), /secret provider/);
    }
    assert.equal(calls, 1);
});

test("the gallery endpoint stays local, uncached and independent of AI", async t => {
    let details = 0;
    const app = express().use("/api", localApi).use(express.json()).use("/api/card-search", cardSearchRoutes({
        details: async () => { details++; return { id: "fixture", title: "Listing", image: null, url: "https://www.ebay.com/itm/123456789012", images: [],
            price: 20, shipping: 0, total: 20, condition: null, seller: null, checkedAt: "2026-11-27T16:00:00Z", match: "candidate", reasons: [] }; },
    }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search`;
    const denied = await fetch(`${base}/details`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(denied.status, 403);
    const result = await fetch(`${base}/details`, { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" }, body: "{}" });
    assert.equal(result.status, 200); assert.equal(result.headers.get("cache-control"), "no-store");
    assert.equal(details, 1);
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

test("all search routes finish their response when aborted work ignores cancellation", async t => {
    for (const endpoint of ["", "/interpret", "/details"]) await t.test(endpoint || "/", async child => {
        const deadline = new AbortController();
        let announce!: () => void, finish!: (value: any) => void, workFinished = false;
        const started = new Promise<void>(resolve => { announce = resolve; });
        const work = new Promise<any>(resolve => { finish = resolve; });
        const ignoresAbort = async () => { announce(); const result = await work; workFinished = true; return result; };
        const app = express().use(express.json()).use("/api/card-search", cardSearchRoutes({
            shutdownSignal: deadline.signal, search: ignoresAbort, prepare: ignoresAbort, details: ignoresAbort,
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
        spending: async id => { assert.equal(id, searchId); return { settledUsd: 0.1234, heldUsd: 0.01 }; }, ebayCalls: async () => 42 }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const post = (body: unknown) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search/cost`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.deepEqual(await (await post({ searchId })).json(), { searchId, costUsd: 0.1234, pendingUsd: 0.01, ebayCalls: 42 });
    assert.equal((await post({ searchId: "9b3a2c1d-0e9f-4a8b-8c7d-6e5f4a3b2c1d" })).status, 404);
});
