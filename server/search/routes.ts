import { randomUUID } from "node:crypto";
import { Router, type Request, type RequestHandler, type Response } from "express";
import { EbayError, EbayAuthenticationError, ebayRateLimited, rateLimitMessage } from "../ebay/api.ts";
import { ebayBudgetFailure } from "../ebay/daily-budget.ts";
import { StorageUnavailableError } from "../storage/config.ts";
import { searchCards, SearchInputError, getSearchListingDetails } from "./card-search.ts";
import { prepareCardSearch } from "./plan.ts";
import { cardPeek } from "./catalog/card-peek.ts";
import { cardSets, setPictures } from "./catalog/card-sets.ts";
import { setCards, suggestWords } from "./catalog/suggest.ts";
import { rateLimit } from "../lib/hardening.ts";
import { SearchInterpretationError } from "./interpret.ts";
import { aiSpending, aiSpendingFailure, SearchCostLimitError } from "../ai/spending.ts";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { askListingQuestion } from "./listing-chat.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { browseSearchAllowance } from "../ebay/search-budget.ts";
import { withSearchFinish } from "./finish-choice.ts";
import { createPageSearches, type PageTurn } from "./page-searches.ts";
import { createSearchRuns, type SearchRunDependencies } from "./search-run.ts";
import type { RunPosition, SearchRunEvent, StreamHandover } from "../../shared/search-pipeline.ts";
import type { SearchAccess } from "../accounts/search-access.ts";
import { waitForRoute } from "./wait-for-route.ts";
import { createKeyedLock } from "../lib/keyed-lock.ts";

/** How long one connection follows a search. Azure ends a request after about four minutes. */
const FOLLOW_MS = 180_000;
/** A working search can say nothing for a while. An empty line this often tells the page the connection still lives. */
const PULSE_MS = 15_000;

export function cardSearchRoutes({ shutdownSignal, followMs = FOLLOW_MS, pulseMs = PULSE_MS, search = searchCards, prepare = prepareCardSearch, details = getSearchListingDetails, chat = askListingQuestion, peek = cardPeek, sets = cardSets, pictures = setPictures, suggest = suggestWords, cardsOf = setCards, withFinish = withSearchFinish,
    spending = id => aiSpending.summary(id), ebayCalls = id => withProviderContext({ searchId: id }, async () => (await browseSearchAllowance())?.used ?? 0), run, access, read }: {
    spending?: (searchId: string) => Promise<{ settledUsd: number; heldUsd: number }>;
    /** eBay Browse calls this search has used against the 5,000-a-day limit. */
    ebayCalls?: (searchId: string) => Promise<number>;
    shutdownSignal?: AbortSignal; followMs?: number; pulseMs?: number; search?: typeof searchCards; prepare?: typeof prepareCardSearch;
    details?: typeof getSearchListingDetails; peek?: typeof cardPeek; sets?: typeof cardSets; pictures?: typeof setPictures; suggest?: typeof suggestWords; cardsOf?: typeof setCards; chat?: typeof askListingQuestion; withFinish?: typeof withSearchFinish;
    run?: Partial<SearchRunDependencies>; access?: SearchAccess;
    /** Told what became of the words someone searched: why they weren't read, or null when they were. */
    read?: (owner: string | undefined, words: string, refusal: { reason: string; invalid: boolean } | null) => void } = {}) {
    const router = Router();
    const runs = createSearchRuns({ search, ...run }, shutdownSignal), pages = createPageSearches(runs);
    // This server route owns the interactive scope. Client fields/headers never
    // select a quota policy; hard daily admission remains in the transport.
    router.use((_req, _res, next) => withProviderContext({ browseMode: "interactive-card-search" }, next));
    // A page can lose the answer to its request, so it may not know the search's id yet, or whether it was accepted.
    router.use("/run/continue", (req, res, next) => {
        const ref = turnOf(req.body), owner = res.locals.account?.id, following = req.body?.follow === true;
        if (!ref) { next(); return; }
        if (following && pages.state(owner, ref) === "asking") { res.status(503).json({ error: "This search is still being accepted." }); return; }
        if (following && req.body.searchId === undefined) req.body.searchId = pages.find(owner, ref) ?? undefined;
        if (req.body.searchId === undefined && following || !pages.begin(owner, ref, { searchId: req.body.searchId })) {
            res.status(409).json({ error: "This search isn't running any more. Run it again." }); return;
        }
        whenAnswered(res, () => pages.refused(owner, ref));
        next();
    });
    // Work on an existing search belongs to the account that started it.
    router.use(["/chat", "/details", "/cost", "/run/continue"], async (req, res, next) => {
        try { if (!access || await access.allowed(res, req.body?.searchId)) { next(); return; } }
        catch { res.status(503).json({ error: "Your account could not be checked. Try again in a moment." }); return; }
        res.status(404).json({ error: "This search isn't available. Start a new search." });
    });
    router.post("/chat", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const cancelled = new AbortController();
        const abort = () => { if (!res.writableEnded) cancelled.abort(); };
        req.once("aborted", abort); res.once("close", abort);
        const signal = AbortSignal.any([cancelled.signal, AbortSignal.timeout(120_000), ...(shutdownSignal ? [shutdownSignal] : [])]);
        try {
            const result = await waitForRoute<unknown>(signal, () => chat(req.body, signal));
            if (!res.destroyed) res.json(result);
        }
        catch (error) {
            if (cancelled.signal.aborted || res.destroyed) return;
            if (!signal.aborted && aiSpendingFailure(error) instanceof SearchCostLimitError) {
                res.status(409).json({ failureScope: "limit", error: "This search has reached its spending limit. Your saved findings are still available." });
                return;
            }
            const invalid = error instanceof SearchInputError, guard = aiSpendingFailure(error), budget = ebayBudgetFailure(error);
            res.status(signal.aborted ? 504 : invalid ? 400 : (budget?.reason === "QUOTA" || ebayRateLimited(error)) ? 429 : 503).json({ error: signal.aborted
                ? "This analysis took too long. Your saved listing review is retained."
                : invalid ? error.message : ebayRateLimited(error) ? rateLimitMessage : guard ? "Analysis is paused by the app’s spending controls. Your saved results are retained."
                : budget ? budget.message : "The answer didn't load. Try again in a moment." });
        } finally { req.off("aborted", abort); res.off("close", abort); }
    });
    router.post("/details", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const cancelled = new AbortController();
        const abort = () => { if (!res.writableEnded) cancelled.abort(); };
        req.once("aborted", abort); res.once("close", abort);
        const signal = AbortSignal.any([cancelled.signal, AbortSignal.timeout(120_000), ...(shutdownSignal ? [shutdownSignal] : [])]);
        try { const result = await waitForRoute<unknown>(signal, () => details(req.body, signal)); if (!res.destroyed) res.json(result); }
        catch (error) {
            if (cancelled.signal.aborted || res.destroyed) return;
            const invalid = error instanceof SearchInputError, budget = ebayBudgetFailure(error);
            res.status(signal.aborted ? 504 : invalid ? 400 : (budget?.reason === "QUOTA" || ebayRateLimited(error)) ? 429 : 503).json({ error: signal.aborted
                ? "The listing check took too long. Your saved results are retained."
                : invalid ? error.message : ebayRateLimited(error) ? rateLimitMessage : budget ? budget.message : "The current listing details could not be loaded. Try again shortly.",
                failureScope: ebayRateLimited(error) || error instanceof StorageUnavailableError || error instanceof EbayAuthenticationError || budget ? "search" : "listing" });
        } finally { req.off("aborted", abort); res.off("close", abort); }
    });
    // What this search has cost so far: the user's meter after a search.
    router.post("/cost", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const searchId: unknown = req.body?.searchId;
        if (typeof searchId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(searchId)) {
            res.status(400).json({ error: "Choose a current search." }); return;
        }
        try {
            const [{ settledUsd, heldUsd }, calls] = await Promise.all([spending(searchId), ebayCalls(searchId).catch(() => null)]);
            res.json({ searchId, costUsd: settledUsd, pendingUsd: heldUsd, ebayCalls: calls });
        } catch { res.status(503).json({ error: "The search cost could not be read right now." }); }
    });
    // The card in the search box, for the pictures in its choices. Those are extras, so a failure is just no card.
    const peeks = rateLimit({ windowMs: 60_000, max: 120 }), fullPeeks = rateLimit({ windowMs: 60_000, max: 20 });
    const extra = (path: string, limit: RequestHandler, wait: (req: Request) => number, answer: (req: Request, signal: AbortSignal) => Promise<object>, none: object) => router.get(path, limit, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const gone = new AbortController();
        const leave = () => { if (!res.writableEnded) gone.abort(); };
        res.once("close", leave);
        const signal = AbortSignal.any([gone.signal, AbortSignal.timeout(wait(req)), ...(shutdownSignal ? [shutdownSignal] : [])]);
        try { const body = await waitForRoute(signal, () => answer(req, signal)); if (!res.destroyed) res.json(body); }
        catch (error) {
            if (res.destroyed) return;
            if (error instanceof SearchInputError) res.status(400).json({ error: error.message });
            else res.json(none);
        } finally { res.off("close", leave); }
    });
    extra("/peek", (req, res, next) => (req.query.full ? fullPeeks : peeks)(req, res, next), req => req.query.full ? 15_000 : 6_000, async (req, signal) => ({ card: await peek(req.query, signal) }), { card: null });
    // Every set the named card is in, to choose it by its picture.
    extra("/sets", rateLimit({ windowMs: 60_000, max: 60 }), () => 10_000, async (req, signal) => ({ cards: await sets(req.query, signal) }), { cards: [] });
    extra("/sets/pictures", rateLimit({ windowMs: 60_000, max: 20 }), () => 15_000, async (req, signal) => ({ pictures: await pictures(req.query, signal) }), { pictures: {} });
    // What finishes the word being typed, and one set's cards to pick from.
    extra("/suggest", rateLimit({ windowMs: 60_000, max: 120 }), () => 8_000, async (req, signal) => suggest(req.query, signal), { suggestions: [], partial: true });
    extra("/set-cards", rateLimit({ windowMs: 60_000, max: 60 }), () => 12_000, async (req, signal) => cardsOf(req.query, signal), { cards: [], partial: true });
    router.post("/interpret", async (req, res) => {
        res.set("Cache-Control", "no-store");
        // Reading a new search's words already ends the page's last one. The page can leave this one too, before or while they are read.
        const ref = turnOf(req.body), owner = res.locals.account?.id, stopped = () => res.status(409).json({ error: "This search was stopped." });
        if (ref && !pages.begin(owner, ref, { asking: false })) { stopped(); return; }
        const left = ref && pages.left(owner, ref);
        const cancelled = new AbortController();
        const abort = () => { if (!res.writableEnded) cancelled.abort(); };
        req.once("aborted", abort); res.once("close", abort);
        // Leave five seconds for the search response even after slow admission.
        const photoDeadline = AbortSignal.timeout(40_000);
        const signal = AbortSignal.any([cancelled.signal, ...(left ? [left] : []), AbortSignal.timeout(45_000), ...(shutdownSignal ? [shutdownSignal] : [])]);
        try {
            const input = req.body?.input;
            if (access && (typeof input !== "string" || !input.trim() || input.length > 240))
                throw new SearchInputError("Describe your card in 240 characters or fewer.");
            const permit = access ? await access.prepare(req, res, input) : randomUUID();
            if (typeof permit !== "string") { res.status(permit.status).json(permit.body); return; }
            signal.throwIfAborted();
            const result = await waitForRoute(signal, () => withProviderContext({ searchId: permit, feature: "find" },
                () => withAiUsageContext({ searchId: permit, find: true }, () => prepare(req.body, signal, photoDeadline))));
            read?.(res.locals.account?.id, input.trim(), null);
            if (!res.destroyed) res.json({ ...result, ...(access && { preparationId: permit }) });
        }
        catch (error) {
            if (cancelled.signal.aborted || res.destroyed) return;
            if (left?.aborted) { stopped(); return; }
            const guard = aiSpendingFailure(error);
            const invalid = error instanceof SearchInputError;
            const message = signal.aborted ? "Understanding this search took too long. Your details are preserved; try again."
                : invalid ? error.message
                : guard instanceof SearchCostLimitError ? "The card lookup limit has been reached. Choose a previously matched card or try again after midnight Central."
                : guard ? "Search is paused by the app’s spending controls. Your search details are preserved."
                : error instanceof StorageUnavailableError ? "Saved storage is unavailable. Search has stopped to protect your request history."
                : error instanceof SearchInterpretationError ? error.message
                : "The card description could not be understood right now. Try a card name, with the other details in the fields below.";
            const words: unknown = req.body?.input;
            if (typeof words === "string" && words.trim() && words.length <= 240)
                read?.(res.locals.account?.id, words.trim(), { reason: message, invalid: invalid || error instanceof SearchInterpretationError && error.status === 422 });
            res.status(signal.aborted ? 504 : invalid ? 400 : 503).json({ error: message });
        } finally { req.off("aborted", abort); res.off("close", abort); }
    });
    /** Legacy discovery cannot share a stream. A matching repeat on /run
     * is only eligible to watch, never permission to restart a search. */
    async function admitSearch(req: Request, res: Response, streaming = false) {
        const preparationId: unknown = access && req.body?.preparationId;
        const prepared = typeof preparationId === "string";
        const searchId = prepared ? preparationId : randomUUID();
        try {
            const admitted = await access?.begin(req, res, searchId, req.body, prepared, streaming);
            if (admitted !== undefined && typeof admitted !== "string") {
                if (streaming && prepared && validSearchId(admitted.sameSearchId))
                    return { searchId: admitted.sameSearchId, duplicate: admitted };
                res.status(admitted.status).json(admitted.body);
                return null;
            }
            return { searchId: admitted || searchId };
        } catch {
            res.status(503).json({ error: "Your searches could not be checked. Try again in a moment." });
            return null;
        }
    }
    /** Send a run's events as NDJSON. Closing the connection stops watching, not the search. */
    async function streamRun(req: Request, res: Response, searchId: string, from?: RunPosition) {
        if (res.destroyed || res.writableEnded) return;
        res.set({ "Content-Type": "application/x-ndjson", "X-Accel-Buffering": "no", "X-Search-Id": searchId });
        res.flushHeaders();
        const since = Date.now();
        const send = (event: SearchRunEvent | StreamHandover) => { if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(event) + "\n"); };
        const watching = runs.watch(searchId, send, from);
        if (!watching) { send({ type: "error", message: "This search has expired. Run it again." }); res.end(); return; }
        const closed = new Promise<void>(resolve => { req.once("close", resolve); res.once("close", resolve); });
        let timer: NodeJS.Timeout | undefined;
        const handover = new Promise<"handover">(resolve => { timer = setTimeout(resolve, followMs, "handover"); });
        const pulse = setInterval(() => { if (!res.destroyed && !res.writableEnded) res.write("\n"); }, pulseMs);
        const ended = await Promise.race([watching.done.then(() => "finished" as const), closed.then(() => "left" as const), handover]);
        // Tells a page that lost its search from a search that never finished.
        console.info("search-watch", JSON.stringify({ searchId, ended, seconds: Math.round((Date.now() - since) / 1000) }));
        clearTimeout(timer); clearInterval(pulse);
        watching.close();
        // Nothing can be added between closing the listener and reading the place.
        const next = ended === "handover" ? runs.position(searchId) : null;
        if (next) send({ type: "reconnect", searchId, from: next });
        if (!res.destroyed && !res.writableEnded) res.end();
    }
    const validSearchId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
    /** Also when the page has closed by then, which "finish" never tells of. */
    const whenAnswered = (res: Response, done: () => void) => { const end = res.end; res.end = ((...args: Parameters<typeof end>) => { done(); return end.apply(res, args); }) as typeof end; };
    const turnOf = (body: any): PageTurn | undefined => validSearchId(body?.page) && Number.isSafeInteger(body.turn) && body.turn > 0 ? { page: body.page, turn: body.turn } : undefined;
    const validPosition = (value: any): value is RunPosition => typeof value?.run === "string" && Number.isSafeInteger(value.after) && value.after >= 0;
    // Only serialize admission through registration. Waiting for the first
    // stream to finish here would keep the other panes from seeing progress.
    const register = createKeyedLock();
    router.post("/run", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const permit = req.body?.preparationId, owner = res.locals.account?.id;
        const ref = turnOf(req.body);
        if (req.body) { delete req.body.page; delete req.body.turn; }
        if (ref) { pages.begin(owner, ref); whenAnswered(res, () => pages.refused(owner, ref)); }
        const wanted = () => !ref || pages.wanted(owner, ref);
        try { req.body = await withFinish(req.body, shutdownSignal); }
        catch (error) {
            const asks = error instanceof SearchInputError;
            res.status(asks ? 400 : 503).json({ error: asks ? error.message : "The search could not start. Try again." });
            return;
        }
        const stopped = () => {
            if (wanted()) return false;
            res.status(409).json({ error: "This search was stopped." });
            return true;
        };
        const start = async () => {
            if (stopped()) return null;
            // A second press while the same search works watches it instead of paying for it twice.
            for (const searchId of runs.working(req.body)) {
                if (access && !await access.allowed(res, searchId).catch(() => false)) continue;
                await runs.redactSellers(searchId);
                if (runs.working(req.body).includes(searchId)) return { searchId };
            }
            const ticket = await admitSearch(req, res, true);
            // Stop can arrive while the search is being admitted.
            if (ticket && stopped()) return null;
            if (ticket && !ticket.duplicate) await runs.start(ticket.searchId, {
                kind: "new", criteria: req.body, prepared: !!access && validSearchId(permit),
            }, wanted);
            return ticket;
        };
        const ticket = await register(owner ?? "local", start);
        if (!ticket) return;
        pages.took(owner, ref, ticket.searchId);
        if (stopped()) return;
        if (ticket.duplicate) {
            try {
                const ready = await runs.prepareDuplicateWatch(ticket.searchId);
                if (!ready?.()) { res.status(ticket.duplicate.status).json(ticket.duplicate.body); return; }
            } catch {
                res.status(503).json({ error: "This search could not be reopened safely. Try again shortly." });
                return;
            }
        }
        await streamRun(req, res, ticket.searchId);
    });
    // Reattach after a refresh, choose a printing, or retry unfinished checks.
    router.post("/run/continue", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const { searchId, selected, from, follow } = req.body ?? {};
        if (!validSearchId(searchId) || selected !== undefined && typeof selected !== "string" || from !== undefined && !validPosition(from)) { res.status(400).json({ error: "Choose a current search." }); return; }
        await runs.redactSellers(searchId);
        const ref = turnOf(req.body), owner = res.locals.account?.id, wanted = () => !ref || pages.wanted(owner, ref);
        const stopped = () => { if (wanted()) return false; res.status(409).json({ error: "This search was stopped." }); return true; };
        // Stop can arrive while this is still being accepted.
        if (stopped()) return;
        // A follower changing connections only reads on. Even a run that ended partial meanwhile must not start again.
        const following = from !== undefined && runs.holds(searchId, from);
        // After a lost connection, or with a place this server doesn't hold, the page asks only to watch again. If the run is gone, the person decides whether to resume it, so the request the page was looking for may not start late.
        if ((follow === true || from !== undefined || ref && pages.state(owner, ref) === "answered") && !following) {
            if (!runs.position(searchId)) { if (ref) pages.end(owner, ref); res.status(409).json({ error: "This search is no longer running." }); return; }
            pages.took(owner, ref, searchId);
            await streamRun(req, res, searchId);
            return;
        }
        if (!following && (selected !== undefined || !runs.replayable(searchId))) await runs.start(searchId, { kind: "continue", ...(selected !== undefined && { selected }) }, wanted);
        if (stopped()) return;
        pages.took(owner, ref, searchId);
        await streamRun(req, res, searchId, following ? from : undefined);
    });
    router.post("/run/stop", async (req, res) => {
        const searchId: unknown = req.body?.searchId, ref = turnOf(req.body);
        // A page's own count needs no check: it belongs to the account asking.
        if (ref) { pages.end(res.locals.account?.id, ref); res.status(204).end(); return; }
        try {
            if (access && !await access.allowed(res, searchId)) { res.status(404).json({ error: "This search isn't available. Start a new search." }); return; }
        } catch { res.status(503).json({ error: "Your account could not be checked. Try again in a moment." }); return; }
        if (!validSearchId(searchId)) { res.status(400).json({ error: "Choose a current search." }); return; }
        pages.endUnnamed(searchId);
        res.status(204).end();
    });
    router.post("/", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const cancelled = new AbortController();
        const abort = () => { if (!res.writableEnded) cancelled.abort(); };
        req.once("aborted", abort);
        res.once("close", abort);
        const timeout = AbortSignal.timeout(120_000);
        const signal = AbortSignal.any([cancelled.signal, timeout, ...(shutdownSignal ? [shutdownSignal] : [])]);
        const streaming = req.accepts(["application/x-ndjson", "application/json"]) === "application/x-ndjson" && req.get("Accept")?.includes("application/x-ndjson");
        const ticket = await admitSearch(req, res);
        if (!ticket) { req.off("aborted", abort); res.off("close", abort); return; }
        const { searchId } = ticket;
        const emit = async (value: unknown) => {
            signal.throwIfAborted();
            // Headers go out with the first batch; setting them again throws.
            if (!res.headersSent) res.set("Content-Type", "application/x-ndjson");
            res.write(`${JSON.stringify(value)}\n`);
        };
        try {
            const result = await waitForRoute(signal, () => withProviderContext({ searchId, feature: "find" },
                () => withAiUsageContext({ searchId, find: true }, () => search(req.body, signal,
                    streaming ? batch => emit({ type: "batch", data: batch }) : undefined, { searchId }))));
            // A search that finds no copies still counts as a search.
            if (!res.destroyed) {
                if (streaming) { await emit({ type: "complete", data: result }); res.end(); }
                else res.json(result);
            }
        }
        catch (error) {
            console.error("Listing retrieval failed", { name: error instanceof Error ? error.name : "UnknownError",
                message: error instanceof Error ? error.message : "Unknown search error", timeout: timeout.aborted });
            const reason = timeout.aborted ? "timeout" : error instanceof StorageUnavailableError ? "storage"
                : ebayRateLimited(error) ? "ebay-rate-limited" : ebayBudgetFailure(error) ? "ebay-budget" : error instanceof EbayError || error instanceof EbayAuthenticationError ? "ebay-page-failed" : "unknown";
            if (cancelled.signal.aborted || res.destroyed) return;
            if (res.headersSent) {
                res.write(`${JSON.stringify({ type: "error", reason, error: "Listing retrieval could not finish. Earlier listings are retained." })}\n`);
                res.end(); return;
            }
            if (signal.aborted) { res.status(504).json({ error: "This search took too long. Try a more specific card name and number." }); return; }
            const budget = ebayBudgetFailure(error);
            const status = error instanceof SearchInputError ? 400 : (budget?.reason === "QUOTA" || ebayRateLimited(error)) ? 429 : 503;
            const message = error instanceof SearchInputError ? error.message : error instanceof EbayAuthenticationError ? "eBay search is not connected. Check the app’s eBay application credentials."
                : ebayRateLimited(error) ? "eBay is temporarily limiting listing searches. Try again later."
                : budget ? budget.message : error instanceof StorageUnavailableError ? "Saved storage is unavailable. Search has stopped to protect your request history."
                : "eBay could not complete this search. Please try again shortly.";
            res.status(status).json({ error: message });
        } finally { req.off("aborted", abort); res.off("close", abort); }
    });
    return router;
}
