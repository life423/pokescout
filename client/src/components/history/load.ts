import type { HistoryEntry, HistoryKind, HistoryPage, HistoryPicture, PastSearchDetails } from "../../../../shared/history.ts";
import { request, type PhotoGradeResult } from "../../api.ts";

// History reads what was saved and nothing else: opening an old search never starts or resumes one.

/** What History is showing, kept with the browser's history entry so Back and a refresh return to it. */
export interface HistoryPlace { kind?: HistoryKind; text?: string; open?: HistoryEntry; /** `open` is a step of its own, so Back closes it. */ stepped?: boolean; /** The page it was opened from, when that is where Back goes. */ from?: "find" }

export type Opened = { kind: "search"; details: PastSearchDetails } | { kind: "grade"; result: PhotoGradeResult };

export function loadHistory({ kind, text, before }: { kind?: HistoryKind; text?: string; before?: string }, signal: AbortSignal): Promise<HistoryPage> {
    const query = new URLSearchParams({ ...kind && { kind }, ...text && { q: text }, ...before && { before } });
    return request(`/api/history?${query}`, { signal, cache: "no-store" });
}
export async function openEntry({ id, kind }: Pick<HistoryEntry, "id" | "kind">, signal: AbortSignal): Promise<Opened> {
    if (kind === "grade") return { kind, result: await request<PhotoGradeResult>(`/api/my-grades/${id}`, { signal, cache: "no-store" }) };
    return { kind: "search", details: await request<PastSearchDetails>(`/api/history/${id}`, { signal, cache: "no-store" }) };
}
/** The server answers only requests carrying the app's marker, so an image tag can't use this address itself. */
export const loadPicture = async (address: string, signal: AbortSignal) => (await request<HistoryPicture>(address, { signal })).url;
export const removeSearch = (id: string) => request<{ ok: true }>("/api/history", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [id] }) });
