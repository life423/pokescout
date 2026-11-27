import { Router } from "express";
import { EbayAuthenticationError } from "../ebay/api.ts";
import { ebayBudgetFailure } from "../ebay/daily-budget.ts";
import { StorageUnavailableError } from "../storage/config.ts";
import { searchCards, SearchInputError, getSearchListingDetails } from "./card-search.ts";
import { prepareCardSearch } from "./plan.ts";
import { SearchInterpretationError } from "./interpret.ts";
import { aiSpendingFailure } from "../ai/spending.ts";
import { reviewListing, ListingReviewError, refreshListingOffer } from "./listing-review.ts";
import { askListingQuestion } from "./listing-chat.ts";
import { evaluateCurrentDeals } from "./deal-evaluation.ts";
import { withProviderContext } from "../lib/provider-context.ts";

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

export function cardSearchRoutes({ shutdownSignal, search = searchCards, prepare = prepareCardSearch, review = reviewListing, details = getSearchListingDetails, refresh = refreshListingOffer, chat = askListingQuestion, deals = evaluateCurrentDeals }: {
    shutdownSignal?: AbortSignal; search?: typeof searchCards; prepare?: typeof prepareCardSearch; review?: typeof reviewListing;
    details?: typeof getSearchListingDetails; refresh?: typeof refreshListingOffer; chat?: typeof askListingQuestion; deals?: typeof evaluateCurrentDeals } = {}) {
    const router = Router();
    // This server route owns the interactive scope. Client fields/headers never
    // select a quota policy; hard daily admission remains in the transport.
    router.use((_req, _res, next) => withProviderContext({ browseMode: "interactive-card-search" }, next));
    for (const [route, action] of [["/chat", chat], ["/deals", deals]] as const) router.post(route, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const cancelled = new AbortController();
        const abort = () => { if (!res.writableEnded) cancelled.abort(); };
        req.once("aborted", abort); res.once("close", abort);
        const signal = AbortSignal.any([cancelled.signal, AbortSignal.timeout(120_000), ...(shutdownSignal ? [shutdownSignal] : [])]);
        try { const result = await waitForRoute<unknown>(signal, () => action(req.body, signal)); if (!res.destroyed) res.json(result); }
        catch (error) {
            if (cancelled.signal.aborted || res.destroyed) return;
            const invalid = error instanceof SearchInputError, guard = aiSpendingFailure(error), budget = ebayBudgetFailure(error);
            res.status(signal.aborted ? 504 : invalid ? 400 : budget?.reason === "QUOTA" ? 429 : 503).json({ error: signal.aborted
                ? "This analysis took too long. Your saved listing review is retained."
                : invalid ? error.message : guard ? "AI analysis is stopped by the app’s existing spending controls. Your saved results are retained."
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
            res.status(signal.aborted ? 504 : invalid ? 400 : budget?.reason === "QUOTA" ? 429 : 503).json({ error: signal.aborted
                ? "The listing check took too long. Your saved results are retained."
                : invalid ? error.message : budget ? budget.message : "The current listing details could not be loaded. Try again shortly." });
        } finally { req.off("aborted", abort); res.off("close", abort); }
    });
    router.post("/review", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const cancelled = new AbortController();
        const abort = () => { if (!res.writableEnded) cancelled.abort(); };
        req.once("aborted", abort); res.once("close", abort);
        const signal = AbortSignal.any([cancelled.signal, AbortSignal.timeout(120_000), ...(shutdownSignal ? [shutdownSignal] : [])]);
        try { const result = await waitForRoute(signal, () => review(req.body, signal)); if (!res.destroyed) res.json(result); }
        catch (error) {
            if (cancelled.signal.aborted || res.destroyed) return;
            const invalid = error instanceof SearchInputError, guard = aiSpendingFailure(error), budget = ebayBudgetFailure(error);
            res.status(signal.aborted ? 504 : invalid ? 400 : budget?.reason === "QUOTA" ? 429 : 503).json({ error: signal.aborted
                ? "This photo review took too long. Your search results are unchanged."
                : invalid ? error.message : guard ? "Photo review is stopped by the app’s existing AI spending controls. Your search results are unchanged."
                : budget ? budget.message : error instanceof ListingReviewError ? error.message
                : "The title and photos could not be reviewed right now. Your search results are unchanged." });
        } finally { req.off("aborted", abort); res.off("close", abort); }
    });
    router.post("/interpret", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const cancelled = new AbortController();
        const abort = () => { if (!res.writableEnded) cancelled.abort(); };
        req.once("aborted", abort); res.once("close", abort);
        const signal = AbortSignal.any([cancelled.signal, AbortSignal.timeout(45_000), ...(shutdownSignal ? [shutdownSignal] : [])]);
        try { const result = await waitForRoute(signal, () => prepare(req.body, signal)); if (!res.destroyed) res.json(result); }
        catch (error) {
            if (cancelled.signal.aborted || res.destroyed) return;
            const guard = aiSpendingFailure(error);
            const invalid = error instanceof SearchInputError;
            const message = signal.aborted ? "Understanding this search took too long. Try again or enter a card name and its details manually."
                : invalid ? error.message
                : guard ? "AI search is stopped by the app’s existing spending controls. You can still search by card name and fill in the details."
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
        const signal = AbortSignal.any([cancelled.signal, AbortSignal.timeout(120_000), ...(shutdownSignal ? [shutdownSignal] : [])]);
        try { const result = await waitForRoute(signal, () => search(req.body, signal)); if (!res.destroyed) res.json(result); }
        catch (error) {
            if (cancelled.signal.aborted || res.destroyed) return;
            if (signal.aborted) { res.status(504).json({ error: "This search took too long. Try a more specific card name and number." }); return; }
            const budget = ebayBudgetFailure(error);
            const status = error instanceof SearchInputError ? 400 : budget?.reason === "QUOTA" ? 429 : 503;
            const message = error instanceof SearchInputError ? error.message : error instanceof EbayAuthenticationError ? "eBay search is not connected. Check the app’s eBay application credentials."
                : budget ? budget.message : error instanceof StorageUnavailableError ? "Saved storage is unavailable. Search has stopped to protect your request history."
                : "eBay could not complete this search. Please try again shortly.";
            res.status(status).json({ error: message });
        } finally { req.off("aborted", abort); res.off("close", abort); }
    });
    return router;
}
