import type { Recheck, HistoryCards, HistoryEntry, HistoryKind, HistoryPage, HistoryPicture, PastSearchDetails, PutAway } from "../../../../shared/history.ts";
import { request, type PhotoGradeResult } from "../../api.ts";

// Recent cards reads what was saved. Opening one never starts or resumes a search; a Find search from the last six hours
// only has eBay asked whether the copies it showed are still for sale.

/** What History is showing, kept with the browser's history entry so Back and a refresh return to it. */
export interface HistoryPlace { kind?: HistoryKind; text?: string; /** The archive, which is a step of its own. */ archived?: true; open?: HistoryEntry; /** `open` is a step of its own, so Back closes it. */ stepped?: boolean; /** The page it was opened from, when that is where Back goes. */ from?: "find" }

export type Opened = { kind: "search"; details: PastSearchDetails } | { kind: "grade"; result: PhotoGradeResult };

/** Without Flip, its saved searches stay out of the list, the archive and their counts. */
const without = (flips: boolean) => !flips && { hide: "flip" };

export function loadHistory({ flips, kind, text, archived, before }: { flips: boolean; kind?: HistoryKind; text?: string; archived?: true; before?: string }, signal: AbortSignal): Promise<HistoryPage> {
    const query = new URLSearchParams({ ...kind && { kind }, ...text && { q: text }, ...archived && { archived: "1" }, ...before && { before }, ...without(flips) });
    return request(`/api/history?${query}`, { signal, cache: "no-store" });
}
export async function openEntry({ id, kind }: Pick<HistoryEntry, "id" | "kind">, signal: AbortSignal): Promise<Opened> {
    if (kind === "grade") return { kind, result: await request<PhotoGradeResult>(`/api/my-grades/${id}`, { signal, cache: "no-store" }) };
    return { kind: "search", details: await request<PastSearchDetails>(`/api/history/${id}`, { signal, cache: "no-store" }) };
}
export const loadCards = async (flips: boolean, signal: AbortSignal) => (await request<HistoryCards>(`/api/history/cards?${new URLSearchParams({ ...without(flips) })}`, { signal, cache: "no-store" })).cards;
export const recheck = async (id: string, signal: AbortSignal) => (await request<Recheck>(`/api/history/${id}/recheck`, { method: "POST", signal, cache: "no-store" })).copies;
/** The server answers only requests carrying the app's marker, so an image tag can't use this address itself. */
export const loadPicture = async (address: string, signal: AbortSignal) => (await request<HistoryPicture>(address, { signal })).url;
/** Archives or deletes past searches and grades; null puts them back. */
export const savePutAway = (ids: readonly string[], put: PutAway | null) => request<{ ok: true }>("/api/history", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, put }) });
