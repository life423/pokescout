import type { FlipMarket } from "../../../../shared/calculators/market.ts";
import { ApiRequestError, request } from "../../api.ts";

/** What's for sale now and what it resells for; the development server shows made-up prices while real searches are off. */
export async function loadFlips(query: string, signal: AbortSignal): Promise<FlipMarket> {
    try {
        return await request<FlipMarket>("/api/flips/search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query }), signal, cache: "no-store" });
    } catch (error) {
        if (import.meta.env.DEV && error instanceof ApiRequestError && error.code === "FLIPS_OFF") return (await import("./sample.ts")).sampleMarket(query);
        throw error;
    }
}
