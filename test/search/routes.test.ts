import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { cardSearchRoutes } from "../../server/search/routes.ts";
import { parseCardSearch, SearchInputError } from "../../server/search/card-search.ts";
import { EbayBudgetError } from "../../server/ebay/daily-budget.ts";
import { StorageUnavailableError } from "../../server/storage/config.ts";
import { localApi } from "../../server/lib/local-api.ts";
import { AiSpendingError } from "../../server/ai/spending.ts";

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
