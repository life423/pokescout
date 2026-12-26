import { randomUUID } from "node:crypto";
import { Router } from "express";
import { flipsEnabled } from "./enabled.ts";
import { createFlipSearches, flipSource, type FlipSignals } from "./saved.ts";
import type { OnProgress } from "./run.ts";
import { newFlips } from "./watch.ts";
import { flipConditions, isNewQuery, type FlipEvent } from "../../shared/flips.ts";
import { SearchInterpretationError } from "../search/interpret.ts";
import { ValueInputError } from "../value/service.ts";
import { flipRecord, flipSettings } from "../history/record.ts";
import { remember, type PastSearches } from "../history/store.ts";
import { savedPictures } from "../db/saved-card-pictures.ts";
import { isTwoEditionSet } from "../../shared/catalog-photo.ts";
import type { FlipCard } from "../../shared/calculators/market.ts";

/** The cards as this page shows them. On a set printed in several editions each card keeps the picture it came with. */
const pictured = (cards: FlipCard[]) => cards.map(card => isTwoEditionSet(card.set) ? card : { ...card, imageUrl: savedPictures.prefer(card, card.imageUrl) });

// POST /api/flips/search { query, fresh?, more?, conditions? }: what to buy now and what it resells for (shared/calculators/market.ts).
// `settings` are the person's goals and costs, which decide what counts as a flip in their history.
// A recent answer is given again unless `fresh` is set; `more` prices the next few cards of it. Asked for as
// application/x-ndjson, the answer comes last, after a line for each step (FlipEvent in shared/flips.ts).
// `conditions` (NM, LP, MP, HP) says what to price first; the answer still holds every condition.
// POST /api/flips/stop { id }: ends that running search now, with what it has found.

export function flipsRouter({ shutdownSignal, enabled = flipsEnabled(), find = createFlipSearches(), fresh = newFlips, history }: { history?: Pick<PastSearches, "save">; fresh?: typeof newFlips; enabled?: boolean; shutdownSignal?: AbortSignal; find?: ReturnType<typeof createFlipSearches> } = {}) {
    const router = Router();
    /** Searches being streamed, by the id their page was given. */
    const running = new Map<string, AbortController>();
    router.post("/search", async (req, res) => {
        res.set("Cache-Control", "no-store");
        if (!enabled) { res.status(404).json({ error: "Flip searches are off.", code: "FLIPS_OFF" }); return; }
        const query = typeof req.body?.query === "string" ? req.body.query.replace(/\s+/g, " ").trim() : "";
        if (query.length < 2 || query.length > 200) { res.status(400).json({ error: "Type a set or card name.", code: "INPUT" }); return; }
        const cancelled = new AbortController();
        res.once("close", () => { if (!res.writableEnded) cancelled.abort(); });
        const server = AbortSignal.any([AbortSignal.timeout(120_000), ...(shutdownSignal ? [shutdownSignal] : [])]);
        const asked = AbortSignal.any([cancelled.signal, server]), options = { fresh: req.body.fresh === true, more: req.body.more === true, conditions: flipConditions(req.body.conditions) };
        const streaming = req.get("accept") === "application/x-ndjson" && !isNewQuery(query), id = randomUUID(), stop = new AbortController();
        const send = (event: FlipEvent) => { if (!cancelled.signal.aborted) res.write(`${JSON.stringify(event)}\n`); };
        const refuse = (status: number, error: string, code?: string) => {
            const answer = { error, ...(code && { code }) };
            if (streaming) { send(answer); res.end(); } else res.status(status).json(answer);
        };
        const look = async (signals: FlipSignals, onProgress?: OnProgress) => {
            const market = await find(query, signals, { ...options, ...(onProgress && { onProgress }) }), source = flipSource(market);
            if (history && source && !market.sample) void remember(history, res.locals.account?.id, () => flipRecord(source.id, query, market, source.sellers, flipSettings(req.body.settings), new Date()));
            return { ...market, cards: pictured(market.cards) };
        };
        try {
            if (isNewQuery(query)) { const market = await fresh(); res.json({ ...market, cards: pictured(market.cards) }); return; }
            if (!streaming) { res.json(await look({ server, asked })); return; }
            running.set(id, stop);
            res.set({ "Content-Type": "application/x-ndjson", "X-Accel-Buffering": "no" });
            send({ id });
            send({ market: await look({ server, asked, stop: stop.signal }, progress => send({ progress: { ...progress, flips: pictured(progress.flips) } })) });
            res.end();
        } catch (error) {
            if (cancelled.signal.aborted) return;
            if (error instanceof ValueInputError || error instanceof SearchInterpretationError && error.status < 500) { refuse(400, error.message, "INPUT"); return; }
            // Stopped before anything was read, so there is nothing to keep.
            if (stop.signal.aborted) { refuse(409, "The search was stopped.", "STOPPED"); return; }
            console.error("Flip search failed", { kind: error instanceof Error ? error.name : "unknown" });
            refuse(502, "The flip search couldn't finish. Try again shortly.");
        } finally { running.delete(id); }
    });
    router.post("/stop", (req, res) => {
        running.get(String(req.body?.id))?.abort();
        res.status(204).end();
    });
    return router;
}
