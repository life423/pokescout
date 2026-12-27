import { isMoverDirection, isMoverWindow } from "../../../../shared/movers/types.ts";
import type { MoversQuery } from "./api.ts";

// The list last chosen on Movers, kept on this device so the page opens on it again.

const KEY = "movers-list";
export const FLOORS = [20, 50, 100, 250, 500];

/** The saved list; the last 24 hours' gainers from $20 when nothing usable is saved. */
export function loadQuery(): MoversQuery {
    let saved: Partial<MoversQuery> | null = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<MoversQuery> | null; } catch { /* storage is off or unreadable */ }
    return {
        ...(saved?.allConditions === true && { allConditions: true }),
        window: isMoverWindow(saved?.window) ? saved.window : "24h",
        direction: isMoverDirection(saved?.direction) ? saved.direction : "up",
        minPrice: FLOORS.includes(Number(saved?.minPrice)) ? Number(saved?.minPrice) : 20,
    };
}
export function saveQuery(query: MoversQuery) {
    try { localStorage.setItem(KEY, JSON.stringify(query)); } catch { /* the page still works, it just opens on the default list */ }
}
