// The Pokescout estimate as the Value graph draws it. Nothing here works out a price: the days arrive already
// priced, and these helpers only decide how they are drawn and worded.

/** One day's estimate, and what it rests on: recorded sales alone, or live offers Pokescout checked as well. */
export type EstimateDay = { date: string; price: number } & ({ evidence: "sales" } | { evidence: "offers"; offers: number });
/** A day on the line. A day without its own estimate keeps the last one, and says which day that came from. */
export type LineDay = EstimateDay | { date: string; price: number; evidence: "kept"; from: string };

const DAY_MS = 86_400_000;

/** One entry for every day from the first estimate to today, so the line never breaks. It isn't stretched back to
 * before the first estimate. A price that isn't a positive number counts as no estimate. */
export function estimateLine(days: EstimateDay[], start: string, today: string): LineDay[] {
    const real = days.filter(day => day.date <= today && Number.isFinite(day.price) && day.price > 0);
    const known = new Map(real.map(day => [day.date, day]));
    let last = real.filter(day => day.date < start).sort((a, b) => a.date.localeCompare(b.date)).at(-1);
    const line: LineDay[] = [];
    for (let time = Date.parse(start); time <= Date.parse(today); time += DAY_MS) {
        const date = new Date(time).toISOString().slice(0, 10), own = known.get(date);
        if (own) line.push(last = own);
        else if (last) line.push({ date, price: last.price, evidence: "kept", from: last.date });
    }
    return line;
}

export function evidenceText(day: LineDay, dayLabel: (date: string) => string): string {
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
