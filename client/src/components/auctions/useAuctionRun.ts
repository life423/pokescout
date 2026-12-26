import { useCallback, useEffect, useRef, useState } from "react";
import type { AuctionBid, AuctionCard, AuctionEvent, AuctionMarket, AuctionRequest, AuctionStop } from "../../../../shared/auctions/types.ts";
import { bySoonest } from "../../../../shared/auctions/room.ts";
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
    /** Listings already checked for this request, so "Check more" goes past them. */
    seen?: string[];
    /** Auctions found in the same hours that no search has checked yet. */
    left?: number;
    /** The server's clock minus this device's, in milliseconds, so a wrong phone clock can't hide a live auction. */
    clockOffset?: number;
    /** Set while and after checking more: the counts from before, which the new search adds to. */
    earlier?: { found: number; checked: number };
}

const IDLE: AuctionRunState = { status: "idle", request: null, total: 0, checked: 0, market: undefined, auctions: [], nextEndTime: null, stopped: null, error: null };

/** The auction with its newer bid, unless the page already has a later read. */
function withBid(auction: AuctionCard, { id: _id, endTime, currentBid, bids, nextBid, ...read }: AuctionBid): AuctionCard {
    if (Date.parse(auction.evidence?.quoteAt ?? "") >= Date.parse(read.quoteAt ?? "")) return auction;
    return { ...auction, endTime, currentBid, bids, nextBid, aboveUsual: auction.predicted !== null && nextBid > auction.predicted,
        ...(auction.evidence && { evidence: { ...auction.evidence, ...read } }) };
}

const soonestFirst = (auctions: AuctionCard[]) => auctions.sort(bySoonest);

export function reduceAuctionEvent(state: AuctionRunState, event: AuctionEvent, receivedAt = Date.now()): AuctionRunState {
    switch (event.type) {
        case "started": return { ...state, clockOffset: Date.parse(event.at) - receivedAt || 0, found: (state.earlier?.found ?? 0) + event.found, total: event.found, status: event.found ? "checking" : state.status };
        case "market": return { ...state, market: event.market ?? (state.earlier ? state.market : null) };
        case "checking": return { ...state, total: event.total, completedSlots: event.done };
        case "auction": return { ...state, auctions: soonestFirst([...state.auctions.filter(row => row.id !== event.auction.id), event.auction]) };
        case "removed": return { ...state, auctions: state.auctions.filter(row => row.id !== event.id) };
        case "bids": {
            const newer = new Map(event.bids.map(bid => [bid.id, bid]));
            return { ...state, auctions: soonestFirst(state.auctions.map(row => newer.has(row.id) ? withBid(row, newer.get(row.id)!) : row)) };
        }
        case "coverage": return { ...state, seen: [...state.seen ?? [], ...event.checked], left: event.left };
        case "done": return { ...state, status: "done", checked: (state.earlier?.checked ?? 0) + event.checked, nextEndTime: event.nextEndTime, stopped: event.stopped };
        case "error": return { ...state, status: "error", error: { message: event.message, code: event.code } };
    }
}

/** The state "Check more" starts from: everything on the page stays, and the new search adds to it. */
export function checkingMore(state: AuctionRunState): AuctionRunState {
    return { ...state, status: "finding", total: 0, completedSlots: 0, stopped: null, error: null,
        earlier: { found: state.found ?? 0, checked: state.checked } };
}

/** One auctions search at a time. start() runs from an event handler (never an effect), so a
 *  search and its permit are used exactly once; a new start or leaving the page stops the last one. */
export function useAuctionRun() {
    const [state, setState] = useState<AuctionRunState>(IDLE);
    const controller = useRef<AbortController | null>(null);
    const stop = useCallback(() => { controller.current?.abort(); controller.current = null; }, []);
    useEffect(() => stop, [stop]);
    const run = useCallback(async (request: AuctionRequest, initial: AuctionRunState) => {
        stop();
        const own = new AbortController(); controller.current = own;
        setState(initial);
        try { await streamAuctions(request, event => {
            const receivedAt = Date.now();
            if (!own.signal.aborted) setState(previous => reduceAuctionEvent(previous, event, receivedAt));
        }, own.signal); }
        catch (error) {
            if (own.signal.aborted) return;
            setState(previous => ({ ...previous, status: "error", error: { message: error instanceof Error ? error.message : "The auction check couldn't finish. Try again.",
                code: error instanceof ApiRequestError ? error.code : undefined } }));
        } finally { if (controller.current === own) controller.current = null; }
    }, [stop]);
    const start = useCallback((request: AuctionRequest) => run(request, { ...IDLE, status: "finding", request }), [run]);
    const checkMore = useCallback(() => {
        if (state.request) void run({ ...state.request, preparationId: undefined, skip: state.seen }, checkingMore(state));
    }, [run, state]);
    const reset = useCallback(() => { stop(); setState(IDLE); }, [stop]);
    return { state, start, checkMore, stop, reset };
}
