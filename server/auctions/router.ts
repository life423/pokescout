import { randomUUID } from "node:crypto";
import { Router } from "express";
import { parseCardSearch, SearchInputError } from "../search/card-search.ts";
import type { SearchAccess } from "../accounts/search-access.ts";
import { auctionWindow, type AuctionEvent, type AuctionRequest } from "../../shared/auctions/types.ts";
import { auditSearch, beginAudit, type AuctionAudit } from "../db/search-audit.ts";
import { auctionRecord } from "../history/record.ts";
import { remember, type PastSearches } from "../history/store.ts";
import { findAuctions } from "./run.ts";

// POST /api/auctions/run: one auctions search, streamed as NDJSON events (shared/auctions/types.ts).
// It is admitted and charged like a Find search, so the same allowance and admin rules apply.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LISTING_ID = /^v1\|\d{1,20}\|\d{1,20}$/;
const MAX_SKIP = 1000;
const CATALOG_ID = /^[a-z0-9-]{1,80}$/i;

export function parseAuctionRequest(body: unknown): AuctionRequest {
    const input = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
    const windowHours = auctionWindow(input.windowHours) ?? 10;
    const catalogId = typeof input.catalogId === "string" && CATALOG_ID.test(input.catalogId) ? input.catalogId : null;
    const preparationId = typeof input.preparationId === "string" && UUID.test(input.preparationId) ? input.preparationId : undefined;
    const skip = Array.isArray(input.skip) ? input.skip.slice(0, MAX_SKIP).filter((id): id is string => typeof id === "string" && LISTING_ID.test(id)) : [];
    return { criteria: parseCardSearch(input.criteria), catalogId, windowHours, ...(preparationId && { preparationId }), ...(skip.length && { skip }) };
}

export function auctionsRouter({ access, shutdownSignal, find = findAuctions, audit = auditSearch, history }: { history?: Pick<PastSearches, "save">; audit?: typeof auditSearch; access?: SearchAccess; shutdownSignal?: AbortSignal; find?: typeof findAuctions } = {}) {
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
        const summary: AuctionAudit = { kind: "auction", searchId, revision: beginAudit(), startedAt: performance.now(), shown: 0, status: "interrupted" };
        const send = (event: AuctionEvent) => {
            if (res.destroyed || res.writableEnded) return;
            res.write(JSON.stringify(event) + "\n");
            if (event.type === "auction") summary.shown++;
            if (event.type === "error") {
                summary.status = "error";
                summary.reason = event.code;
            }
            if (event.type === "done") {
                summary.status = !event.stopped ? "complete" : event.stopped === "interrupted" ? "interrupted" : "limited";
                summary.reason = event.stopped ?? undefined;
                summary.shown = event.shown;
                // One that broke off isn't an answer, and "Check more" adds to a search that is already there.
                if (history && !request.skip && event.stopped !== "interrupted") void remember(history, res.locals.account?.id, () => auctionRecord(searchId, request, event, new Date()));
            }
        };
        try { await find(request, searchId, send, signal); }
        catch (error) {
            if (!cancelled.signal.aborted) send({ type: "error", message: signal.aborted
                ? "The auction check took too long. Try again." : "The auction check couldn't finish. Try again shortly." });
            if (!(error instanceof DOMException)) console.error("Auctions search failed", { kind: error instanceof Error ? error.name : "unknown" });
        } finally {
            req.off("aborted", stop); res.off("close", stop);
            if (!res.destroyed && !res.writableEnded) res.end();
            if (signal.aborted) {
                summary.status = "stopped";
                summary.reason = cancelled.signal.aborted ? "cancelled" : shutdownSignal?.aborted ? "shutdown" : "timeout";
            }
            void audit({ ...summary }).catch(() => {});
        }
    });
    return router;
}
