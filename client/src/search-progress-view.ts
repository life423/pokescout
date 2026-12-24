// Display only: what the searching panel's lens, ruled-out tray and cards to beat show. Nothing here feeds a decision.

export type Look = "identity" | "condition" | "label";
export type InspectedArea = "corners" | "edges" | "centering" | "surface";
/** pass: still in the running; fail: set aside; unchecked: still open, waiting for its next check or for a detail its photos leave out (never ruled out).
 * look says what the AI is reading while the photo is busy; findings are the AI condition per area once it has read them. */
export interface CheckedPhoto {
    id: string; image: string; title?: string; verdict: "busy" | "pass" | "fail" | "unchecked"; look: Look; note?: string;
    findings?: Partial<Record<InspectedArea, string>>;
    /** Passed its last check and is back for another: still in the running, so it keeps its place in cards to beat. */
    kept?: boolean;
    /** Ruled out by its title, with no photo check to show: it goes straight to the tray. */
    filed?: boolean;
    /** The condition the AI read from the photos, once it has. */
    condition?: string;
}
/** A listing goes under review: its photo moves to the front, and a copy that already passed stays kept until the new verdict. */
export function startCheck(photos: CheckedPhoto[], next: Pick<CheckedPhoto, "id" | "image" | "title" | "look">): CheckedPhoto[] {
    const before = photos.find(photo => photo.id === next.id);
    return [{ ...next, verdict: "busy", ...before && isKept(before) && { kept: true, ...before.condition && { condition: before.condition } } }, ...photos.filter(photo => photo !== before)];
}
export const isKept = (photo: CheckedPhoto) => photo.verdict === "pass" || photo.verdict === "busy" && photo.kept === true;
export const ruledOut = (photo: CheckedPhoto) => photo.verdict === "fail";

export interface ReasonCount { note: string; count: number }
/** Ruled-out photos grouped by their reason, most common first. Copies still open are not a judgment of the card and stay out. */
export function ruledOutReasons(photos: CheckedPhoto[]): ReasonCount[] {
    const counts = new Map<string, number>();
    for (const photo of photos) if (ruledOut(photo)) counts.set(photo.note ?? "Different card", (counts.get(photo.note ?? "Different card") ?? 0) + 1);
    return [...counts].map(([note, count]) => ({ note, count })).sort((a, b) => b.count - a.count || a.note.localeCompare(b.note));
}

/** A listing with a price to show. price is the delivered total when eBay quoted shipping, else the listed price. */
export interface PricedListing { id: string; image: string | null; price: number; delivered: boolean }
