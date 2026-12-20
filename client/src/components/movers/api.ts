import type { MoverDirection, MoversResponse, MoverWindow } from "../../../../shared/movers/types.ts";

export interface MoversQuery { window: MoverWindow; direction: MoverDirection; minPrice: number }

/** Reads the saved daily snapshot; the server never calls a price provider for this. */
export async function fetchMovers(query: MoversQuery, signal?: AbortSignal): Promise<MoversResponse> {
    const params = new URLSearchParams({ window: query.window, direction: query.direction, limit: "100", min_price: String(query.minPrice) });
    const response = await fetch("/api/movers?" + params, { signal, headers: { accept: "application/json" } });
    if (!response.ok) throw new Error("Movers request failed");
    return await response.json() as MoversResponse;
}
