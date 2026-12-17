import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { GradedEvent, GradedOutcome, GradedStreamEvent } from "../../shared/graded-queue.ts";

const key = "pokescout.pendingGradedSearch";
export function rememberGradedSearch(id: string | null) {
    try {
        if (id) sessionStorage.setItem(key, id);
        else sessionStorage.removeItem(key);
    } catch { /* The live queue works with browser storage disabled. */ }
}
export function pendingGradedSearch() {
    try { return sessionStorage.getItem(key); } catch { return null; }
}

async function request(searchId: string, signal: AbortSignal, suffix = "", printing?: CardSearchRequest) {
    const response = await fetch("/api/card-search/graded" + suffix, { method: "POST", signal,
        headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" }, body: JSON.stringify(printing ? { searchId, printing } : { searchId }) });
    if (!response.ok) {
        if (response.status === 400 || response.status === 404) rememberGradedSearch(null);
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || "Unable to continue this graded search.");
    }
    return response;
}

export async function resumeGradedInventory(searchId: string, signal: AbortSignal) {
    const response = await request(searchId, signal, "/inventory");
    const saved = await response.json();
    if (saved?.data?.searchId !== searchId || !saved.criteria) throw new Error("The saved search could not be restored.");
    return saved;
}

/** printing is sent only when photo triage of a broad search found it. */
export async function streamGradedSearch(searchId: string, emit: (event: GradedEvent) => void, signal: AbortSignal, printing?: CardSearchRequest): Promise<GradedOutcome> {
    rememberGradedSearch(searchId);
    const response = await request(searchId, signal, "", printing);
    if (!response.body) throw new Error("No listing updates were received.");
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = "";
    try {
        for (;;) {
            const { value, done } = await reader.read();
            signal.throwIfAborted();
            buffer += decoder.decode(value, { stream: !done });
            const lines = buffer.split("\n");
            buffer = done ? "" : lines.pop()!;
            for (const line of lines) {
                if (!line.trim()) continue;
                const event: GradedStreamEvent = JSON.parse(line);
                if (event.type === "error") throw new Error(event.message);
                if (event.type === "complete") {
                    if (event.outcome.status !== "partial") rememberGradedSearch(null);
                    return event.outcome;
                }
                emit(event);
            }
            if (done) throw new Error("The connection ended early. Continue to finish the comparison.");
        }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
