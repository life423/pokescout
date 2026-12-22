// The Pokescout estimate as the Value graph draws it. Nothing here works out a price: the days arrive already
// priced, and these helpers only decide how they are drawn and worded.

/** What a day's estimate rests on: recorded sales alone, or live offers Pokescout checked as well. */
export type EvidenceType = "sales" | "offers";
/** One day's estimate. A day without one is left out of the list, and the graph shows a gap there. */
export type EstimateDay = { date: string; price: number } & ({ evidence: "sales" } | { evidence: "offers"; offers: number });

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** The estimates inside the chart's days, oldest first. A price that isn't a positive number counts as no estimate. */
export function estimateDays(days: EstimateDay[], start: string, today: string): EstimateDay[] {
    return days.filter(day => day.date >= start && day.date <= today && Number.isFinite(day.price) && day.price > 0)
        .sort((a, b) => a.date.localeCompare(b.date));
}

export interface EstimateRun {
    evidence: EvidenceType;
    days: EstimateDay[];
    /** The day right before or after the run when it has an estimate of the other type, so the two pieces meet. */
    before?: EstimateDay;
    after?: EstimateDay;
}
/** Splits the estimates into pieces to draw. A missing day or a change of evidence ends a piece. */
export function estimateRuns(days: EstimateDay[]): EstimateRun[] {
    const runs: EstimateRun[] = [];
    let last: EstimateDay | undefined;
    for (const day of days) {
        const run = runs.at(-1), touching = last && daysBetween(last.date, day.date) === 1;
        if (run && touching && run.evidence === day.evidence) run.days.push(day);
        else {
            if (run && touching) run.after = day;
            runs.push({ evidence: day.evidence, days: [day], ...touching && { before: last } });
        }
        last = day;
    }
    return runs;
}

type Point = [x: number, y: number];
/** A piece's points. Pieces that touch meet halfway between their days. One too short to see, such as a single day
 * between two gaps, is drawn `minWidth` pixels wide, kept between the plot's sides. */
export function runPoints(run: EstimateRun, x: (date: string) => number, y: (price: number) => number, minWidth: number, [left, right]: [number, number]): Point[] {
    const at = (day: EstimateDay): Point => [x(day.date), y(day.price)];
    const halfway = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const first = at(run.days[0]!), last = at(run.days.at(-1)!);
    const points = [...run.before ? [halfway(at(run.before), first)] : [], ...run.days.map(at), ...run.after ? [halfway(last, at(run.after))] : []];
    const from = points[0]![0], to = points.at(-1)![0];
    if (to - from >= minWidth) return points;
    const start = Math.min(Math.max((from + to - minWidth) / 2, left), right - minWidth);
    return [[start, points[0]![1]], ...points.slice(1, -1), [start + minWidth, points.at(-1)![1]]];
}

export function evidenceText(day: EstimateDay): string {
    return day.evidence === "sales" ? "Recent sales only" : `Backed by ${day.offers} checked live ${day.offers === 1 ? "offer" : "offers"}`;
}

/** Moves labels that would overlap apart, keeping their order and staying between `top` and `bottom`. */
export function spreadLabels<T extends { y: number }>(labels: T[], gap: number, top: number, bottom: number): T[] {
    const placed = [...labels].sort((a, b) => a.y - b.y).map(label => ({ ...label }));
    placed.forEach((label, index) => { label.y = Math.max(label.y, index ? placed[index - 1]!.y + gap : top); });
    for (let index = placed.length - 1, limit = bottom; index >= 0; index--, limit -= gap) placed[index]!.y = Math.min(placed[index]!.y, limit);
    return placed;
}
