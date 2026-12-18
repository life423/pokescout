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

/** A readable price axis: the middle 96% of prices, widened to round steps, so one $5,000 outlier can't squash the field. */
export function priceAxis(prices: number[], tickCount = 5): { min: number; max: number; ticks: number[] } {
    const sorted = prices.filter(value => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
    if (!sorted.length) return { min: 0, max: 1, ticks: [] };
    const low = sorted[Math.floor((sorted.length - 1) * .02)]!, high = sorted[Math.ceil((sorted.length - 1) * .98)]!;
    const span = Math.max(high - low, high * .2, 1);
    const raw = span / (tickCount - 1), magnitude = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map(factor => factor * magnitude).find(value => value >= raw)!;
    const min = Math.max(0, Math.floor(low / step) * step);
    const max = Math.max(min + step * (tickCount - 1), Math.ceil(high / step) * step);
    const ticks: number[] = [];
    for (let value = min; value <= max + step / 2; value += step) ticks.push(Math.round(value * 100) / 100);
    return { min, max, ticks };
}
/** Where a price sits on the axis, 0 to 1; prices outside it are pinned to the ends. */
export const railPosition = (price: number, axis: { min: number; max: number }) => Math.min(1, Math.max(0, (price - axis.min) / (axis.max - axis.min || 1)));

/** Stems for kept copies that would overlap their neighbour step up a level, so close prices stay readable. */
export function stemLevels(positions: number[], minGap: number, levels = 3): number[] {
    const order = positions.map((position, index) => ({ position, index })).sort((a, b) => a.position - b.position);
    const lastAt = Array<number>(levels).fill(-Infinity), result = Array<number>(positions.length).fill(0);
    for (const { position, index } of order) {
        const level = lastAt.findIndex(previous => position - previous >= minGap);
        const chosen = level === -1 ? lastAt.indexOf(Math.min(...lastAt)) : level;
        lastAt[chosen] = position; result[index] = chosen;
    }
    return result;
}
