import { randomUUID } from "node:crypto";
import { Router } from "express";
import { parseCardSearch, SearchInputError } from "../search/card-search.ts";
import type { SearchAccess } from "../accounts/search-access.ts";
import { AUCTION_WINDOWS, type AuctionEvent, type AuctionRequest, type AuctionWindow } from "../../shared/auctions/types.ts";
import { findAuctions } from "./run.ts";

// POST /api/auctions/run: one auctions search, streamed as NDJSON events (shared/auctions/types.ts).
// It is admitted and charged like a Find search, so the same allowance and admin rules apply.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CATALOG_ID = /^[a-z0-9-]{1,80}$/i;

export function parseAuctionRequest(body: unknown): AuctionRequest {
    const input = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
    const windowHours = (AUCTION_WINDOWS as readonly number[]).includes(input.windowHours as number) ? input.windowHours as AuctionWindow : 10;
    const catalogId = typeof input.catalogId === "string" && CATALOG_ID.test(input.catalogId) ? input.catalogId : null;
    const preparationId = typeof input.preparationId === "string" && UUID.test(input.preparationId) ? input.preparationId : undefined;
    return { criteria: parseCardSearch(input.criteria), catalogId, windowHours, ...(preparationId && { preparationId }) };
}

export function auctionsRouter({ access, shutdownSignal, find = findAuctions }: { access?: SearchAccess; shutdownSignal?: AbortSignal; find?: typeof findAuctions } = {}) {
    const router = Router();
    router.post("/run", async (req, res) => {
        res.set("Cache-Control", "no-store");
        let request: AuctionRequest;
        try { request = parseAuctionRequest(req.body); }
        catch (error) { res.status(400).json({ error: error instanceof SearchInputError ? error.message : "Check your search details.", code: "INPUT" }); return; }
        const prepared = Boolean(access && request.preparationId);
        let searchId = prepared ? request.preparationId! : randomUUID();
        try {
            const admitted = await access?.begin(req, res, searchId, request.criteria, prepared);
            if (admitted !== undefined && typeof admitted !== "string") { res.status(admitted.status).json(admitted.body); return; }
            if (admitted) searchId = admitted;
        } catch { res.status(503).json({ error: "Your searches could not be checked. Try again in a moment." }); return; }

        // Closing the page stops the search: an auction list is only useful while someone watches it.
        const cancelled = new AbortController();
        const stop = () => { if (!res.writableEnded) cancelled.abort(); };
        req.once("aborted", stop); res.once("close", stop);
        const signal = AbortSignal.any([cancelled.signal, AbortSignal.timeout(180_000), ...(shutdownSignal ? [shutdownSignal] : [])]);
        res.set({ "Content-Type": "application/x-ndjson", "X-Accel-Buffering": "no" });
        res.flushHeaders();
        const send = (event: AuctionEvent) => { if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(event) + "\n"); };
        try { await find(request, searchId, send, signal); }
        catch (error) {
            if (!cancelled.signal.aborted) send({ type: "error", message: signal.aborted
                ? "The auction check took too long. Try again." : "The auction check couldn't finish. Try again shortly." });
            if (!(error instanceof DOMException)) console.error("Auctions search failed", { kind: error instanceof Error ? error.name : "unknown" });
        } finally {
            req.off("aborted", stop); res.off("close", stop);
            if (!res.destroyed && !res.writableEnded) res.end();
        }
    });
    return router;
}
