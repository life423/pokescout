// Display only: what the searching panel's lens, ruled-out tray and price rail show. Nothing here feeds a decision.

export type Look = "identity" | "condition" | "label";
export type InspectedArea = "corners" | "edges" | "centering" | "surface";
/** pass: still in the running; fail: set aside; unchecked: the photos could not settle it (unsure, never ruled out).
 * look says what the AI is reading while the photo is busy; findings are the AI condition per area once it has read them. */
export interface CheckedPhoto {
    id: string; image: string; title?: string; verdict: "busy" | "pass" | "fail" | "unchecked"; look: Look; note?: string;
    findings?: Partial<Record<InspectedArea, string>>;
    /** Passed its last check and is back for another: still in the running, so it keeps its place on the price rail. */
    kept?: boolean;
}
/** A listing goes under review: its photo moves to the front, and a copy that already passed stays kept until the new verdict. */
export function startCheck(photos: CheckedPhoto[], next: Pick<CheckedPhoto, "id" | "image" | "title" | "look">): CheckedPhoto[] {
    const before = photos.find(photo => photo.id === next.id);
    return [{ ...next, verdict: "busy", ...before && isKept(before) && { kept: true } }, ...photos.filter(photo => photo !== before)];
}
export const isKept = (photo: CheckedPhoto) => photo.verdict === "pass" || photo.verdict === "busy" && photo.kept === true;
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
    return isKept(photo) ? "kept" : photo.verdict === "busy" ? "busy" : photo.verdict === "fail" ? "ruled-out" : "unsure";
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

/** One kept copy on the rail: where it stands (px) and the room its photo and price label need (px). */
export interface RailSeat { id: string; at: number; room: number }
/** Close kept copies stand on different rows so their photos and prices stay readable; -1 is a point on the axis without a
 * photo. Copies already seated keep their row while it still fits, so a new arrival never takes a photo off the rail. */
export function seatRail(copies: RailSeat[], rows: number, seated: ReadonlyMap<string, number> = new Map()): Map<string, number> {
    const levels = new Map<string, number>(), placed: Array<RailSeat & { level: number }> = [];
    // A raised stem passes through the rows below it, so it also needs half of each lower label's room.
    const clear = (copy: RailSeat, level: number) => placed.every(other => Math.abs(copy.at - other.at) >=
        (other.level === level ? (copy.room + other.room) / 2 : (other.level < level ? other.room : copy.room) / 2));
    const seat = (copy: RailSeat, level: number) => { levels.set(copy.id, level); if (level >= 0) placed.push({ ...copy, level }); };
    const byPlace = [...copies].sort((a, b) => a.at - b.at);
    for (const copy of byPlace) {
        const level = seated.get(copy.id) ?? -1;
        if (level >= 0 && level < rows && clear(copy, level)) seat(copy, level);
    }
    for (const copy of byPlace) if (!levels.has(copy.id))
        seat(copy, Array.from({ length: rows }, (_, level) => level).find(level => clear(copy, level)) ?? -1);
    return levels;
}
