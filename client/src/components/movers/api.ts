import type { MoverDirection, MoversResponse, MoverWindow } from "../../../../shared/movers/types.ts";
import { request } from "../../api.ts";

export interface MoversQuery { allConditions?: boolean; window: MoverWindow; direction: MoverDirection; minPrice: number }

/** Reads the saved daily snapshot; the server never calls a price provider for this.
 *  Goes through the shared request helper, which adds the app's API marker header. */
export function fetchMovers(query: MoversQuery, signal?: AbortSignal): Promise<MoversResponse> {
    const params = new URLSearchParams({ window: query.window, direction: query.direction, limit: "100", min_price: String(query.minPrice) });
    if (query.allConditions) params.set("condition", "all");
    return request<MoversResponse>("/api/movers?" + params, { signal });
}
