import { savedCondition } from "../../client/src/components/movers/settings.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { fetchMovers } from "../../client/src/components/movers/api.ts";
import { localApi } from "../../server/lib/local-api.ts";
import { createMoversRouter } from "../../server/movers/router.ts";
import type { MoversStore } from "../../server/movers/store.ts";

const empty: MoversStore = { async load() { return null; }, async save() {} };

// The live bug: a bare fetch without the app's marker header was refused by the /api guard.
test("the movers client goes through the guarded /api path like the rest of the app", async () => {
    const app = express().use("/api", localApi).use("/api/movers", createMoversRouter({ store: empty, cacheMs: 0 }));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const base = `http://localhost:${(server.address() as AddressInfo).port}`;
    const realFetch = globalThis.fetch;
    try {
        const bare = await realFetch(base + "/api/movers?window=7d&direction=up");
        assert.equal(bare.status, 403, "the guard refuses a request without the marker header");

        const seen: Headers[] = [];
        globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
            seen.push(new Headers(init?.headers));
            return realFetch(new URL(String(input), base), init);
        }) as typeof fetch;
        const body = await fetchMovers({ window: "30d", direction: "down", minPrice: 50 });
        assert.equal(seen[0]?.get("x-pokemon-flipper"), "1");
        assert.deepEqual(body, { status: "pending", generatedAt: null, window: "30d", direction: "down", minPrice: 50, rows: [] });
    } finally {
        globalThis.fetch = realFetch;
        await new Promise(resolve => server.close(resolve));
    }
});
test("All conditions by default, with explicit legacy and new preferences preserved", () => {
    assert.equal(savedCondition(), "all");
    assert.equal(savedCondition({ allConditions: false }), "NM");
    assert.equal(savedCondition({ allConditions: true }), "all");
    assert.equal(savedCondition({ condition: "DMG", allConditions: true }), "DMG");
});
