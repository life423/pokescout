import { useCallback, useEffect, useRef, useState } from "react";
import type { AuctionCard, AuctionEvent, AuctionMarket, AuctionRequest, AuctionStop } from "../../../../shared/auctions/types.ts";
import { ApiRequestError } from "../../api.ts";
import { streamAuctions } from "./api.ts";

export interface AuctionRunState {
    status: "idle" | "finding" | "checking" | "done" | "error";
    request: AuctionRequest | null;
    /** The initial, capped shortlist can differ from the later count of scheduled checks. */
    found?: number;
    total: number;
    /** Progress counts completed slots. The final server-reported check count has a different scope. */
    completedSlots?: number;
    checked: number;
    /** Undefined until the server has looked up recent sales. */
    market: AuctionMarket | null | undefined;
    /** Soonest ending first. */
    auctions: AuctionCard[];
    nextEndTime: string | null;
    stopped: AuctionStop | null;
    error: { message: string; code?: string } | null;
}

const IDLE: AuctionRunState = { status: "idle", request: null, total: 0, checked: 0, market: undefined, auctions: [], nextEndTime: null, stopped: null, error: null };

export function reduceAuctionEvent(state: AuctionRunState, event: AuctionEvent): AuctionRunState {
    switch (event.type) {
        case "started": return { ...state, found: event.found, total: event.found, status: event.found ? "checking" : state.status };
        case "market": return { ...state, market: event.market };
        case "checking": return { ...state, total: event.total, completedSlots: event.done };
        case "auction": {
            const auctions = [...state.auctions.filter(row => row.id !== event.auction.id), event.auction]
                .sort((a, b) => Date.parse(a.endTime) - Date.parse(b.endTime) || a.id.localeCompare(b.id));
            return { ...state, auctions };
        }
        case "done": return { ...state, status: "done", checked: event.checked, nextEndTime: event.nextEndTime, stopped: event.stopped };
        case "error": return { ...state, status: "error", error: { message: event.message, code: event.code } };
    }
}

/** One auctions search at a time. start() runs from an event handler (never an effect), so a
 *  search and its permit are used exactly once; a new start or leaving the page stops the last one. */
export function useAuctionRun() {
    const [state, setState] = useState<AuctionRunState>(IDLE);
    const controller = useRef<AbortController | null>(null);
    const stop = useCallback(() => { controller.current?.abort(); controller.current = null; }, []);
    useEffect(() => stop, [stop]);
    const start = useCallback(async (request: AuctionRequest) => {
        stop();
        const own = new AbortController(); controller.current = own;
        setState({ ...IDLE, status: "finding", request });
        try { await streamAuctions(request, event => { if (!own.signal.aborted) setState(previous => reduceAuctionEvent(previous, event)); }, own.signal); }
        catch (error) {
            if (own.signal.aborted) return;
            setState(previous => ({ ...previous, status: "error", error: { message: error instanceof Error ? error.message : "The auction check couldn't finish. Try again.",
                code: error instanceof ApiRequestError ? error.code : undefined } }));
        } finally { if (controller.current === own) controller.current = null; }
    }, [stop]);
    const reset = useCallback(() => { stop(); setState(IDLE); }, [stop]);
    return { state, start, stop, reset };
}
