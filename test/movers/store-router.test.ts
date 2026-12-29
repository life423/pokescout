import { archivedLists } from "../../server/movers/mixed.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { emptyLists, type MoverRow, type MoversResponse, type MoversSnapshot } from "../../shared/movers/types.ts";
import { createMoversStore, type MoversStore } from "../../server/movers/store.ts";
import { createMoversRouter } from "../../server/movers/router.ts";
import { missingImages, resolveMoverImages, type ImageCacheDocument } from "../../server/movers/images.ts";

const row = (id: number, price: number, changePct: number): MoverRow => ({
    tcgplayerId: String(id), name: "Card " + id, set: "Set", number: "1/100", printing: "Holofoil",
    price, previousPrice: price / (1 + changePct / 100), changePct, changeUsd: price - price / (1 + changePct / 100), sales7d: 5, sales30d: 20,
});
function snapshot(generatedAt = "2026-12-20T13:05:00.000Z"): MoversSnapshot {
    const lists = emptyLists();
    lists["7d-up"] = Array.from({ length: 150 }, (_, i) => row(i + 1, i % 3 === 0 ? 120 : 30, 150 - i));
    lists["24h-down"] = [row(9001, 80, -12)];
    return { version: 1, generatedAt, source: "justtcg", lists, requestsUsed: 84 };
}
const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), "movers-store-"));

test("store round trip keeps the snapshot and returns null before the first run", async () => {
    const dir = await tempDir();
    try {
        const store = createMoversStore(dir);
        assert.equal(await store.load(), null);
        const saved = snapshot();
        await store.save(saved);
        assert.deepEqual(await store.load(), saved);
        // An invalid snapshot is refused and the last good one stays.
        await assert.rejects(store.save({ ...saved, lists: {} } as unknown as MoversSnapshot));
        assert.deepEqual(await store.load(), saved);
        // A damaged file reads as no snapshot rather than crashing the page.
        await fs.writeFile(path.join(dir, "latest.json"), "{not json");
        assert.equal(await store.load(), null);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

async function serve(store: MoversStore, run: (base: string) => Promise<void>) {
    const app = express().use("/api/movers", createMoversRouter({ store, cacheMs: 0 }));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/movers`); }
    finally { await new Promise(resolve => server.close(resolve)); }
}
const memoryStore = (value: MoversSnapshot | null): MoversStore & { loads: number } => {
    const store = { loads: 0, async load() { store.loads++; return value; }, async save() { throw new Error("router must not save"); } };
    return store;
};

test("a special name or conflicting finish cannot inherit the ordinary reviewed scan", async () => {
    const card = { ...row(1, 300, 5), name: "Charizard", set: "Base Set", number: "004/102", condition: "LP" as const };
    const mismatches = [{ name: "Charizard (Cosmos Holo)" }, { printing: "Cosmos Holofoil" }, { printing: "Reverse Holofoil" },
        { printing: "Normal" }, { number: "4/100" }, { name: "Charizard (5)" }];
    const saved = { ...snapshot(), conditionLists: { LP: { ...emptyLists(), "7d-up": [card, ...mismatches.map(change => ({ ...card, ...change }))] } } };
    await serve(memoryStore(saved), async base => {
        const { rows } = await (await fetch(base + "?condition=LP")).json() as MoversResponse;
        assert.equal(rows.length, 1 + mismatches.length);
        assert.match(rows[0]!.imageUrl!, /^https:/);
        assert.deepEqual(rows.slice(1).map(r => r.imageUrl), mismatches.map(() => undefined));
    });
});

test("all-conditions rows get a reviewed scan and never cause a price lookup or an AI check", async t => {
    // A reviewed scan exists for this printing; the other two rows have none.
    const charizard = { ...row(1, 300, 5), name: "Charizard", set: "Base Set", number: "004/102" };
    const saved = { ...snapshot(), lists: { ...emptyLists(), "7d-up": [{ ...row(2, 30, 4), imageUrl: "https://images.pkmnprices.com/cards/0000000000000002.webp" }] },
        mixedLists: { ...emptyLists(), "7d-up": [charizard, row(3, 40, 3)] } };
    const paid = async (): Promise<never> => { assert.fail("a PKMNPrices lookup or AI check ran"); };
    assert.equal(missingImages(saved), false, "no fill starts for rows only in the all-conditions lists");
    const cache = { async load(): Promise<ImageCacheDocument> { return { version: 1, entries: {} }; }, async save() {} };
    // Any request beyond this test's own server would be a provider call.
    const real = globalThis.fetch;
    t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) =>
        String(input).startsWith("http://127.0.0.1:") ? real(input, init) : paid());
    await serve(memoryStore(saved), async base => {
        const body = await (await fetch(base + "?condition=all")).json() as MoversResponse;
        assert.match(body.rows[0]!.imageUrl!, /^https:/);
        assert.equal(body.rows[1]!.imageUrl, undefined, "no reviewed scan stays blank");
    });
    const filled = await resolveMoverImages(saved, { cache, lookup: async id => id === "2" ? saved.lists["7d-up"][0]!.imageUrl! : paid(), label: paid });
    assert.deepEqual(filled.snapshot.mixedLists, saved.mixedLists);
});

test("router serves rows from the saved snapshot", async () => {
    const store = memoryStore(snapshot());
    await serve(store, async base => {
        const first = await (await fetch(base + "?window=7d&direction=up")).json() as MoversResponse;
        assert.equal(first.status, "ready");
        assert.equal(first.generatedAt, "2026-12-20T13:05:00.000Z");
        assert.equal(first.rows.length, 50, "50 by default");
        assert.equal(first.rows[0]!.changePct, 150);

        const hundred = await (await fetch(base + "?window=7d&direction=up&limit=100")).json() as MoversResponse;
        assert.equal(hundred.rows.length, 100);

        const floor = await (await fetch(base + "?window=7d&direction=up&limit=100&min_price=100")).json() as MoversResponse;
        assert.equal(floor.minPrice, 100);
        assert.equal(floor.rows.length, 50);
        assert.ok(floor.rows.every(r => r.price >= 100));

        const down = await (await fetch(base + "?window=24h&direction=down")).json() as MoversResponse;
        assert.deepEqual(down.rows.map(r => r.tcgplayerId), ["9001"]);

        const odd = await (await fetch(base + "?window=1y&direction=sideways&limit=9999&min_price=1")).json() as MoversResponse;
        assert.equal(odd.window, "7d");
        assert.equal(odd.direction, "up");
        assert.equal(odd.minPrice, 20);
        assert.equal(odd.rows.length, 50);
    });
});

test("router answers pending with no rows before the first snapshot", async () => {
    await serve(memoryStore(null), async base => {
        const response = await fetch(base + "?window=30d&direction=down");
        assert.equal(response.status, 200);
        const body = await response.json() as MoversResponse;
        assert.deepEqual(body, { status: "pending", generatedAt: null, window: "30d", direction: "down", minPrice: 20, rows: [] });
    });
});

test("router reports unavailable storage without details", async () => {
    const broken: MoversStore = { async load() { throw new Error("SQL login failed for secret-host"); }, async save() {} };
    await serve(broken, async base => {
        const response = await fetch(base);
        assert.equal(response.status, 503);
        assert.doesNotMatch(await response.text(), /secret-host/);
    });
});

test("router caches the snapshot between requests", async () => {
    let now = 0;
    const store = memoryStore(snapshot());
    const app = express().use("/m", createMoversRouter({ store, cacheMs: 60_000, now: () => now }));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    try {
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/m`;
        await fetch(base); await fetch(base);
        assert.equal(store.loads, 1);
        now = 61_000;
        await fetch(base);
        assert.equal(store.loads, 2);
    } finally { await new Promise(resolve => server.close(resolve)); }
});
test("condition routes never substitute NM for missing or unknown conditions", async () => {
    const saved = snapshot();
    const lp = emptyLists();
    lp["7d-up"] = [{ ...row(99, 60, 10), condition: "LP" }];
    saved.conditionLists = { LP: lp };
    await serve(memoryStore(saved), async base => {
        const read = async suffix => (await fetch(base + "?window=7d&direction=up" + suffix)).json();
        assert.deepEqual((await read("&condition=LP")).rows, lp["7d-up"]);
        assert.equal((await read("&condition=LP&min_price=100")).rows.length, 0);
        const missing = await read("&condition=HP");
        assert.equal(missing.status, "pending");
        assert.equal(missing.conditionUnavailable, true);
        assert.deepEqual(missing.rows, []);
        assert.equal((await read("&condition=LP&min_price=100")).conditionUnavailable, undefined);
        assert.deepEqual((await read("&condition=NM")).rows, (await read("")).rows);
        assert.equal((await fetch(base + "?condition=bad")).status, 400);
    });
});
test("legacy 24h conditions require the same day pair, printing and condition", async () => {
    const saved = snapshot();
    const archive = { load: async day => ({ day, rows: [
        ["1", "Holofoil", "Lightly Played", day === "2026-12-20" ? 55 : 50, 8, 50, 30, 50, 40, 60],
        ["1", "Normal", "Lightly Played", 100, 8, 90, 30, 90, 80, 110],
        ...(day === "2026-12-20" ? [["1", "Holofoil", "Damaged", 30, 8, 30, 30, 30, 25, 35]] : []),
    ] }) };
    const lists = await archivedLists(saved, archive);
    assert.deepEqual(lists.LP["24h-up"].map(row => [row.tcgplayerId, row.printing, row.price, row.changePct]), [["1", "Holofoil", 55, 10]]);
    assert.equal(lists.DMG["24h-down"].length, 0);
    assert.equal(lists.LP["7d-up"].length, 0);
    assert.equal(await archivedLists(saved, { load: async () => null }), undefined);
});
