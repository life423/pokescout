import { randomUUID } from "node:crypto";
import { Router } from "express";
import { findFlips } from "./run.ts";
import { SearchInterpretationError } from "../search/interpret.ts";
import { ValueInputError } from "../value/service.ts";

// POST /api/flips/search { query }: what to buy now and what it resells for (shared/calculators/market.ts).

/** Real searches spend eBay calls and price credits, so they stay off until this is set. */
export const flipsEnabled = (env: NodeJS.ProcessEnv = process.env) => env.FLIPS_ENABLED === "true";

export function flipsRouter({ shutdownSignal, enabled = flipsEnabled(), find = findFlips }: { enabled?: boolean; shutdownSignal?: AbortSignal; find?: typeof findFlips } = {}) {
    const router = Router();
    router.post("/search", async (req, res) => {
        res.set("Cache-Control", "no-store");
        if (!enabled) { res.status(404).json({ error: "Flip searches are off.", code: "FLIPS_OFF" }); return; }
        const query = typeof req.body?.query === "string" ? req.body.query.replace(/\s+/g, " ").trim() : "";
        if (query.length < 2 || query.length > 200) { res.status(400).json({ error: "Type a set or card name.", code: "INPUT" }); return; }
        const cancelled = new AbortController();
        res.once("close", () => { if (!res.writableEnded) cancelled.abort(); });
        const signal = AbortSignal.any([cancelled.signal, AbortSignal.timeout(120_000), ...(shutdownSignal ? [shutdownSignal] : [])]);
        try { res.json(await find(query, randomUUID(), signal)); }
        catch (error) {
            if (cancelled.signal.aborted) return;
            if (error instanceof ValueInputError || error instanceof SearchInterpretationError && error.status < 500) { res.status(400).json({ error: error.message, code: "INPUT" }); return; }
            console.error("Flip search failed", { kind: error instanceof Error ? error.name : "unknown" });
            res.status(502).json({ error: "The flip search couldn't finish. Try again shortly." });
        }
    });
    return router;
}
