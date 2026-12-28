import type { MoverCondition, MoverDirection, MoversResponse, MoverWindow } from "../../../../shared/movers/types.ts";
import { request } from "../../api.ts";

export interface MoversQuery { condition?: MoverCondition; allConditions?: boolean; window: MoverWindow; direction: MoverDirection; minPrice: number }

/** Reads the saved daily snapshot; the server never calls a price provider for this.
 *  Goes through the shared request helper, which adds the app's API marker header. */
export function fetchMovers(query: MoversQuery, signal?: AbortSignal): Promise<MoversResponse> {
    const params = new URLSearchParams({ window: query.window, direction: query.direction, limit: "100", min_price: String(query.minPrice) });
    if (query.condition) params.set("condition", query.condition);
    else if (query.allConditions) params.set("condition", "all");
    return request<MoversResponse>("/api/movers?" + params, { signal }).then(data => {
        // Older servers may silently return NM for a new condition. Never relabel those prices.
        if (query.condition && data.rows.some(row => (row.allConditions ? "all" : row.condition ?? "NM") !== query.condition)) {
            throw new Error("Mover condition unavailable");
        }
        return data;
    });
}
