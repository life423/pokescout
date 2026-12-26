import { createSearchAudit } from "../../server/db/search-audit.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { auctionsRouter, parseAuctionRequest } from "../../server/auctions/router.ts";
import type { SearchAccess } from "../../server/accounts/search-access.ts";
import type { AuctionEvent, AuctionRequest } from "../../shared/auctions/types.ts";

const criteria = { name: "Dark Charizard", number: "4/82", set: "Team Rocket" };

test("auction requests default to the 10-hour window and drop malformed ids", () => {
    const parsed = parseAuctionRequest({ criteria, windowHours: 0, catalogId: "pkmnprices-12927", preparationId: "not-a-uuid" });
    assert.equal(parsed.windowHours, 10);
    assert.equal(parsed.catalogId, "pkmnprices-12927");
    assert.equal(parsed.preparationId, undefined);
    assert.equal(parseAuctionRequest({ criteria, windowHours: 12, catalogId: "<script>" }).windowHours, 12);
    assert.equal(parseAuctionRequest({ criteria, catalogId: "<script>" }).catalogId, null);
    for (const windowHours of [1, 7, 36, 240]) assert.equal(parseAuctionRequest({ criteria, windowHours }).windowHours, windowHours);
    for (const windowHours of [-1, 241, 7.5, "36", null, Infinity]) assert.equal(parseAuctionRequest({ criteria, windowHours }).windowHours, 10);
});

async function serve(options: Parameters<typeof auctionsRouter>[0]) {
    const app = express();
    app.use(express.json());
    app.use("/api/auctions", auctionsRouter(options));
    const server = app.listen(0);
    await new Promise(resolve => server.once("listening", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auctions/run`;
    const post = (body: unknown) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { post, close: () => new Promise(resolve => server.close(resolve)) };
}

test("bad search details get a 400 and never start a search", async () => {
    let started = false;
    const { post, close } = await serve({ find: async () => { started = true; } });
    try {
        const response = await post({ criteria: { name: "" } });
        assert.equal(response.status, 400);
        assert.equal((await response.json()).code, "INPUT");
        assert.equal(started, false);
    } finally { await close(); }
});

test("a search the allowance refuses is answered like Find and not run", async () => {
    let started = false;
    const access = { begin: async () => ({ status: 402, body: { error: "No searches left.", code: "NO_SEARCHES_LEFT" } }) } as unknown as SearchAccess;
    const { post, close } = await serve({ access, find: async () => { started = true; } });
    try {
        const response = await post({ criteria });
        assert.equal(response.status, 402);
        assert.equal((await response.json()).code, "NO_SEARCHES_LEFT");
        assert.equal(started, false);
    } finally { await close(); }
});

test("an admitted search streams its events as NDJSON under the admitted search id", async () => {
    let seen: { request: AuctionRequest; searchId: string } | null = null;
    const access = { begin: async () => "11111111-2222-4333-8444-555555555555" } as unknown as SearchAccess;
    const find = async (request: AuctionRequest, searchId: string, emit: (event: AuctionEvent) => void) => {
        seen = { request, searchId };
        emit({ type: "started", searchId, found: 0, at: new Date().toISOString() });
        emit({ type: "done", shown: 0, checked: 0, nextEndTime: null, stopped: null });
    };
    const { post, close } = await serve({ access, find });
    try {
        const response = await post({ criteria, windowHours: 12 });
        assert.equal(response.status, 200);
        assert.match(response.headers.get("content-type") ?? "", /application\/x-ndjson/);
        const events = (await response.text()).trim().split("\n").map(line => JSON.parse(line));
        assert.deepEqual(events.map(event => event.type), ["started", "done"]);
        assert.equal(seen!.searchId, "11111111-2222-4333-8444-555555555555");
        assert.equal(seen!.request.windowHours, 12);
    } finally { await close(); }
});

test("a failed search ends the stream with a plain error, not a stack", async () => {
    const find = async () => { throw new Error("boom at /home/secret/path"); };
    const { post, close } = await serve({ find });
    const log = console.error; console.error = () => {};
    try {
        const response = await post({ criteria });
        const events = (await response.text()).trim().split("\n").map(line => JSON.parse(line));
        assert.equal(events.at(-1).type, "error");
        assert.doesNotMatch(events.at(-1).message, /boom|secret/);
    } finally { console.error = log; await close(); }
});

test("auction diagnostics record only aggregate outcomes under the admitted ID without awaiting SQL", async () => {
    const id = "11111111-2222-4333-8444-555555555555";
    const access = { begin: async () => id } as unknown as SearchAccess;
    for (const mode of ["empty", "limited", "error", "cancelled"]) {
        const rows = [];
        const shutdown = new AbortController();
        const { post, close } = await serve({ access, shutdownSignal: shutdown.signal,
            audit: createSearchAudit(async () => ({ ebayCalls: 0, costUsd: null, pendingUsd: null }),
                project => { rows.push(...project()); }),
            find: async (_, __, emit) => {
                if (mode === "cancelled") { shutdown.abort(); throw new DOMException(); }
                if (mode === "error") { emit({ type: "error", message: "private" }); return; }
                const shown = Number(mode === "limited");
                if (shown) emit({ type: "auction", auction: { title: "private" } });
                emit({ type: "done", shown, checked: shown, stopped: shown ? "spending-limit" : null, nextEndTime: null });
            } });
        try {
            await (await post({ criteria })).text();
            assert.equal(rows.length, 1);
            const [{ search, data }] = rows;
            assert.equal(search, id);
            assert.equal(data.status, ({ empty: "complete", cancelled: "stopped" })[mode] ?? mode);
            assert.deepEqual([data.picks, data.shown, data.costUsd, data.ebayCalls], [0, Number(mode === "limited"), null, 0]);
            assert.doesNotMatch(JSON.stringify(rows), /private|Charizard/);
        } finally { await close(); }
    }
});

test("auction response finishes while the diagnostic read sleeps and survives its failure", { timeout: 5000 }, async () => {
    const pending = Promise.withResolvers<void>();
    let started = false;
    const { post, close } = await serve({
        audit: async () => { started = true; await pending.promise; },
        find: async (_, __, emit) => emit({ type: "done", shown: 0, checked: 0, nextEndTime: null, stopped: null }),
    });
    try {
        const response = await post({ criteria });
        assert.equal(JSON.parse(await response.text()).type, "done");
        assert.equal(started, true);
    } finally {
        pending.reject(Error("offline"));
        await close();
    }
});

test("auction snapshots separate open holds from zero settled cost and flag early exits", async () => {
    const rows = [];
    let pendingUsd = 0.02;
    const audit = createSearchAudit(async () => ({ costUsd: 0, pendingUsd, ebayCalls: 1 }), project => rows.push(...project()));
    const run = { kind: "auction", searchId: "a", shown: 0, status: "complete" };
    await audit({ ...run, startedAt: 1 });
    pendingUsd = 0;
    await audit({ ...run, startedAt: 2, status: "error" });
    await audit({ ...run, startedAt: 3 });
    assert.deepEqual(rows.map(({ data }) => [data.costUsd, data.pendingUsd, data.usageProvisional]),
        [[0, 0.02, true], [0, 0, true], [0, 0, false]]);
});

test("the listings to leave out are eBay listing IDs only, and a bounded number of them", () => {
    const criteria = { name: "Charizard" };
    assert.equal(parseAuctionRequest({ criteria }).skip, undefined);
    assert.equal(parseAuctionRequest({ criteria, skip: "v1|1|0" }).skip, undefined);
    assert.deepEqual(parseAuctionRequest({ criteria, skip: ["v1|123|0", 5, null, "../x", "v1|1|0 OR 1"] }).skip, ["v1|123|0"]);
    assert.equal(parseAuctionRequest({ criteria, skip: Array.from({ length: 1500 }, (_, i) => `v1|${i}|0`) }).skip!.length, 1000);
});
