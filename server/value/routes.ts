import { Router, type Request, type Response } from "express";
import { CardScanUnreadable, readCardPhoto, scanForValue } from "./scan.ts";
import { pkmnPricesCreditsLeft } from "../lib/provider-usage.ts";
import { aiSpendingFailure } from "../ai/spending.ts";
import { PricingProviderError } from "../pricing/errors.ts";
import { PriceResearchBudgetError } from "../pricing/research-budget.ts";
import { CONDITION_CODES, type ConditionCode } from "../../shared/photo-grade.ts";
import type { ValueTarget } from "../../shared/market-value.ts";
import { cardVolume, printingOptions, valueCard, ValueInputError } from "./service.ts";

// POST /api/value             { catalogId, finish?, target, scanId? }   one card's value and every sale behind it
// POST /api/value/printings   { name, number?, set?, scanId? }          the printings a scanned card could be
// GET  /api/value/volume      ?catalogId&finish&graded&days              daily sale counts for the trend graph

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FINISHES = ["holo", "reverse-holo", "non-holo"] as const;
type Finish = typeof FINISHES[number];

export function parseTarget(input: unknown): ValueTarget | null {
    if (!input || typeof input !== "object") return null;
    const value = input as Record<string, unknown>;
    if (value.kind === "raw") return CONDITION_CODES.includes(value.condition as ConditionCode) ? { kind: "raw", condition: value.condition as ConditionCode } : null;
    if (value.kind !== "graded" || !["PSA", "CGC", "BGS", "SGC"].includes(value.grader as string)) return null;
    const grade = String(value.grade ?? "");
    if (!/^(?:10|[1-9](?:\.5)?)$/.test(grade)) return null;
    const qualifier = value.qualifier == null ? null : value.qualifier;
    if (qualifier !== null && !(grade === "10" && ((qualifier === "Pristine" && value.grader === "CGC") || (qualifier === "Black Label" && value.grader === "BGS")))) return null;
    return { kind: "graded", grader: value.grader as "PSA", grade, qualifier: qualifier as "Pristine" | null };
}

function failure(res: Response, error: unknown, signal: AbortSignal) {
    if (signal.aborted) return;
    if (error instanceof ValueInputError) { res.status(400).json({ error: error.message }); return; }
    if (error instanceof PricingProviderError) {
        res.status(error.kind === "CONFIG" ? 503 : 429).json({ error: error.kind === "CREDITS" ? "Today's price lookups are used up. They reset at 6 PM Central." : "Prices are busy right now. Try again in a minute.", retryAt: error.retryAt ?? null });
        return;
    }
    const spending = aiSpendingFailure(error);
    if (spending) { res.status(503).json({ error: spending.message }); return; }
    if (error instanceof PriceResearchBudgetError) { res.status(503).json({ error: "Prices could not be checked. Try again shortly." }); return; }
    console.error("Card value failed:", error instanceof Error ? error.message : error);
    res.status(502).json({ error: "The value could not be worked out right now. Try again shortly." });
}

// Value lookups stop while PKMNPrices has fewer than this many credits left today, so deal searches
// and grading keep a reserve. Pro allows 20,000 a day; a first lookup costs about 60 to 160, a repeat nothing.
export const VALUE_CREDIT_RESERVE = 2_000;

export function valueRoutes(deps = { value: valueCard, printings: printingOptions, volume: cardVolume, creditsLeft: pkmnPricesCreditsLeft, scan: scanForValue }) {
    const router = Router();
    router.use((_req, res, next) => { res.set({ "Cache-Control": "no-store" }); next(); });
    router.use(async (_req, res, next) => {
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
    const scanOf = (value: unknown) => typeof value === "string" && UUID.test(value) ? value.toLowerCase() : undefined;

    router.post("/", async (req: Request, res: Response) => {
        const target = parseTarget(req.body?.target), catalogId = req.body?.catalogId;
        if (!target || typeof catalogId !== "string") { res.status(400).json({ error: "Choose a card and a grade or condition." }); return; }
        const signal = abortOnClose(res);
        try { res.json(await deps.value({ catalogId, finish: finishOf(req.body?.finish), firstEdition: req.body?.firstEdition === true, target, scanId: scanOf(req.body?.scanId) }, signal)); }
        catch (error) { failure(res, error, signal); }
    });
    router.post("/printings", async (req: Request, res: Response) => {
        const text = (value: unknown, max: number) => typeof value === "string" && value.trim() && value.length <= max ? value.trim() : null;
        const name = text(req.body?.name, 120);
        if (!name) { res.status(400).json({ error: "The card's name is needed to find its printing." }); return; }
        const signal = abortOnClose(res);
        try { res.json({ options: await deps.printings({ name, number: text(req.body?.number, 40), set: text(req.body?.set, 120) }, scanOf(req.body?.scanId), signal) }); }
        catch (error) { failure(res, error, signal); }
    });
    router.post("/scan", async (req: Request, res: Response) => {
        let photo: string;
        try { photo = readCardPhoto(req.body?.photo); } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : "Take a photo of the card." }); return; }
        const signal = abortOnClose(res);
        try { res.json(await deps.scan(photo, signal)); }
        catch (error) {
            if (error instanceof CardScanUnreadable) { res.status(422).json({ error: error.message }); return; }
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
    return router;
}
