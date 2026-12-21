import type { MoverDirection, MoverRow, MoverWindow } from "../../../../shared/movers/types.ts";

const MINUS = "\u2212";

export function money(value: number): string {
    const abs = Math.abs(value);
    return "$" + (abs >= 1000 ? Math.round(abs).toLocaleString("en-US") : abs.toFixed(2));
}
/** "+12%", "−4.5%": whole numbers from 10% up, one decimal below. */
export function percent(value: number): string {
    const abs = Math.abs(value);
    const text = abs >= 10 ? String(Math.round(abs)) : abs.toFixed(1).replace(/\.0$/, "");
    return (value < 0 ? MINUS : "+") + text + "%";
}
export function dollars(value: number): string {
    return (value < 0 ? MINUS : "+") + money(value);
}

const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
export function updatedText(generatedAt: string | null, now = new Date()): string {
    if (!generatedAt) return "";
    const at = new Date(generatedAt);
    if (Number.isNaN(at.getTime())) return "";
    const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
    const when = dayKey(at) === dayKey(now) ? "today" : dayKey(at) === dayKey(yesterday) ? "yesterday" : day.format(at);
    return `Updated ${when}, ${time.format(at)}.`;
}

export const WINDOW_LABELS: Record<MoverWindow, string> = { "24h": "24 hours", "7d": "7 days", "30d": "30 days" };
export const CHANGE_LABELS: Record<MoverWindow, string> = { "24h": "24h change", "7d": "7-day change", "30d": "30-day change" };

/** The sales count that qualified a row for this window. */
export const salesFor = (row: MoverRow, window: MoverWindow) => window === "30d" ? row.sales30d : row.sales7d;
export function salesText(row: MoverRow, window: MoverWindow, long = false): string {
    const count = salesFor(row, window);
    if (!long) return `${count} sale${count === 1 ? "" : "s"}`;
    return `${count} Near Mint sale${count === 1 ? "" : "s"} ${window === "30d" ? "this month" : "this week"}`;
}
/** The card's name without JustTCG's "(10)" number suffix when the number is shown beside it. */
export function cardName(row: MoverRow): string {
    return row.number ? row.name.replace(/\s*\(\d+[a-z]?\)\s*$/i, "").trim() || row.name : row.name;
}
export function detailText(row: MoverRow): string {
    return [row.set, row.number, row.printing].filter(Boolean).join(" · ");
}
export function ruleText(window: MoverWindow): string {
    return window === "30d"
        ? "Cards need at least 8 Near Mint sales this month to make the list."
        : "Cards need at least 3 Near Mint sales this week to make the list.";
}

/** The same rows, ranked by dollars moved instead of percent. */
export function dollarMoves(rows: MoverRow[], direction: MoverDirection, count = 5): MoverRow[] {
    return rows.filter(row => direction === "up" ? row.changeUsd > 0 : row.changeUsd < 0)
        .sort((a, b) => Math.abs(b.changeUsd) - Math.abs(a.changeUsd)).slice(0, count);
}

/** What Check value searches for a row: name, set and number the way you'd type them, plus the printing. */
export function valueQuery(row: MoverRow): string {
    const name = row.name.replace(/\s*\(\d+[a-z]?\)\s*$/i, "").trim(); // "Lapras (10)" -> "Lapras"
    // "SWSH09: Brilliant Stars" -> "Brilliant Stars"; catch-all sets add nothing to a search.
    const set = /^miscellaneous/i.test(row.set) ? "" : row.set.replace(/^[A-Za-z0-9 &.-]+:\s*/, "").trim();
    const printing = /1st edition/i.test(row.printing) ? "1st edition" : /reverse/i.test(row.printing) ? "reverse holo" : "";
    return [printing, name, set, row.number].filter(Boolean).join(" ");
}

/** SVG polyline points for a 100×30 sparkline box. */
export function sparkPoints(values: number[] | undefined): string | null {
    if (!values || values.length < 2) return null;
    const lo = Math.min(...values), hi = Math.max(...values), span = hi - lo || 1;
    return values.map((v, i) => `${(i * 100 / (values.length - 1)).toFixed(1)},${(28 - (v - lo) / span * 26).toFixed(1)}`).join(" ");
}
