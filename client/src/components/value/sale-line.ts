import { WINDOW_SALES, WINDOWS_DAYS } from "../../../../shared/sale-window.ts";
import type { DailyPrice } from "../../../../shared/market-value.ts";

const DAY_MS = 86_400_000;
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

// The eBay line: each day's median of the prices in the window up to it (a day's median counting by its sales).
// Each day's window is the shortest of 14, 30, 60 or 90 days that holds 10 sales, so a quiet stretch doesn't swing on one sale. Sales from before the
// range are read too, so the first day already has a full window. Where the card's history is younger than the window, the median is
// of every sale so far. A quiet stretch keeps the last median once the first sale is available.
export { WINDOW_SALES };
/** `window` is absent when the price is worked out the way the value is, from every counted sale up to that day, and when
 * 90 days hold too few sales, so the price rests on the `latest` ones instead. */
export interface LinePoint extends DailyPrice { count: number; window?: number; latest?: true }
export function rollingMedian(items: { date: string; price: number; count: number }[], start: string, today: string) {
    const recent = items.filter(item => item.date <= today && item.date >= isoDay(Date.parse(start) - 90 * DAY_MS));
    const line: LinePoint[] = [];
    for (let time = Date.parse(start); time <= Date.parse(today); time += DAY_MS) {
        const day = isoDay(time);
        const within = (days: number) => recent.filter(item => item.date >= isoDay(time - (days - 1) * DAY_MS) && item.date <= day);
        const total = (items: typeof recent) => items.reduce((sum, item) => sum + item.count, 0);
        const window = WINDOWS_DAYS.find(days => total(within(days)) >= WINDOW_SALES) ?? WINDOWS_DAYS.at(-1)!;
        const inside = within(window), count = total(inside);
        // As older sales pass out of 90 days, the one or two after them must not become the whole price: keep the last ten.
        const last = count && count < WINDOW_SALES ? lastSales(items, day) : inside, held = total(last);
        if (count) line.push({ date: day, price: weightedMedianOf(last), count: held, ...(held > count ? { latest: true } : { window }) });
        else if (line.length) line.push({ ...line.at(-1)!, date: day, count: line.at(-1)!.count });
    }
    return { line };
}
/** The newest days up to this one that hold ten sales between them, however old, or all there are. */
function lastSales(items: { date: string; price: number; count: number }[], day: string) {
    let held = 0;
    return items.filter(item => item.date <= day).sort((a, b) => b.date.localeCompare(a.date))
        .filter(item => { const wanted = held < WINDOW_SALES; held += item.count; return wanted; });
}
function weightedMedianOf(items: { price: number; count: number }[]) {
    const sorted = [...items].sort((a, b) => a.price - b.price), total = sorted.reduce((sum, item) => sum + item.count, 0);
    let running = 0;
    for (const item of sorted) { running += item.count; if (running >= total / 2) return item.price; }
    return sorted.at(-1)!.price;
}
