import { randomUUID } from "node:crypto";
import { Router } from "express";
import { EbayError, EbayAuthenticationError, ebayRateLimited, rateLimitMessage } from "../ebay/api.ts";
import { ebayBudgetFailure } from "../ebay/daily-budget.ts";
import { StorageUnavailableError } from "../storage/config.ts";
import { searchCards, SearchInputError, getSearchListingDetails } from "./card-search.ts";
import { prepareCardSearch } from "./plan.ts";
import { SearchInterpretationError } from "./interpret.ts";
import { aiSpending, aiSpendingFailure, SearchCostLimitError } from "../ai/spending.ts";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { reviewListing, ListingReviewError, refreshListingOffer } from "./listing-review.ts";
import { askListingQuestion } from "./listing-chat.ts";
import { evaluateCurrentDeals } from "./deal-evaluation.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { admitSearchReview, loadGradedInventory } from "./search-work-plan.ts";
import { selectGradedOffers } from "./graded/run.ts";
import type { GradedStreamEvent } from "../../shared/graded-queue.ts";
import type { SearchAccess } from "../accounts/search-access.ts";

// The HTTP deadline must finish even when a dependency does not reject on
// abort. Accepted provider work may still finish its own durable accounting;
// the race handles its eventual result/rejection without sending it twice.
async function waitForRoute<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    let onAbort!: () => void;
    const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
        const result = await Promise.race([work(), aborted]);
        signal.throwIfAborted();
        return result;
    } finally { signal.removeEventListener("abort", onAbort); }
}

export function cardSearchRoutes({ shutdownSignal, search = searchCards, prepare = prepareCardSearch, review = reviewListing, details = getSearchListingDetails, refresh = refreshListingOffer, chat = askListingQuestion, deals = evaluateCurrentDeals,
    admitReview = review === reviewListing ? admitSearchReview : undefined, graded = selectGradedOffers, spending = id => aiSpending.summary(id), access }: {
    graded?: typeof selectGradedOffers; spending?: (searchId: string) => Promise<{ settledUsd: number; heldUsd: number }>;
    shutdownSignal?: AbortSignal; search?: typeof searchCards; prepare?: typeof prepareCardSearch; review?: typeof reviewListing;
    details?: typeof getSearchListingDetails; refresh?: typeof refreshListingOffer; chat?: typeof askListingQuestion; deals?: typeof evaluateCurrentDeals;
    admitReview?: typeof admitSearchReview; access?: SearchAccess } = {}) {
    const router = Router();
    // This server route owns the interactive scope. Client fields/headers never
    // select a quota policy; hard daily admission remains in the transport.
    router.use((_req, _res, next) => withProviderContext({ browseMode: "interactive-card-search" }, next));
    // Work on an existing search belongs to the account that started it.
    router.use(["/chat", "/deals", "/details", "/refresh", "/review", "/graded", "/cost"], async (req, res, next) => {
        try { if (!access || await access.allowed(res, req.body?.searchId)) { next(); return; } }
        catch { res.status(503).json({ error: "Your account could not be checked. Try again in a moment." }); return; }
        res.status(404).json({ error: "This search isn't available. Start a new search." });
    });
    router.post(["/graded", "/graded/inventory"], async (req, res) => {
        res.set("Cache-Control", "no-store");
        const id = req.body?.searchId;
        // Everything about the queue comes from the saved search.
        if (typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id) || Object.keys(req.body).length !== 1) {
            res.status(400).json({ error: "Choose a saved graded search." }); return;
        }
        const cancelled = new AbortController();
        const abort = () => { if (!res.writableEnded) cancelled.abort(); };
        req.once("aborted", abort); res.once("close", abort);
        const signal = shutdownSignal ? AbortSignal.any([cancelled.signal, shutdownSignal]) : cancelled.signal;
        const send = (event: GradedStreamEvent) => {
            if (!res.destroyed && !res.writableEnded && !signal.aborted) res.write(JSON.stringify(event) + "\n");
        };
        try {
            if (req.path.endsWith("/inventory")) {
                const { data, criteria } = await loadGradedInventory(id);
                if (!res.destroyed) res.json({ data, criteria });
                return;
            }
            res.set({ "Content-Type": "application/x-ndjson", "X-Accel-Buffering": "no" });
            const outcome = await withProviderContext({ searchId: id }, () => graded(id, send, signal));
            send({ type: "complete", outcome });
        } catch (error) {
            if (signal.aborted || res.destroyed) return;
            const invalid = error instanceof SearchInputError;
            const message = invalid ? error.message : ebayRateLimited(error) ? rateLimitMessage :
                ebayBudgetFailure(error)?.message ?? (aiSpendingFailure(error) ? "Photo checks paused by spending controls." :
                    "The comparison was interrupted. Continue to reuse completed checks.");
            if (res.headersSent) send({ type: "error", message });
            else res.status(invalid ? 400 : 503).type("application/json").json({ error: message });
        } finally {
            req.off("aborted", abort); res.off("close", abort);
            if (!res.destroyed && !res.writableEnded) res.end();
        }
    });
    for (const [route, action] of [["/chat", chat], ["/deals", deals]] as const) router.post(route, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const cancelled = new AbortController();
        const abort = () => { if (!res.writableEnded) cancelled.abort(); };
        req.once("aborted", abort); res.once("close", abort);
        const signal = AbortSignal.any([cancelled.signal, AbortSignal.timeout(120_000), ...(shutdownSignal ? [shutdownSignal] : [])]);
        try {
            // A comparison with nothing to recommend still counts as a search.
            const result = await waitForRoute<unknown>(signal, () => action(req.body, signal));
            if (!res.destroyed) res.json(result);
        }
        catch (error) {
            if (cancelled.signal.aborted || res.destroyed) return;
            if (!signal.aborted && aiSpendingFailure(error) instanceof SearchCostLimitError) {
                res.status(409).json({ failureScope: "limit", error: route === "/chat"
                    ? "This search has reached its spending limit. Your saved findings are still available."
                    : "The remaining search budget could not cover the final comparison." });
                return;
            }
            if (route === "/deals") console.error("Deal comparison failed", {
                name: error instanceof Error ? error.constructor.name : "UnknownError",
                message: error instanceof Error ? error.message : "Unknown comparison error",
            });
            const invalid = error instanceof SearchInputError, guard = aiSpendingFailure(error), budget = ebayBudgetFailure(error);
            res.status(signal.aborted ? 504 : invalid ? 400 : (budget?.reason === "QUOTA" || ebayRateLimited(error)) ? 429 : 503).json({ error: signal.aborted
                ? "This analysis took too long. Your saved listing review is retained."
                : invalid ? error.message : ebayRateLimited(error) ? rateLimitMessage : guard ? "Analysis is paused by the app’s spending controls. Your saved results are retained."
                : budget ? budget.message : route === "/chat" ? "The card answer could not finish. Your review is unchanged. Try again shortly."
                : "The deal comparison could not finish. Your reviewed listings remain available." });
        } finally { req.off("aborted", abort); res.off("close", abort); }
    });
    for (const [route, action] of [["/details", details], ["/refresh", refresh]] as const) router.post(route, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const cancelled = new AbortController();
        const abort = () => { if (!res.writableEnded) cancelled.abort(); };
        req.once("aborted", abort); res.once("close", abort);
        const signal = AbortSignal.any([cancelled.signal, AbortSignal.timeout(120_000), ...(shutdownSignal ? [shutdownSignal] : [])]);
        try { const result = await waitForRoute<unknown>(signal, () => action(req.body, signal)); if (!res.destroyed) res.json(result); }
        catch (error) {
            if (cancelled.signal.aborted || res.destroyed) return;
            const invalid = error instanceof SearchInputError, budget = ebayBudgetFailure(error);
            res.status(signal.aborted ? 504 : invalid ? 400 : (budget?.reason === "QUOTA" || ebayRateLimited(error)) ? 429 : 503).json({ error: signal.aborted
                ? "The listing check took too long. Your saved results are retained."
                : invalid ? error.message : ebayRateLimited(error) ? rateLimitMessage : budget ? budget.message : "The current listing details could not be loaded. Try again shortly.",
                failureScope: ebayRateLimited(error) || error instanceof StorageUnavailableError || error instanceof EbayAuthenticationError || budget ? "search" : "listing" });
        } finally { req.off("aborted", abort); res.off("close", abort); }
    });
    router.post("/review", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const cancelled = new AbortController();
        const abort = () => { if (!res.writableEnded) cancelled.abort(); };
        req.once("aborted", abort); res.once("close", abort);
        const signal = AbortSignal.any([cancelled.signal, AbortSignal.timeout(120_000), ...(shutdownSignal ? [shutdownSignal] : [])]);
        try { const result = await waitForRoute(signal, async () => { await admitReview?.(req.body, signal); signal.throwIfAborted(); return review(req.body, signal); }); if (!res.destroyed) res.json(result); }
        catch (error) {
            if (cancelled.signal.aborted || res.destroyed) return;
            const invalid = error instanceof SearchInputError, guard = aiSpendingFailure(error), budget = ebayBudgetFailure(error);
            if (!signal.aborted && guard instanceof SearchCostLimitError) {
                res.status(409).json({ failureScope: "limit", error: "The photo review budget has been reached." });
                return;
            }
            // Log only classification and local identifiers; never provider bodies or credentials.
            console.error("Card review failed", { searchId: req.body?.searchId, listingId: req.body?.listingId,
                mode: req.body?.mode, category: error instanceof Error ? error.name : "UnknownError", timeout: signal.aborted });
            res.status(signal.aborted ? 504 : invalid ? 400 : (budget?.reason === "QUOTA" || ebayRateLimited(error)) ? 429 : 503).json({ error: signal.aborted
                ? "This photo review took too long. Your search results are unchanged."
                : invalid ? error.message : ebayRateLimited(error) ? rateLimitMessage : guard ? "Photo checks are paused by the app’s spending controls. Your search results are unchanged."
                : budget ? budget.message : error instanceof ListingReviewError ? error.message
                : error instanceof StorageUnavailableError ? "Saved evidence could not be read safely. Completed reviews are retained."
                : "This listing could not be reviewed. Other listings can continue.",
                failureScope: guard ? guard.scope ?? "search" : ebayRateLimited(error) || budget || error instanceof StorageUnavailableError || error instanceof EbayAuthenticationError ? "search" : "listing" });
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
            const { settledUsd, heldUsd } = await spending(searchId);
            res.json({ searchId, costUsd: settledUsd, pendingUsd: heldUsd });
        } catch { res.status(503).json({ error: "The search cost could not be read right now." }); }
    });
    router.post("/interpret", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const cancelled = new AbortController();
        const abort = () => { if (!res.writableEnded) cancelled.abort(); };
        req.once("aborted", abort); res.once("close", abort);
        const signal = AbortSignal.any([cancelled.signal, AbortSignal.timeout(45_000), ...(shutdownSignal ? [shutdownSignal] : [])]);
        try {
            const input = req.body?.input;
            if (access && (typeof input !== "string" || !input.trim() || input.length > 240))
                throw new SearchInputError("Describe your card in 240 characters or fewer.");
            const permit = access ? await access.prepare(req, res, input) : randomUUID();
            if (typeof permit !== "string") { res.status(permit.status).json(permit.body); return; }
            signal.throwIfAborted();
            const result = await waitForRoute(signal, () => withAiUsageContext({ searchId: permit }, () => prepare(req.body, signal)));
            if (!res.destroyed) res.json({ ...result, ...(access && { preparationId: permit }) });
        }
        catch (error) {
            if (cancelled.signal.aborted || res.destroyed) return;
            const guard = aiSpendingFailure(error);
            const invalid = error instanceof SearchInputError;
            const message = signal.aborted ? "Understanding this search took too long. Your details are preserved; try again."
                : invalid ? error.message
                : guard instanceof SearchCostLimitError ? "The card lookup limit has been reached. Choose a previously matched card or try again after midnight Central."
                : guard ? "Search is paused by the app’s spending controls. Your search details are preserved."
                : error instanceof StorageUnavailableError ? "Saved storage is unavailable. Search has stopped to protect your request history."
                : error instanceof SearchInterpretationError ? error.message
                : "The card description could not be understood right now. Try a card name, with the other details in the fields below.";
            res.status(signal.aborted ? 504 : invalid ? 400 : 503).json({ error: message });
        } finally { req.off("aborted", abort); res.off("close", abort); }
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
        const preparationId: unknown = access && req.body?.preparationId;
        const prepared = typeof preparationId === "string";
        let searchId = prepared ? preparationId : randomUUID();
        try {
            const admitted = await access?.begin(req, res, searchId, req.body, prepared);
            if (admitted !== undefined && typeof admitted !== "string") {
                req.off("aborted", abort); res.off("close", abort);
                res.status(admitted.status).json(admitted.body);
                return;
            }
            if (admitted) searchId = admitted;
        } catch {
            req.off("aborted", abort); res.off("close", abort);
            res.status(503).json({ error: "Your searches could not be checked. Try again in a moment." });
            return;
        }
        const emit = async (value: unknown) => {
            signal.throwIfAborted();
            // Headers go out with the first batch; setting them again throws.
            if (!res.headersSent) res.set("Content-Type", "application/x-ndjson");
            res.write(`${JSON.stringify(value)}\n`);
        };
        try {
            const result = await waitForRoute(signal, () => search(req.body, signal,
                streaming ? batch => emit({ type: "batch", data: batch }) : undefined, { searchId }));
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
