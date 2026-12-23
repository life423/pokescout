import type { FlipMarket } from "../../../../shared/calculators/market.ts";
import { ApiRequestError, request } from "../../api.ts";
import { sampleMarket } from "./sample.ts";

/** What's for sale now and what it resells for; made-up prices while the server has real searches off. */
export async function loadFlips(query: string, signal: AbortSignal): Promise<FlipMarket> {
    try {
        return await request<FlipMarket>("/api/flips/search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query }), signal, cache: "no-store" });
    } catch (error) {
        if (error instanceof ApiRequestError && error.code === "FLIPS_OFF") return sampleMarket(query);
        throw error;
    }
}
