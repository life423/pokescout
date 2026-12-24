import type { Cents } from "../../../../shared/calculators/costs.ts";

/** "$129", "$52.48", "$1,250": cents only when there are some. */
export function dollars(cents: Cents): string {
    const abs = Math.abs(cents), whole = Math.floor(abs / 100).toLocaleString("en-US");
    return (cents < 0 ? "\u2212$" : "$") + whole + (abs % 100 ? "." + String(abs % 100).padStart(2, "0") : "");
}
/** Always with cents, for columns that add up. */
export function exact(cents: Cents): string {
    return (cents < 0 ? "\u2212$" : "$") + (Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export const signed = (cents: Cents): string => (cents > 0 ? "+" : "") + dollars(cents);
/** A decimal rate as "13.25%". */
export const percent = (rate: number): string => `${Number((rate * 100).toFixed(2))}%`;
export const wholePercent = (rate: number): string => `${Math.round(rate * 100)}%`.replace("-", "\u2212");

export function days(count: number): string {
    if (count < 14) return `${count} day${count === 1 ? "" : "s"}`;
    return count < 60 ? `${Math.round(count / 7)} weeks` : `${Math.round(count / 30)} months`;
}
/** A goal's wait, which is picked in months. */
export const wait = (count: number): string => count === 30 ? "1 month" : days(count);

/** "25 minutes ago", "3 hours ago", "2 days ago" */
export function ago(time: string, now = Date.now()): string {
    const minutes = Math.max(1, Math.round((now - Date.parse(time)) / 60_000));
    const [count, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 48 * 60 ? [Math.round(minutes / 60), "hour"] : [Math.round(minutes / 1440), "day"];
    return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

/** Milliseconds as "2h 14m", "38 min" or "under a minute". */
export function timeLeft(ms: number): string {
    const minutes = Math.floor(ms / 60_000);
    return minutes < 1 ? "under a minute" : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** "4:10 PM" */
export const clock = (time: string): string => new Date(time).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** "$1,250.50" or "1250.5" as cents; null when it isn't an amount. */
export function parseDollars(text: string): Cents | null {
    const clean = text.replace(/[$,\s]/g, "");
    return /^\d{1,7}(\.\d{0,2})?$/.test(clean) ? Math.round(Number(clean) * 100) : null;
}
/** "13.25%" or "13.25" as 0.1325; null outside 0 to below 100. */
export function parsePercent(text: string): number | null {
    const clean = text.replace(/[%\s]/g, "");
    if (!/^\d{1,3}(\.\d{0,2})?$/.test(clean)) return null;
    const rate = Number((Number(clean) / 100).toFixed(4));
    return rate < 1 ? rate : null;
}
