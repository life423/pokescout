import type { FlipMarket } from "../../../../shared/calculators/market.ts";
import type { FlipCondition, FlipEvent, FlipProgress } from "../../../../shared/flips.ts";
import { ApiRequestError, request, requestLines } from "../../api.ts";
import { readSettings } from "./settings.ts";

export interface LoadOptions {
    /** Read eBay again even when the server has a recent answer. */
    fresh?: boolean;
    /** Price the next few cards of the last answer. */
    more?: boolean;
    /** The conditions to price first. The answer holds every condition. */
    conditions?: readonly FlipCondition[];
    onProgress?: (progress: FlipProgress) => void;
    /** Ends the search when it aborts, and answers with what was found by then. */
    stop?: AbortSignal;
}
const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });

async function search(query: string, signal: AbortSignal, { onProgress, stop, ...options }: LoadOptions): Promise<FlipMarket> {
    for await (const event of requestLines<FlipEvent | FlipMarket>("/api/flips/search", { ...post({ query, ...options, settings: readSettings() }), signal })) {
        if ("id" in event) {
            const end = () => { void request("/api/flips/stop", { ...post({ id: event.id }), signal }).catch(() => { /* It finishes on its own. */ }); };
            if (stop?.aborted) end(); else stop?.addEventListener("abort", end, { once: true });
        }
        else if ("progress" in event) onProgress?.(event.progress);
        else if ("error" in event) throw new ApiRequestError(event.error, event.code);
        // What the watch found is answered whole, without steps.
        else return "market" in event ? event.market : event;
    }
    throw new ApiRequestError("The search was interrupted. Try again.");
}
/** What's for sale now and what it resells for; the development server shows made-up prices while real searches are off. */
export async function loadFlips(query: string, signal: AbortSignal, options: LoadOptions = {}): Promise<FlipMarket> {
    try {
        return await search(query, signal, options);
    } catch (error) {
        if (import.meta.env.DEV && error instanceof ApiRequestError && error.code === "FLIPS_OFF") return (await import("./sample.ts")).sampleMarket(query, options);
        throw error;
    }
}
