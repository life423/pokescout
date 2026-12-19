import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createSeriesStore } from "../../server/value/series-store.ts";
import { createPriceResearchBudget } from "../../server/pricing/research-budget.ts";
import { seriesCap } from "../../server/value/service.ts";
import { ROOT } from "../../server/lib/paths.ts";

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

test("when PKMNPrices' rows have shifted inside the held days, the longer range waits and is read whole on the next request instead of being left with a gap", async () => {
    const now = Date.parse("2026-12-19T12:00:00Z");
    const removed = new Set<string>();
    const api = fakeSeries(() => now, day => !removed.has(day));
    const store = createSeriesStore({ get: api.get, store: memory(), now: () => now });
    await store.load("k", query(), 30);
    removed.add("2026-12-10"); // a row inside the held days disappears upstream: the offset no longer lines up
    const shown = await store.load("k", query(), 365);
    assert.equal(shown.length, 31, "the held days, as they are");
    assert.equal(api.bought.length, 31 + 30, "only the page whose seam showed the shift");
    const year = await store.load("k", query(), 365);
    const expected = Array.from({ length: 366 }, (_, back) => iso(now - back * DAY)).filter(day => !removed.has(day));
    assert.deepEqual(dates(year).sort(), expected.sort(), "nothing older is skipped, and the removed day is gone");
});

// The fake provider behind the real credit budget: every page reserves against the scope's cap before it is
// sent and completes with what it was charged, as pricing/pkmnprices.ts does.
function budgeted(api: ReturnType<typeof fakeSeries>, directory: string, creditCap: number) {
    const budget = createPriceResearchBudget({ directory }), context = { searchId: randomUUID(), creditCap };
    return async (path: string) => {
        const reservation = await budget.reserve(path, context);
        const body = await api.get(path);
        await reservation.complete(Response.json({}, { headers: { "x-credits-charged": String(body.data.length) } }), body);
        return body;
    };
}
test("a full year (366 rows) and a year grown from 180 days both fit the graph's real credit cap", async t => {
    const directory = await fs.mkdtemp(path.join(isolatedDataDir, "budget-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const now = Date.parse("2026-12-19T12:00:00Z");
    const fresh = fakeSeries(() => now);
    const year = await createSeriesStore({ get: budgeted(fresh, directory, seriesCap(365, 1)), store: memory(), now: () => now }).load("k", query(), 365);
    assert.equal(year.length, 366);
    assert.ok(fresh.paths.every(item => /limit=183/.test(item)), "two even pages, not 365 then 1");
    const grown = fakeSeries(() => now), saved = memory();
    await createSeriesStore({ get: budgeted(grown, directory, seriesCap(180, 1)), store: saved, now: () => now }).load("k", query(), 180);
    const longer = await createSeriesStore({ get: budgeted(grown, directory, seriesCap(365, 1)), store: saved, now: () => now }).load("k", query(), 365);
    assert.equal(longer.length, 366);
    // Unlabeled volume, two rows a day: 732 rows over pages of 366.
    const doubled = fakeSeries(() => now, () => true);
    const twoADay = { ...query(), rowsPerDay: 2, rowKey: (row: Json) => row.date };
    await createSeriesStore({ get: budgeted(doubled, directory, seriesCap(365, 2)), store: memory(), now: () => now }).load("k", twoADay, 365);
});

test("separate processes loading the same series at once buy its rows once", async t => {
    const directory = await fs.mkdtemp(path.join(isolatedDataDir, "processes-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const ledger = path.join(directory, "bought.log");
    const source = `import fs from "node:fs";
        const { createSeriesStore } = await import("./server/value/series-store.ts");
        const DAY = 86400000, now = Date.parse("2026-12-19T12:00:00Z"), iso = t => new Date(t).toISOString().slice(0, 10);
        const get = async path => {
            await new Promise(resolve => setTimeout(resolve, 300));
            const q = new URL(path, "https://x").searchParams, days = Number(q.get("period").replace("d", "")), limit = Number(q.get("limit")), page = Number(q.get("page"));
            const all = Array.from({ length: days + 1 }, (_, back) => ({ date: iso(now - back * DAY) }));
            const data = all.slice((page - 1) * limit, page * limit);
            fs.appendFileSync(process.env.SERIES_LEDGER, data.map(row => row.date + "\\n").join(""));
            return { data, pagination: { total: all.length, total_pages: Math.ceil(all.length / limit) } };
        };
        await new Promise(resolve => setTimeout(resolve, Math.max(0, Number(process.env.SERIES_START) - Date.now())));
        const rows = await createSeriesStore({ get, now: () => now }).load("value-series:test", { path: "/x", params: {}, rowsPerDay: 1, rowKey: row => row.date }, 365);
        console.log(rows.length);`;
    // All three start loading at the same moment (process start-up takes a varying second or two).
    const env = { ...process.env, POKEMON_FLIPPER_DATA_DIR: directory, POKEMON_FLIPPER_STORAGE: "file", SERIES_LEDGER: ledger, SERIES_START: String(Date.now() + 6_000) };
    const children = await Promise.all([0, 1, 2].map(() => promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], { cwd: ROOT, env })));
    assert.deepEqual(children.map(child => child.stdout.trim()), ["366", "366", "366"]);
    const bought = (await fs.readFile(ledger, "utf8")).trim().split("\n");
    assert.equal(bought.length, 366, "one process bought the year; the others read it");
});

test("separate processes loading the same sales buy the page once", async t => {
    const directory = await fs.mkdtemp(path.join(isolatedDataDir, "sales-processes-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const ledger = path.join(directory, "bought.log");
    const source = `import fs from "node:fs";
        const { createSalesStore } = await import("./server/value/sales-store.ts");
        const get = async () => {
            await new Promise(resolve => setTimeout(resolve, 300));
            fs.appendFileSync(process.env.SALES_LEDGER, "page\\n");
            return { data: [{ id: 1, title: "card", price: 50, currency: "USD", sold_at: "2026-12-18T00:00:00Z", ingested_at: "2026-12-18T00:00:00Z", listing_url: "https://www.ebay.com/itm/123456789012" }], pagination: { has_more: false } };
        };
        await new Promise(resolve => setTimeout(resolve, Math.max(0, Number(process.env.SALES_START) - Date.now())));
        const result = await createSalesStore({ get, keep: async () => false }).load({ cardId: 123, variant: null, target: { kind: "raw", condition: "any" } });
        console.log(result.sales.length);`;
    const env = { ...process.env, POKEMON_FLIPPER_DATA_DIR: directory, POKEMON_FLIPPER_STORAGE: "file", SALES_LEDGER: ledger, SALES_START: String(Date.now() + 6_000) };
    const children = await Promise.all([0, 1, 2].map(() => promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], { cwd: ROOT, env })));
    assert.deepEqual(children.map(child => child.stdout.trim()), ["1", "1", "1"]);
    assert.equal((await fs.readFile(ledger, "utf8")).trim(), "page");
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
