import type { AuctionRunState } from "./useAuctionRun.ts";

export type AuctionView = "idle" | "working" | "results" | "none" | "stopped" | "error";

/** Which screen the auctions results show. A search that stopped before checking everything it
 * found never reads as "nothing ending soon": with no copies to show it is the stopped state. */
export function auctionView(state: Pick<AuctionRunState, "status" | "auctions" | "stopped">, now: number): AuctionView {
    if (state.status === "idle") return "idle";
    if (state.status === "error") return "error";
    if (state.status !== "done") return "working";
    if (state.auctions.some(auction => Date.parse(auction.endTime) > now)) return "results";
    return state.stopped ? "stopped" : "none";
}
