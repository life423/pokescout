import { confirmScan, observe } from "../db/observations.ts";
import type { QuoteProjection } from "./final-quote.ts";
import { savedPictures } from "../db/saved-card-pictures.ts";
import { Router, type Request, type Response } from "express";
import { CardScanUnreadable, readCardPhoto, scanForValue } from "./scan.ts";
import { pkmnPricesCreditsLeft } from "../lib/provider-usage.ts";
import { isAdmin } from "../accounts/unlimited.ts";
import { aiSpendingFailure } from "../ai/spending.ts";
import { PricingProviderError } from "../pricing/errors.ts";
import { PriceResearchBudgetError } from "../pricing/research-budget.ts";
import { CONDITION_CODES, type ConditionCode } from "../../shared/photo-grade.ts";
import type { CardValue, ValueTarget } from "../../shared/market-value.ts";
import type { ListedCard } from "../../shared/movers/types.ts";
import { cardPrices, cardVolume, conditionHistory, findCardForValue, findListedCard, printingOptions, valueCard, ValueInputError, waitingPhotos, withPhotos, type PrintingOption } from "./service.ts";
import { SearchInterpretationError } from "../search/interpret.ts";
import { SearchInputError } from "../search/card-search.ts";
import { valueRecord } from "../history/record.ts";
import { remember, type PastSearches } from "../history/store.ts";

// POST /api/value             { catalogId, finish?, firstEdition?, target, remember? }   one card's value and every sale behind it
//                             `older` reads the next older sales first; `salesLater` buys none (Movers' search box)
//                             (`remember`: the person looked it up on Check value, so it joins their history)
// GET  /api/value/prices      ?catalogId&finish&firstEdition                TCGplayer's prices alone, at once, while the sales are read
// POST /api/value/find        { input, card? }                             free text read the way Find a card reads it, or the exact card Movers listed
// POST /api/value/printings   { name, number?, set? }                      the printings a card could be
// POST /api/value/scan         { photo }                                    one front photo read for the card and its printings (no condition call)
// GET  /api/value/volume      ?catalogId&finish&graded&days              daily sale counts for the trend graph
// GET  /api/value/history     ?catalogId&finish&condition&days           TCGplayer's daily price for one condition, for the trend graph

const FINISHES = ["holo", "reverse-holo", "non-holo"] as const;
type Finish = typeof FINISHES[number];

export function parseTarget(input: unknown): ValueTarget | null {
    if (!input || typeof input !== "object") return null;
    const value = input as Record<string, unknown>;
    if (value.kind === "raw") return value.condition === "any" || CONDITION_CODES.includes(value.condition as ConditionCode) ? { kind: "raw", condition: value.condition as ConditionCode | "any" } : null;
    if (value.kind !== "graded" || !["PSA", "CGC", "BGS", "SGC"].includes(value.grader as string)) return null;
    const grade = String(value.grade ?? "");
    if (!/^(?:10|[1-9](?:\.5)?)$/.test(grade)) return null;
    const qualifier = value.qualifier == null ? null : value.qualifier;
    if (qualifier !== null && !(grade === "10" && ((qualifier === "Pristine" && value.grader === "CGC") || (qualifier === "Black Label" && value.grader === "BGS")))) return null;
    return { kind: "graded", grader: value.grader as "PSA", grade, qualifier: qualifier as "Pristine" | null };
}

function listedCard(input: unknown): ListedCard | null {
    const { tcgplayerId, printing } = (input ?? {}) as Record<string, unknown>;
    return typeof tcgplayerId === "string" && /^\d{1,16}$/.test(tcgplayerId) && typeof printing === "string" && printing.length <= 80 ? { tcgplayerId, printing } : null;
}

function failure(res: Response, error: unknown, signal: AbortSignal) {
    if (signal.aborted) return;
    if (error instanceof ValueInputError) { res.status(400).json({ error: error.message }); return; }
    if (error instanceof PricingProviderError) {
        res.status(error.kind === "CONFIG" ? 503 : 429).json({ error: error.kind === "CREDITS" ? PROVIDER_OUT : "Prices are busy right now. Try again in a minute.", retryAt: error.retryAt ?? null });
        return;
    }
    const spending = aiSpendingFailure(error);
    if (spending) { res.status(503).json({ error: spending.message }); return; }
    // The per-lookup credit cap (service.ts CREDIT_CAPS) is a backstop: a normal lookup stays under it.
    if (error instanceof PriceResearchBudgetError && error.reason === "LIMIT") { console.error("Card value hit its credit cap:", error.message); res.status(429).json({ error: "This lookup reached its price-credit cap, so it stopped instead of spending more." }); return; }
    if (error instanceof PriceResearchBudgetError) { res.status(503).json({ error: "Prices could not be checked. Try again shortly." }); return; }
    console.error("Card value failed:", error instanceof Error ? error.message : error);
    res.status(502).json({ error: "The value could not be worked out right now. Try again shortly." });
}

/** PKMNPrices' own daily limit, shared by the whole app (not any one account's): said plainly, since it is the service that's out. */
export const PROVIDER_OUT = "PKMNPrices, the price service behind these numbers, has used up its daily allowance for the whole app. New lookups come back at 6 PM Central; cards already looked up still show.";
// Value lookups for everyone but the admin stop while PKMNPrices has fewer than this many credits left today, so deal
// searches and grading keep a reserve. The admin is never held back by the daily reserve.
// The per-lookup limit still applies to everyone, including on a sales backfill.
export const VALUE_CREDIT_RESERVE = 2_000;

/** How long the choices wait for their pictures: ones already checked are in by then, and the page gets everything at once. */
const PHOTO_GRACE_MS = 100;
type Prefer = typeof savedPictures.prefer;
/** The printing choices at once, then a line for each picture as it comes in. A page that doesn't ask for lines gets one answer with every picture. */
async function sendPrintings(req: Request, res: Response, signal: AbortSignal, found: { options: PrintingOption[] }, prefer: Prefer) {
    const shown = (option: PrintingOption) => ({ ...option, image: prefer(option, option.image) });
    const all = withPhotos(found.options).then(options => options.map(shown));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ready = req.get("accept") !== "application/x-ndjson" ||
        await Promise.race([all.then(() => true), new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), PHOTO_GRACE_MS); })]);
    clearTimeout(timer);
    if (ready) { const options = await all; if (!signal.aborted) res.json({ ...found, options }); return; }
    if (signal.aborted) return;
    const waiting = waitingPhotos(found.options), late = new Set(waiting.map(item => item.index));
    const line = (value: unknown) => { if (!signal.aborted) res.write(JSON.stringify(value) + "\n"); };
    res.set({ "Content-Type": "application/x-ndjson", "X-Accel-Buffering": "no" });
    line({ found: { ...found, options: found.options.map((option, index) => late.has(index) ? { ...option, photo: "waiting" } : shown(option)) } });
    await Promise.all(waiting.map(async ({ index, photo }) => line({ index, image: prefer(found.options[index]!, await photo) })));
    if (!signal.aborted) res.end();
}

export function valueRoutes(deps = { value: valueCard, prices: cardPrices, find: findCardForValue, listed: findListedCard,
    printings: printingOptions, volume: cardVolume, history: conditionHistory, creditsLeft: pkmnPricesCreditsLeft, scan: scanForValue },
    history?: Pick<PastSearches, "save">, prefer: Prefer = savedPictures.prefer, saveQuote: (project: QuoteProjection) => void = observe) {
    const router = Router();
    /** The answer as this page shows it. What history keeps stays as it was: other places read it too. */
    const shown = <T extends { printing: CardValue["printing"] }>(value: T): T => ({ ...value, printing: { ...value.printing, image: prefer(value.printing, value.printing.image) } });
    router.use((_req, res, next) => { res.set({ "Cache-Control": "no-store" }); next(); });
    router.use(async (_req, res, next) => {
        if (isAdmin((res.locals.account as { email?: string } | undefined)?.email)) { next(); return; }
        const left = await deps.creditsLeft().catch(() => null);
        if (left !== null && left < VALUE_CREDIT_RESERVE) { res.status(429).json({ error: "Price lookups are paused for today to save credits. They come back at 6 PM Central." }); return; }
        next();
    });
    const abortOnClose = (res: Response) => {
        const abort = new AbortController();
        res.once("close", () => { if (!res.writableFinished) abort.abort(); });
        return abort.signal;
    };
    const finishOf = (value: unknown): Finish | undefined => FINISHES.includes(value as Finish) ? value as Finish : undefined;

    router.post("/", async (req: Request, res: Response) => {
        const target = parseTarget(req.body?.target), catalogId = req.body?.catalogId;
        if (!target || typeof catalogId !== "string") { res.status(400).json({ error: "Choose a card and a grade or condition." }); return; }
        const signal = abortOnClose(res);
        const stream = req.get("accept") === "application/x-ndjson";
        let final: QuoteProjection | undefined;
        const onPrimary = (value: CardValue) => {
            if (signal.aborted) return;
            // Called again once older sales are in, when the headers are already on their way.
            if (!res.headersSent) res.set({ "Content-Type": "application/x-ndjson", "X-Accel-Buffering": "no" });
            res.write(JSON.stringify({ value: shown(value) }) + "\n");
        };
        try {
            const value = await deps.value({ catalogId, finish: finishOf(req.body?.finish), firstEdition: req.body?.firstEdition === true,
                onFinalQuote: project => { final = project; },
                target, deeper: true, ...(req.body?.older === true && { older: true }), ...(req.body?.salesLater === true && { salesLater: true }), ...(stream && { onPrimary }) }, signal);
            if (signal.aborted) return;
            if (history && req.body?.remember === true) void remember(history, res.locals.account?.id, () => valueRecord(value, new Date()));
            // A partial stream can still end with a 200. Only a successful
            // final write constitutes a forecast, regardless of "remember".
            res.once("finish", () => {
                if (final && !signal.aborted && res.statusCode === 200) saveQuote(final);
            });
            if (res.headersSent) res.end(JSON.stringify({ sold: value.sold, pokescout: value.pokescout, tcgplayer: value.tcgplayer }) + "\n");
            else res.json(shown(value));
        } catch (error) {
            final = undefined;
            if (!res.headersSent) { failure(res, error, signal); return; }
            // The page keeps the sales it already has, so the log is the only place this shows.
            if (!signal.aborted) console.error("Card value stopped after its first sales:", error instanceof Error ? error.message : error);
            res.end();
        }
    });
    router.get("/prices", async (req: Request, res: Response) => {
        if (typeof req.query.catalogId !== "string") { res.status(400).json({ error: "Choose a card." }); return; }
        const signal = abortOnClose(res);
        try { res.json(shown(await deps.prices({ catalogId: req.query.catalogId, finish: finishOf(req.query.finish), firstEdition: req.query.firstEdition === "true", ...(req.query.photo === "no" && { photo: false }) }, signal))); }
        catch (error) { failure(res, error, signal); }
    });
    router.post("/find", async (req: Request, res: Response) => {
        const input = req.body?.input;
        if (typeof input !== "string" || !input.trim() || input.length > 240) { res.status(400).json({ error: "Type the card, in 240 characters or fewer." }); return; }
        const signal = abortOnClose(res);
        try {
            const card = listedCard(req.body?.card);
            await sendPrintings(req, res, signal, card && await deps.listed(card, input, signal) || await deps.find(input, signal), prefer);
        }
        catch (error) {
            if (!signal.aborted && error instanceof SearchInputError) { res.status(422).json({ error: error.message }); return; }
            if (!signal.aborted && error instanceof SearchInterpretationError) { res.status(error.status).json({ error: error.message }); return; }
            failure(res, error, signal);
        }
    });
    router.post("/printings", async (req: Request, res: Response) => {
        const text = (value: unknown, max: number) => typeof value === "string" && value.trim() && value.length <= max ? value.trim() : null;
        const name = text(req.body?.name, 120);
        if (!name) { res.status(400).json({ error: "The card's name is needed to find its printing." }); return; }
        const signal = abortOnClose(res);
        try { await sendPrintings(req, res, signal, { options: await deps.printings({ name, number: text(req.body?.number, 40), set: text(req.body?.set, 120) }, signal) }, prefer); }
        catch (error) { failure(res, error, signal); }
    });
    router.post("/scan/choice", (req: Request, res: Response) => {
        confirmScan(req.body?.id, req.body?.index);
        res.sendStatus(204);
    });
    router.post("/scan", async (req: Request, res: Response) => {
        let photo: string;
        try { photo = readCardPhoto(req.body?.photo); } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : "Take a photo of the card." }); return; }
        const signal = abortOnClose(res);
        try { await sendPrintings(req, res, signal, await deps.scan(photo, signal), prefer); }
        catch (error) {
            if (error instanceof CardScanUnreadable) { res.status(422).json({ error: error.message, code: "PHOTO_UNREADABLE" }); return; }
            const spending = aiSpendingFailure(error);
            if (spending) { res.status(spending.code === "AI_BUDGET" ? 402 : 503).json({ error: spending.message }); return; }
            failure(res, error, signal);
        }
    });
    router.get("/volume", async (req: Request, res: Response) => {
        const finish = finishOf(req.query.finish), days = Number(req.query.days);
        if (typeof req.query.catalogId !== "string" || !finish) { res.status(400).json({ error: "Choose a card and finish." }); return; }
        const signal = abortOnClose(res);
        try { res.json({ days: await deps.volume(req.query.catalogId, finish, req.query.graded === "true", days, signal, undefined, req.query.firstEdition === "true") }); }
        catch (error) { failure(res, error, signal); }
    });
    router.get("/history", async (req: Request, res: Response) => {
        const finish = finishOf(req.query.finish), days = Number(req.query.days), condition = req.query.condition as ConditionCode;
        if (typeof req.query.catalogId !== "string" || !finish || !CONDITION_CODES.includes(condition)) { res.status(400).json({ error: "Choose a card, finish and condition." }); return; }
        const signal = abortOnClose(res);
        try { res.json({ days: await deps.history(req.query.catalogId, finish, condition, days, signal, undefined, req.query.firstEdition === "true") }); }
        catch (error) { failure(res, error, signal); }
    });
    return router;
}
