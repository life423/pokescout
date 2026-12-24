import { Router } from "express";
import { flipsEnabled } from "./enabled.ts";
import { createFlipSearches, flipSource } from "./saved.ts";
import { newFlips } from "./watch.ts";
import { isNewQuery } from "../../shared/flips.ts";
import { SearchInterpretationError } from "../search/interpret.ts";
import { ValueInputError } from "../value/service.ts";
import { flipRecord, flipSettings } from "../history/record.ts";
import { remember, type PastSearches } from "../history/store.ts";

// POST /api/flips/search { query, fresh?, more? }: what to buy now and what it resells for (shared/calculators/market.ts).
// `settings` are the person's goals and costs, which decide what counts as a flip in their history.
// A recent answer is given again unless `fresh` is set; `more` prices the next few cards of it.

export function flipsRouter({ shutdownSignal, enabled = flipsEnabled(), find = createFlipSearches(), fresh = newFlips, history }: { history?: Pick<PastSearches, "save">; fresh?: typeof newFlips; enabled?: boolean; shutdownSignal?: AbortSignal; find?: ReturnType<typeof createFlipSearches> } = {}) {
    const router = Router();
    router.post("/search", async (req, res) => {
        res.set("Cache-Control", "no-store");
        if (!enabled) { res.status(404).json({ error: "Flip searches are off.", code: "FLIPS_OFF" }); return; }
        const query = typeof req.body?.query === "string" ? req.body.query.replace(/\s+/g, " ").trim() : "";
        if (query.length < 2 || query.length > 200) { res.status(400).json({ error: "Type a set or card name.", code: "INPUT" }); return; }
        const cancelled = new AbortController();
        res.once("close", () => { if (!res.writableEnded) cancelled.abort(); });
        const server = AbortSignal.any([AbortSignal.timeout(120_000), ...(shutdownSignal ? [shutdownSignal] : [])]);
        try {
            if (isNewQuery(query)) { res.json(await fresh()); return; }
            const market = await find(query, { server, asked: AbortSignal.any([cancelled.signal, server]) }, { fresh: req.body.fresh === true, more: req.body.more === true });
            const source = flipSource(market);
            if (history && source && !market.sample) void remember(history, res.locals.account?.id, () => flipRecord(source.id, query, market, source.sellers, flipSettings(req.body.settings), new Date()));
            res.json(market);
        }
        catch (error) {
            if (cancelled.signal.aborted) return;
            if (error instanceof ValueInputError || error instanceof SearchInterpretationError && error.status < 500) { res.status(400).json({ error: error.message, code: "INPUT" }); return; }
            console.error("Flip search failed", { kind: error instanceof Error ? error.name : "unknown" });
            res.status(502).json({ error: "The flip search couldn't finish. Try again shortly." });
        }
    });
    return router;
}
