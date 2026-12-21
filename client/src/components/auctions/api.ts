import type { AuctionEvent, AuctionRequest } from "../../../../shared/auctions/types.ts";
import { ApiRequestError } from "../../api.ts";

/** Start one auctions search and hand each streamed event to onEvent until it finishes.
 *  A refusal before the stream (no searches left, bad input) throws ApiRequestError with its code. */
export async function streamAuctions(request: AuctionRequest, onEvent: (event: AuctionEvent) => void, signal: AbortSignal): Promise<void> {
    let response: Response;
    try {
        response = await fetch("/api/auctions/run", { method: "POST", signal, cache: "no-store",
            headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" }, body: JSON.stringify(request) });
    } catch (error) {
        if (signal.aborted) throw error;
        throw new ApiRequestError("The app connection was interrupted. Reconnect to continue.");
    }
    if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string; code?: string } | null;
        throw new ApiRequestError(body?.error ?? "The auction check could not start. Try again.", body?.code);
    }
    if (!response.body) throw new ApiRequestError("No auction updates were received.");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "", finished = false;
    try {
        for (;;) {
            const chunk = await reader.read();
            buffer += chunk.value ?? "";
            const lines = buffer.split("\n");
            buffer = chunk.done ? "" : lines.pop()!;
            for (const line of lines) {
                if (!line.trim()) continue;
                const event = JSON.parse(line) as AuctionEvent;
                if (event.type === "done" || event.type === "error") finished = true;
                onEvent(event);
            }
            if (chunk.done) break;
        }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    if (!finished) throw new ApiRequestError("The connection ended early. Try again.");
}
