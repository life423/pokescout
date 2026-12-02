import type { CardSearchResponse } from "../../shared/card-search.ts";

/** One POST response, incrementally delivered; no polling or duplicate retrieval. */
export async function* searchBatches(response: Response, signal: AbortSignal): AsyncGenerator<CardSearchResponse> {
    if (!response.ok) { const body = await response.json(); throw new Error(body.error || "Listing retrieval failed."); }
    if (!response.headers.get("content-type")?.includes("application/x-ndjson")) { yield await response.json(); return; }
    const reader = response.body!.getReader(), decoder = new TextDecoder();
    let pending = "", complete = false, last: CardSearchResponse | undefined;
    try {
        while (true) {
            signal.throwIfAborted();
            const next = await reader.read();
            pending += decoder.decode(next.value, { stream: !next.done });
            let boundary: number;
            while ((boundary = pending.indexOf("\n")) >= 0) {
                const line = pending.slice(0, boundary); pending = pending.slice(boundary + 1);
                if (!line.trim()) continue;
                const event = JSON.parse(line);
                if (event.type === "error") {
                    if (!last) throw new Error(event.error);
                    yield { ...last, partialReason: ["ebay-page-failed", "ebay-rate-limited", "ebay-budget", "timeout", "storage", "unknown"].includes(event.reason) ? event.reason : "unknown" }; complete = true; return;
                }
                if (!["batch", "complete"].includes(event.type) || !event.data?.searchId || !Array.isArray(event.data.candidates)) throw new Error("Invalid listing response.");
                if (last && last.searchId !== event.data.searchId) throw new Error("The listing response changed searches.");
                last = event.data; complete = event.type === "complete";
                yield event.data;
            }
            if (next.done) break;
        }
        if (!complete && last) yield { ...last, partialReason: "stream-ended-early" };
        else if (!complete) throw new Error("Listing retrieval ended before returning results.");
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
