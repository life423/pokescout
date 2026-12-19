import "../fixtures/isolated-data.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSeriesStore } from "../../server/value/series-store.ts";

type Json = Record<string, any>;
const DAY = 86_400_000;
const memory = () => { const saved = new Map<string, any>(); return { read: async (key: string) => saved.get(key) ?? null, write: async (key: string, value: any) => { saved.set(key, value); } }; };
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);

// A pretend PKMNPrices series endpoint as it behaves: `Nd` is today and the N days before it, newest first, honoring
// limit and page, with the period's row total. `has(day)` says which days have a row (sparse series skip days);
// `value(day)` what the row holds. It records every row it bills, so a row bought twice shows.
function fakeSeries(clock: () => number, has: (day: string) => boolean = () => true, value: (day: string) => number = () => 1) {
    const bought: string[] = [], paths: string[] = [];
    const get = async (path: string) => {
        paths.push(path);
        await new Promise(resolve => setTimeout(resolve, 1));
        const query = new URL(path, "https://x").searchParams, today = Math.floor(clock() / DAY) * DAY;
        const days = Number(query.get("period")!.replace("d", "")), limit = Number(query.get("limit")), page = Number(query.get("page"));
        const all = Array.from({ length: days + 1 }, (_, back) => iso(today - back * DAY)).filter(has).map(date => ({ date, sales: value(date) }));
        const data = all.slice((page - 1) * limit, page * limit);
        bought.push(...data.map(row => row.date));
        return { data, pagination: { page, per_page: limit, total: all.length, total_pages: Math.ceil(all.length / limit) } };
    };
    return { get, paths, bought, twice: () => bought.filter((day, index) => bought.indexOf(day) !== index) };
}
const query = (provisional = false) => ({ path: "/cards/1/prices/history", params: { currency: "usd" }, rowsPerDay: 1, provisional, rowKey: (row: Json) => row.date });
const dates = (rows: Json[]) => rows.map(row => row.date as string);
const run = (days: number, rows: Json[], today: number) => { const want = Array.from({ length: days + 1 }, (_, back) => iso(today - back * DAY)); return want.every(day => rows.some(row => row.date === day)); };

test("a graph series is bought once: shorter ranges are cut from it, a longer one buys only the older days, later only the new days", async () => {
    let now = Date.parse("2026-12-19T12:00:00Z");
    const api = fakeSeries(() => now);
    const store = createSeriesStore({ get: api.get, store: memory(), now: () => now });
    assert.equal((await store.load("k", query(), 180)).length, 181);
    await store.load("k", query(), 90);
    await store.load("k", query(), 30);
    assert.equal(api.bought.length, 181, "shorter ranges are free");
    const year = await store.load("k", query(), 365);
    assert.ok(run(365, year, now));
    assert.equal(api.bought.length, 367, "only the older days were bought, and the oldest held one again as the check");
    now += 2 * DAY;
    const next = await store.load("k", query(), 90);
    assert.equal(next[0]!.date, "2026-12-21");
    assert.equal(api.bought.length, 369, "two days later: the two new days alone");
    await store.load("k", query(), 365);
    assert.deepEqual(api.twice(), ["2026-06-22"], "only the alignment check: the oldest of the 180 days held");
});

test("a longer range after days without a read: the new days come first, then only the older ones, with nothing skipped or bought twice", async () => {
    let now = Date.parse("2026-12-01T12:00:00Z");
    const api = fakeSeries(() => now);
    const store = createSeriesStore({ get: api.get, store: memory(), now: () => now });
    await store.load("k", query(), 30);
    now += 10 * DAY;
    const longer = await store.load("k", query(), 180);
    assert.ok(run(180, longer, now), "every day of the longer range is held");
    assert.equal(api.twice().length, 1, "only the alignment check");
    assert.equal(api.bought.length, 182);
});

test("a sparse series (days with no sales have no row) lines up and tops up without buying a row twice", async () => {
    let now = Date.parse("2026-12-19T12:00:00Z");
    const api = fakeSeries(() => now, day => Number(day.slice(8, 10)) % 3 === 0);
    const store = createSeriesStore({ get: api.get, store: memory(), now: () => now });
    await store.load("k", query(), 30);
    const year = await store.load("k", query(), 365);
    const expected = Array.from({ length: 366 }, (_, back) => iso(now - back * DAY)).filter(day => Number(day.slice(8, 10)) % 3 === 0);
    assert.deepEqual(dates(year).sort(), expected.sort());
    assert.equal(api.twice().length, 1, String(api.twice()));
    for (let step = 0; step < 4; step++) { now += DAY; await store.load("k", query(), 90); }
    await store.load("k", query(), 365);
    assert.equal(api.twice().length, 1, "top-ups buy nothing twice");
});

test("when the provider's rows have shifted, a longer range is read whole rather than left with a gap", async () => {
    let now = Date.parse("2026-12-19T12:00:00Z");
    const removed = new Set<string>();
    const api = fakeSeries(() => now, day => !removed.has(day));
    const store = createSeriesStore({ get: api.get, store: memory(), now: () => now });
    await store.load("k", query(), 30);
    removed.add("2026-12-10"); // a row inside the held days disappears upstream: the offset no longer lines up
    const year = await store.load("k", query(), 365);
    const expected = Array.from({ length: 366 }, (_, back) => iso(now - back * DAY)).filter(day => !removed.has(day));
    assert.deepEqual(dates(year).sort(), expected.sort(), "nothing older is skipped, and the removed day is gone");
});

test("requests for different ranges of one card at once read it one at a time and buy no row twice", async () => {
    const now = Date.parse("2026-12-19T12:00:00Z");
    const api = fakeSeries(() => now);
    const store = createSeriesStore({ get: api.get, store: memory(), now: () => now });
    const [short, long, mid] = await Promise.all([store.load("k", query(), 30), store.load("k", query(), 365), store.load("k", query(), 90)]);
    assert.ok(run(30, short, now) && run(365, long, now) && run(90, mid, now));
    assert.ok(api.twice().length <= 1, String(api.twice()));
    assert.ok(api.bought.length <= 367, String(api.bought.length));
});

test("a day's sale count still filling is read again the next day; settled days are not", async () => {
    let now = Date.parse("2026-12-19T12:00:00Z");
    let late = 0;
    const api = fakeSeries(() => now, () => true, day => day === "2026-12-19" ? 3 + late : 1);
    const store = createSeriesStore({ get: api.get, store: memory(), now: () => now });
    await store.load("k", query(true), 30);
    late = 2;
    now += 13 * 3_600_000;
    const next = await store.load("k", query(true), 30);
    assert.equal(next.find(row => row.date === "2026-12-19")!.sales, 5, "yesterday's final count");
    assert.deepEqual(api.twice(), ["2026-12-19"], "only the day that was still filling");
});
