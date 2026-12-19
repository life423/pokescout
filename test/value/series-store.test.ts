import "../fixtures/isolated-data.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSeriesStore } from "../../server/value/series-store.ts";

type Json = Record<string, any>;
const DAY = 86_400_000;
const memory = () => { const saved = new Map<string, any>(); return { read: async (key: string) => saved.get(key) ?? null, write: async (key: string, value: any) => { saved.set(key, value); } }; };

// A pretend PKMNPrices series endpoint: one row a day, newest first, honoring period, limit and page, counting rows billed.
function fakeSeries(clock: () => number) {
    let billed = 0;
    const paths: string[] = [];
    const get = async (path: string) => {
        paths.push(path);
        const query = new URL(path, "https://x").searchParams, today = Math.floor(clock() / DAY) * DAY;
        const days = Number(query.get("period")!.replace("d", "")), limit = Number(query.get("limit")), page = Number(query.get("page"));
        const all = Array.from({ length: days }, (_, back) => ({ date: new Date(today - back * DAY).toISOString().slice(0, 10), source: "tcgplayer", avg: 100 + back }));
        const data = all.slice((page - 1) * limit, page * limit);
        billed += data.length;
        return { data, pagination: { page, per_page: limit, total: all.length, total_pages: Math.ceil(all.length / limit) } };
    };
    return { get, paths, billed: () => billed };
}

test("a graph series is bought once: shorter ranges are cut from it, a longer one buys only the older days, a day later only the new days", async () => {
    let now = Date.parse("2026-12-19T12:00:00Z");
    const api = fakeSeries(() => now);
    const store = createSeriesStore({ get: api.get, store: memory(), now: () => now });
    const query = { path: "/cards/1/prices/history", params: { currency: "usd" }, rowsPerDay: 1, rowKey: (row: Json) => row.date };
    const half = await store.load("k", query, 180);
    assert.equal(half.length, 180);
    assert.equal(api.billed(), 180);
    await store.load("k", query, 90);
    await store.load("k", query, 30);
    assert.equal(api.billed(), 180, "shorter ranges are free");
    const year = await store.load("k", query, 365);
    assert.equal(new Set(year.map(row => row.date)).size, 365);
    assert.equal(api.billed(), 365, "only the 185 older days were bought");
    assert.match(api.paths.at(-2)!, /limit=180&page=2/);
    now += DAY;
    const next = await store.load("k", query, 90);
    assert.ok(next.some(row => row.date === "2026-12-20"));
    assert.equal(api.billed(), 367, "a day later: the new day and the one before it");
    await store.load("k", query, 365);
    assert.equal(api.billed(), 367);
});
