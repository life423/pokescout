import { test } from "node:test";
import { MIN_POPULAR_PRICE, type PopularCard } from "../../server/movers/popular.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { emptyLists, type MoversSnapshot } from "../../shared/movers/types.ts";
import type { MoversStore } from "../../server/movers/store.ts";
import type { PriceHistory } from "../../server/movers/history.ts";
import { centralDay, centralHour, moversKey, runHourFromEnv, runMoversScan, startMoversSchedule, type RunResult } from "../../server/movers/schedule.ts";

const quiet = { info() {}, warn() {} };
const okRun: RunResult = { saved: true, stop: "done", requestsUsed: 3, cards: 36 };
function memoryStore(initial: MoversSnapshot | null = null) {
    const store = { value: initial, saves: 0,
        async load() { return store.value; },
        async save(snapshot: MoversSnapshot) { store.saves++; store.value = snapshot; } };
    return store satisfies MoversStore;
}
const snap = (generatedAt: string): MoversSnapshot => ({ version: 1, generatedAt, source: "justtcg", lists: emptyLists(), requestsUsed: 1 });
// 2026-12-20 is CST (UTC-6): 13:30Z is 7:30 AM in Chicago.
const at = (iso: string) => () => new Date(iso);

test("Central time helpers and run hour default", () => {
    assert.equal(centralDay(new Date("2026-12-21T03:00:00Z")), "2026-12-20");
    assert.equal(centralHour(new Date("2026-12-20T13:30:00Z")), 7);
    assert.equal(centralHour(new Date("2026-07-01T12:30:00Z")), 7, "CDT in summer");
    assert.equal(runHourFromEnv(undefined), 7);
    assert.equal(runHourFromEnv("0"), 0);
    assert.equal(runHourFromEnv("25"), 7);
});

test("does nothing unless MOVERS_ENABLED=true", async () => {
    let runs = 0;
    for (const env of [{}, { MOVERS_ENABLED: "1" }, { MOVERS_ENABLED: "false" }]) {
        const schedule = startMoversSchedule({ env, store: memoryStore(), now: at("2026-12-20T15:00:00Z"), run: async () => { runs++; return okRun; }, log: quiet });
        await schedule.check();
        schedule.stop();
    }
    assert.equal(runs, 0);
});

test("waits for the run hour, then runs once a day", async () => {
    let runs = 0;
    let now = new Date("2026-12-20T12:59:00Z"); // 6:59 AM CT
    const schedule = startMoversSchedule({ env: { MOVERS_ENABLED: "true" }, store: memoryStore(snap("2026-12-19T13:02:00Z")), now: () => now, run: async () => { runs++; return { ...okRun, saved: false, stop: "error" }; }, log: quiet });
    try {
        await schedule.check();
        assert.equal(runs, 0, "before 7 AM CT");
        now = new Date("2026-12-20T13:01:00Z");
        await schedule.check();
        assert.equal(runs, 1);
        now = new Date("2026-12-20T20:00:00Z");
        await schedule.check();
        assert.equal(runs, 1, "a failed run is not retried the same day");
        now = new Date("2026-12-21T13:05:00Z");
        await schedule.check();
        assert.equal(runs, 2, "next day runs again");
    } finally { schedule.stop(); }
});

test("respects MOVERS_RUN_HOUR_CT", async () => {
    let runs = 0;
    const env = { MOVERS_ENABLED: "true", MOVERS_RUN_HOUR_CT: "9" };
    const early = startMoversSchedule({ env, store: memoryStore(snap("2026-12-19T15:02:00Z")), now: at("2026-12-20T14:30:00Z"), run: async () => { runs++; return okRun; }, log: quiet });
    await early.check(); early.stop();
    assert.equal(runs, 0, "8:30 AM CT is before 9");
    const late = startMoversSchedule({ env, store: memoryStore(snap("2026-12-19T15:02:00Z")), now: at("2026-12-20T15:30:00Z"), run: async () => { runs++; return okRun; }, log: quiet });
    await late.check(); late.stop();
    assert.equal(runs, 1);
});

test("a failed snapshot read waits for the next check without scanning", async () => {
    const store = memoryStore(snap("2026-12-20T13:02:00Z"));
    let reads = 0, runs = 0;
    store.load = async () => {
        if (++reads === 1) throw new Error("snapshot temporarily unavailable");
        return store.value;
    };
    const warnings: string[] = [];
    const schedule = startMoversSchedule({
        env: { MOVERS_ENABLED: "true" }, store, now: at("2026-12-20T18:00:00Z"),
        run: async () => { runs++; return okRun; },
        log: { ...quiet, warn: (...args) => warnings.push(args.join(" ")) },
    });
    try {
        await schedule.check();
        assert.equal(runs, 0);
        assert.equal(reads, 1);
        assert.match(warnings.join(" "), /snapshot temporarily unavailable/);
        await schedule.check();
        assert.ok(reads >= 2, "retry the snapshot read even after the daily run hour");
        assert.equal(runs, 0);
    } finally { schedule.stop(); }
});

test("skips when today's snapshot already exists", async () => {
    let runs = 0;
    const run = async () => { runs++; return okRun; };
    const today = startMoversSchedule({ env: { MOVERS_ENABLED: "true" }, store: memoryStore(snap("2026-12-20T13:02:00Z")), now: at("2026-12-20T18:00:00Z"), run, log: quiet });
    await today.check(); today.stop();
    assert.equal(runs, 0);
    const yesterday = startMoversSchedule({ env: { MOVERS_ENABLED: "true" }, store: memoryStore(snap("2026-12-19T13:02:00Z")), now: at("2026-12-20T18:00:00Z"), run, log: quiet });
    await yesterday.check(); yesterday.stop();
    assert.equal(runs, 1);
});

test("a run saves only a complete scan and keeps the last good snapshot otherwise", async t => {
    const pages = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures/justtcg-pages.json"), "utf8")) as unknown[];
    const pageFetch = (async (input: string | URL | Request) => {
        const cursor = new URL(String(input)).searchParams.get("cursor");
        return new Response(JSON.stringify(cursor === null ? pages[0] : cursor === "page-2" ? pages[1] : pages[2]), { status: 200 });
    }) as typeof fetch;
    const store = memoryStore();
    let kept: PriceHistory = { version: 1, days: ["2026-12-19"], prices: {} };
    const history = { async load() { return kept; }, async save(value: PriceHistory) { kept = value; } };
    let busiest: readonly PopularCard[] = [];
    const popular = { async load() { return []; }, async save(cards: readonly PopularCard[]) { busiest = cards; } };
    const archived: string[] = [], databaseDays: (string | undefined)[] = [];
    const archive = { async load() { return null; }, async save(day: string) { archived.push(day); return { rows: 0, bytes: 0 }; } };
    const done = await runMoversScan({ store, key: "test-key", fetch: pageFetch, sleep: async () => {}, now: at("2026-12-20T13:04:00Z"), history, popular, archive, keep: async day => { assert.ok(store.value, "after the lists are saved"); databaseDays.push(day); } });
    assert.deepEqual(archived, ["2026-12-20"], "the whole scan is kept, under its Central-time day");
    assert.deepEqual(databaseDays, ["2026-12-20"], "and goes in the database too");
    const errors = t.mock.method(console, "error", () => {}), full = memoryStore();
    const unkept = await runMoversScan({ store: full, key: "test-key", fetch: pageFetch, sleep: async () => {}, now: at("2026-12-20T13:04:00Z"), history, popular, archive: { ...archive, async save() { throw new Error("disk full"); } } });
    assert.ok(unkept.saved && full.saves > 0, "the lists are saved without the archive");
    assert.deepEqual(errors.mock.calls.map(call => call.arguments), [["movers-archive failed", { day: "2026-12-20", error: "disk full" }]], "and the log says so");
    assert.equal(done.saved, true);
    // Flip searches start from the busiest cards of the same scan.
    assert.ok(busiest.length > 0);
    assert.ok(busiest.every((card, index) => card.price >= MIN_POPULAR_PRICE && card.sales30d <= (busiest[index - 1]?.sales30d ?? Infinity)));
    // Today's prices are kept for the details chart, and every row carries its 31-day line ending today.
    assert.deepEqual(kept.days, ["2026-12-19", "2026-12-20"]);
    const row = Object.values(store.value!.lists).flat()[0]!;
    assert.equal(row.history?.start, "2026-11-20");
    assert.equal(row.history?.prices.length, 31);
    assert.equal(row.history?.prices.at(-1), row.price);
    assert.equal(kept.prices[`${row.tcgplayerId}|${row.printing.toLowerCase()}`]?.at(-1), row.price);
    assert.equal(store.value?.generatedAt, "2026-12-20T13:04:00.000Z");
    assert.equal(store.value?.requestsUsed, 3);
    assert.equal(store.value?.market?.day, "2026-12-20", "the whole scan's moves are saved with the lists");
    assert.ok(Object.values(store.value!.lists).some(list => list.length > 0));

    const good = store.value;
    const limited = (async () => new Response("{}", { status: 429 })) as typeof fetch;
    const failed = await runMoversScan({ store, key: "test-key", fetch: limited, sleep: async () => {}, archive });
    assert.equal(archived.length, 1, "an unfinished scan isn't kept");
    assert.equal(failed.saved, false);
    assert.equal(failed.stop, "rate-limit");
    assert.equal(store.saves, 1);
    assert.equal(store.value, good);
});

test("a thrown run is logged without crashing and keeps the snapshot", async () => {
    const warnings: string[] = [];
    const store = memoryStore(snap("2026-12-19T13:00:00Z"));
    const schedule = startMoversSchedule({ env: { MOVERS_ENABLED: "true" }, store, now: at("2026-12-20T14:00:00Z"),
        run: async () => { throw new Error("JUSTTCG_API_KEY is not set."); }, log: { info() {}, warn: (...args: unknown[]) => { warnings.push(args.join(" ")); } } });
    await schedule.check(); schedule.stop();
    assert.equal(store.value?.generatedAt, "2026-12-19T13:00:00Z");
    assert.match(warnings.join("\n"), /keeping the last snapshot/);
});

test("the movers key prefers MOVERS_JUSTTCG_API_KEY and falls back to JUSTTCG_API_KEY", () => {
    assert.equal(moversKey({ MOVERS_JUSTTCG_API_KEY: "movers", JUSTTCG_API_KEY: "shared" }), "movers");
    assert.equal(moversKey({ MOVERS_JUSTTCG_API_KEY: " ", JUSTTCG_API_KEY: "shared" }), "shared");
    assert.equal(moversKey({}), undefined);
});

test("first boot with no snapshot scans right away, even before the run hour, and only once", async () => {
    let runs = 0;
    const store = memoryStore();
    let now = new Date("2026-12-20T09:00:00Z"); // 3 AM CT
    const schedule = startMoversSchedule({ env: { MOVERS_ENABLED: "true" }, store, now: () => now,
        run: async () => { runs++; await store.save(snap(now.toISOString())); return okRun; }, log: quiet });
    try {
        await schedule.check();
        assert.equal(runs, 1);
        now = new Date("2026-12-20T13:30:00Z"); // 7:30 AM CT, today's snapshot exists
        await schedule.check();
        assert.equal(runs, 1);
        now = new Date("2026-12-21T09:00:00Z"); // next day, before 7 AM: wait for the run hour
        await schedule.check();
        assert.equal(runs, 1);
        now = new Date("2026-12-21T13:30:00Z");
        await schedule.check();
        assert.equal(runs, 2);
    } finally { schedule.stop(); }
});
