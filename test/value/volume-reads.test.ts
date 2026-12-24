import "../fixtures/isolated-data.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { rollingMedian, WINDOW_SALES } from "../../client/src/components/value/sale-line.ts";
import { loadVolume, VOLUME_PERIODS } from "../../server/value/market-data.ts";
import { createSeriesStore } from "../../server/value/series-store.ts";
import { worstCaseCredits } from "../../server/pricing/research-budget.ts";
import { volumeCap } from "../../server/value/service.ts";
import type { DailyVolume } from "../../shared/market-value.ts";

const DAY = 86_400_000;
const daysAgo = (back: number, from = Date.now()) => new Date(from - back * DAY).toISOString().slice(0, 10);
/** The days read for each chart before a busy card's read was cut to a two-week lead-in. */
const BEFORE = { 30: 90, 90: 180, 180: 365, 365: 365 } as const;

/** A card whose day `back` sold `sales(back)` copies, as PKMNPrices sends it. Days with no sales have no row. */
function card(sales: (back: number) => number, variants = 1) {
    const bought: string[] = [];
    let reserved = 0, peak = 0;
    const rows = Array.from({ length: 366 }, (_, back) => back).flatMap(back => sales(back) > 0 ? Array.from({ length: variants }, (_, index) =>
        ({ date: daysAgo(back), currency: "USD", variant: index ? null : "Holofoil", graded: false, sales: sales(back), median: 20 + (back * 7919 + index) % 13 })) : []);
    const get = async (path: string) => {
        const query = new URL(path, "https://x").searchParams, limit = Number(query.get("limit")), page = Number(query.get("page")), from = daysAgo(Number(query.get("period")!.replace("d", "")));
        const all = rows.filter(row => row.date >= from), data = all.slice((page - 1) * limit, page * limit);
        peak = Math.max(peak, reserved + worstCaseCredits(path)); reserved += data.length;
        bought.push(...data.map(row => `${row.date} ${row.variant}`));
        return { data, pagination: { page, per_page: limit, total: all.length, total_pages: Math.ceil(all.length / limit) } };
    };
    const saved = new Map<string, any>();
    return { bought, peak: () => peak, rows, series: createSeriesStore({ get, store: { read: async key => saved.get(key) ?? null, write: async (key, value) => { saved.set(key, value); } } }) };
}
/** What the chart draws from the counts: its line, the day it starts on and the two-week counts it compares. */
function drawn(days: DailyVolume[], range: number, today: string) {
    const start = daysAgo(range, Date.parse(today)), sold = days.filter(day => day.sales > 0);
    let running = 0;
    const first = sold.find(day => (running += day.sales) >= WINDOW_SALES)?.date ?? sold[0]?.date, from = [start, first].filter(day => !!day).sort().at(-1)!;
    const fortnight = (day: string) => sold.filter(item => item.date <= day && item.date > daysAgo(14, Date.parse(day))).reduce((sum, item) => sum + item.sales, 0);
    const line = rollingMedian(sold.flatMap(day => day.median ? [{ date: day.date, price: day.median, count: day.sales }] : []), from, today).line;
    return { from, line, fortnights: [...line.map(point => fortnight(point.date)), ...Array.from({ length: 30 }, (_, back) => fortnight(daysAgo(back, Date.parse(today))))] };
}

const CARDS: Record<string, (back: number) => number> = {
    busy: () => 6, steady: back => back % 2, "two a week": back => Number(back % 4 === 0), quiet: back => Number(back % 17 === 3), "nearly dead": back => Number(back % 61 === 5),
    "busy, then a lull": back => back < 40 ? Number(back % 15 === 0) : 4, "just started selling": back => back < 50 ? 3 : 0, "never sells": () => 0,
};
test("a chart draws the same lines from the shorter read, for busy and quiet cards at every range", async () => {
    for (const [name, sales] of Object.entries(CARDS)) for (const range of VOLUME_PERIODS) for (const variants of [1, 2]) {
        const { rows, series, peak } = card(sales, variants), days = await loadVolume(1, "Holofoil", false, range, series, variants === 2);
        const whole = await loadVolume(1, "Holofoil", false, 365, card(sales, variants).series, variants === 2);
        assert.ok(rows.length || !days.length);
        // The reader's own day can still be yesterday, by the server's clock.
        for (const today of [daysAgo(0), daysAgo(1)])
            assert.deepEqual(drawn(days, range, today), drawn(whole.filter(day => day.date >= daysAgo(BEFORE[range])), range, today), `${name}, ${range} days, ${variants} variants`);
        assert.ok(peak() + 1 <= volumeCap(range), `${name}, ${range} days: fits its credit cap`);
    }
});
test("a busy card buys the days shown and a two-week lead-in, and a longer range buys only what's older", async () => {
    const { bought, series } = card(() => 5, 2);
    await loadVolume(1, "Holofoil", false, 90, series, true);
    assert.equal(bought.length, 2 * 106, "it was 2 x 181");
    await loadVolume(1, "Holofoil", false, 30, series, true);
    assert.equal(bought.length, 2 * 106, "a shorter range is free");
    await loadVolume(1, "Holofoil", false, 180, series, true);
    assert.ok(bought.length <= 2 * 196 + 2, "the older days and the row that lines them up");
});
