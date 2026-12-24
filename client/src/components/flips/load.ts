import type { FlipMarket } from "../../../../shared/calculators/market.ts";
import { readSettings } from "./settings.ts";
import { ApiRequestError, request } from "../../api.ts";

export interface LoadOptions {
    /** Read eBay again even when the server has a recent answer. */
    fresh?: boolean;
    /** Price the next few cards of the last answer. */
    more?: boolean;
}
/** What's for sale now and what it resells for; the development server shows made-up prices while real searches are off. */
export async function loadFlips(query: string, signal: AbortSignal, options: LoadOptions = {}): Promise<FlipMarket> {
    try {
        return await request<FlipMarket>("/api/flips/search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query, ...options, settings: readSettings() }), signal, cache: "no-store" });
    } catch (error) {
        if (import.meta.env.DEV && error instanceof ApiRequestError && error.code === "FLIPS_OFF") return (await import("./sample.ts")).sampleMarket(query, options);
        throw error;
    }
}
