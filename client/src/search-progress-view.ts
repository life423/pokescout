// Display only: what the searching panel's lens, ruled-out tray and price rail show. Nothing here feeds a decision.

export type Look = "identity" | "condition" | "label";
export type InspectedArea = "corners" | "edges" | "centering" | "surface";
/** pass: still in the running; fail: set aside; unchecked: the photos could not settle it (unsure, never ruled out).
 * look says what the AI is reading while the photo is busy; findings are the AI condition per area once it has read them. */
export interface CheckedPhoto {
    id: string; image: string; title?: string; verdict: "busy" | "pass" | "fail" | "unchecked"; look: Look; note?: string;
    findings?: Partial<Record<InspectedArea, string>>;
}
export const ruledOut = (photo: CheckedPhoto) => photo.verdict === "fail";

export interface ReasonCount { note: string; count: number }
/** Ruled-out photos grouped by their reason, most common first. Unsure photos are not a judgment of the card and stay out. */
export function ruledOutReasons(photos: CheckedPhoto[]): ReasonCount[] {
    const counts = new Map<string, number>();
    for (const photo of photos) if (ruledOut(photo)) counts.set(photo.note ?? "Different card", (counts.get(photo.note ?? "Different card") ?? 0) + 1);
    return [...counts].map(([note, count]) => ({ note, count })).sort((a, b) => b.count - a.count || a.note.localeCompare(b.note));
}

/** One listing on the price rail. price is the delivered total when eBay quoted shipping, else the listed price. */
export interface RailListing { id: string; image: string | null; price: number; delivered: boolean }
export type RailState = "listed" | "busy" | "kept" | "ruled-out" | "unsure";
export function railState(photo: CheckedPhoto | undefined): RailState {
    if (!photo) return "listed";
    return photo.verdict === "busy" ? "busy" : photo.verdict === "pass" ? "kept" : photo.verdict === "fail" ? "ruled-out" : "unsure";
}

export interface PriceAxis { min: number; max: number; ticks: number[]; log: boolean }
/** A readable price axis over the middle 96% of prices. When they span more than about eightfold (a raw search that
 * also finds $5,000 copies), the axis turns logarithmic so the $40 to $300 field isn't crushed into one corner. */
export function priceAxis(prices: number[], tickCount = 5): PriceAxis {
    const sorted = prices.filter(value => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
    if (!sorted.length) return { min: 0, max: 1, ticks: [], log: false };
    const low = sorted[Math.floor((sorted.length - 1) * .02)]!, high = sorted[Math.ceil((sorted.length - 1) * .98)]!;
    if (high / low > 8) {
        // Round steps on a 1-2-5 ladder, widened to cover the field.
        const ladder = (exponent: number) => [1, 2, 5].map(step => step * 10 ** exponent);
        const steps = Array.from({ length: 9 }, (_, i) => ladder(i - 1)).flat();
        const min = [...steps].reverse().find(step => step <= low) ?? steps[0]!, max = steps.find(step => step >= high) ?? steps.at(-1)!;
        const all = steps.filter(step => step >= min && step <= max), every = Math.ceil((all.length - 1) / (tickCount - 1));
        const ticks = all.filter((_, index) => index % every === 0);
        if (ticks.at(-1) !== max) ticks[ticks.length - 1] = max;
        return { min, max, ticks, log: true };
    }
    const span = Math.max(high - low, high * .2, 1);
    const raw = span / (tickCount - 1), magnitude = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map(factor => factor * magnitude).find(value => value >= raw)!;
    const min = Math.max(0, Math.floor(low / step) * step);
    const max = Math.max(min + step * (tickCount - 1), Math.ceil(high / step) * step);
    const ticks: number[] = [];
    for (let value = min; value <= max + step / 2; value += step) ticks.push(Math.round(value * 100) / 100);
    return { min, max, ticks, log: false };
}
/** Where a price sits on the axis, 0 to 1; prices outside it are pinned to the ends. */
export function railPosition(price: number, axis: Pick<PriceAxis, "min" | "max"> & { log?: boolean }) {
    const at = axis.log ? (Math.log(price) - Math.log(axis.min)) / (Math.log(axis.max) - Math.log(axis.min) || 1) : (price - axis.min) / (axis.max - axis.min || 1);
    return Math.min(1, Math.max(0, at));
}

/** Stems for kept copies that would overlap their neighbour step up a level, so close prices stay readable.
 * A copy with no free level gets -1: it shows as a kept point on the axis without a photo, so a crowded stretch stays legible. */
export function stemLevels(positions: number[], minGap: number, levels = 3): number[] {
    const order = positions.map((position, index) => ({ position, index })).sort((a, b) => a.position - b.position);
    const lastAt = Array<number>(levels).fill(-Infinity), result = Array<number>(positions.length).fill(-1);
    for (const { position, index } of order) {
        // A raised stem passes through the row below, so it also needs half a label's room from the last copy on each lower row.
        const level = lastAt.findIndex((previous, at) => position - previous >= minGap && lastAt.slice(0, at).every(below => position - below >= minGap / 2));
        if (level === -1) continue;
        lastAt[level] = position; result[index] = level;
    }
    return result;
}
