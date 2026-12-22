// The Pokescout estimate as the Value graph draws it. Nothing here works out a price: the days arrive already
// priced, and these helpers only decide how they are drawn and worded.

import type { EstimateDay } from "../../../shared/market-value.ts";
export type { EstimateDay };
/** A day on the line. A day without its own estimate keeps the last one, and says which day that came from. */
export type LineDay = EstimateDay | { date: string; price: number; evidence: "kept"; from: string };

const DAY_MS = 86_400_000;

function validDay(date: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const time = Date.parse(date);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date;
}

/** One entry for every day from the first estimate to today, so the line never breaks. It isn't stretched back to
 * before the first estimate. A price that isn't a positive number counts as no estimate. */
export function estimateLine(days: EstimateDay[], start: string, today: string): LineDay[] {
    if (!validDay(start) || !validDay(today) || start > today) return [];
    // A conflict has no reliable winner. Never let input order or an invalid observation set a carried price.
    const known = new Map<string, EstimateDay | null>();
    for (const day of days) {
        if (!day || !validDay(day.date) || day.date > today || !Number.isFinite(day.price) || day.price <= 0) continue;
        if (day.evidence !== "sales" && !(day.evidence === "offers" && Number.isSafeInteger(day.offers) && day.offers > 0)) continue;
        const prior = known.get(day.date);
        if (prior === undefined) known.set(day.date, day);
        else if (prior && (prior.price !== day.price || prior.evidence !== day.evidence ||
            (prior.evidence === "offers" && day.evidence === "offers" && prior.offers !== day.offers))) known.set(day.date, null);
    }
    let last: EstimateDay | undefined;
    for (const day of known.values()) if (day && day.date < start && (!last || day.date > last.date)) last = day;
    const line: LineDay[] = [];
    for (let time = Date.parse(start); time <= Date.parse(today); time += DAY_MS) {
        const date = new Date(time).toISOString().slice(0, 10), own = known.get(date);
        if (own) line.push(last = own);
        else if (last) line.push({ date, price: last.price, evidence: "kept", from: last.date });
    }
    return line;
}

export function evidenceText(day: LineDay, dayLabel: (date: string) => string): string {
    if (day.evidence === "sales" && day.salesUsed && day.lastSale)
        return `${day.salesUsed} ${day.salesUsed === 1 ? "sale" : "sales"} · Last sold ${dayLabel(day.lastSale)}${day.limited ? " · Limited history" : ""}`;
    return day.evidence === "sales" ? "Recent sales only"
        : day.evidence === "offers" ? `Backed by ${day.offers} checked live ${day.offers === 1 ? "offer" : "offers"}`
        : `No new estimate, kept from ${dayLabel(day.from)}`;
}

/** Moves labels that would overlap apart, keeping their order and staying between `top` and `bottom`. */
export function spreadLabels<T extends { y: number }>(labels: T[], gap: number, top: number, bottom: number): T[] {
    const placed = [...labels].sort((a, b) => a.y - b.y).map(label => ({ ...label }));
    placed.forEach((label, index) => { label.y = Math.max(label.y, index ? placed[index - 1]!.y + gap : top); });
    for (let index = placed.length - 1, limit = bottom; index >= 0; index--, limit -= gap) placed[index]!.y = Math.min(placed[index]!.y, limit);
    return placed;
}
