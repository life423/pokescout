import { auditGrade } from "../db/search-audit.ts";
import { gradeRow } from "../db/observations.ts";
import { savedGrades } from "./saved-grades.ts";
import { cleanNoteAnswers } from "../../shared/scanner/grade-notes.ts";
import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { aiSpending, aiSpendingFailure, STAGE_CEILINGS } from "../ai/spending.ts";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { GRADE_MODEL } from "../ai/text.ts";
import { createBalanceStore, NoSearchesLeftError, photoGradesPerSearch, type BalanceStore } from "../accounts/balance.ts";
import { isAdmin, isUnlimited } from "../accounts/unlimited.ts";
import { createVpnCheck } from "../accounts/vpn-check.ts";
import { cookieValue, DEVICE_COOKIE } from "../accounts/cookies.ts";
import type { Account } from "../accounts/users.ts";
import { parseCorrection, type PhotoGradeAllowance, type PhotoGradeResult } from "../../shared/photo-grade.ts";
import { createPhotoGrader, parsePhotos, photoGradeResult, PAGE_ASK, pageFacts, PhotoGradeInputError, validPhotoGradeOutput, type CardPhotos } from "./photo-grade.ts";
import { capGrade, couldBeMint, FIRST_LOOK_TOP, offersMintCheck, type MintLook } from "../../shared/mint-check.ts";
import { chooseLooks, finalPhotos, mintResult, parseMintCheck, parseNote, readMintNote, takeFinalLook, type MintRun } from "./mint-check.ts";
import { runMintCheck } from "../ai/text.ts";
import { createTrainingData, type TrainingData } from "./training-data.ts";

// POST   /api/photo-grade                     grade one card from a front photo, a back and up to 10 close-ups
// GET    /api/photo-grade/allowance           photo grades left for this account
// POST   /api/photo-grade/:id/correction      the owner's correction of a saved grade
// POST   /api/photo-grade/:id/looks           what else a card that could be mint needs shown (mint-check.ts)
// POST   /api/photo-grade/:id/note            the photos that would show what the owner typed
// POST   /api/photo-grade/:id/final           the final look, which may change the grade
//
// Every graded set of photos is kept as training data (training-data.ts); the terms
// and privacy policy tell users so.
//
// Administrators and unlimited accounts grade without limits. Everyone else spends
// one search from their allowance on a pack of photo grades (10 by default), and is
// charged only for a delivered grade: a retake request or a repeat of the same photos is free.
//
// The first photos earn an 8 at most (Andrew, 2026-12-25). A 9 or a 10 comes only from the closer look, which belongs
// to the grade it started from: it is never charged as another one.

interface Dependencies {
    grade: ReturnType<typeof createPhotoGrader>;
    balance: Pick<BalanceStore, "photoGradeStatus" | "chargePhotoGrade">;
    training: TrainingData;
    history: Pick<ReturnType<typeof savedGrades>, "save" | "get" | "update">;
    mint: MintRun;
    required: () => boolean;
    daily: () => Promise<{ committedUsd: number; limitUsd: number }>;
    vpn: (ip: string | null | undefined) => Promise<boolean>;
    cost: (gradeId: string) => Promise<number>;
}

/** AI calls one grade's closer look may make: its questions, a few notes, and a final look repeated for photos that were skipped or unclear. */
const MINT_CALLS = 20, MAX_TRACKED = 1000;
/** Room in the day's shared budget for the largest single call of a closer look. */
const MINT_CALL_USD = 0.35;
const NEXT_FREE = "Your next free search, worth a new pack of photo grades, is ready at midnight Central.";

export function photoGradeRoutes(overrides: Partial<Dependencies> = {}) {
    const deps: Dependencies = {
        grade: createPhotoGrader({ ask: PAGE_ASK }), mint: runMintCheck, history: savedGrades(), balance: createBalanceStore(), training: createTrainingData(),
        required: () => true, daily: aiSpending.sharedDailyBudget, vpn: createVpnCheck(),
        cost: async gradeId => (await aiSpending.summary(gradeId)).committedUsd, ...overrides,
    };
    const router = Router();
    /** Closer-look calls by grade, so one grade can't be used for endless free AI. A restart only gives some back. */
    const mintCalls = new Map<string, number>();
    const who = (req: Request, res: Response) => {
        const account = res.locals.account as Account | undefined;
        const required = deps.required();
        return { account, id: account?.id ?? "local", signedOut: required && !account,
            unlimited: !required || isUnlimited(account?.email, undefined, account?.unlimited),
            admin: !required || isAdmin(account?.email), origin: { ip: req.ip, device: cookieValue(req, DEVICE_COOKIE) } };
    };
    async function allowance(req: Request, res: Response): Promise<PhotoGradeAllowance> {
        const user = who(req, res), perSearch = photoGradesPerSearch();
        if (user.unlimited) return { unlimited: true, gradesLeft: 0, gradesPerSearch: perSearch, canOpenPack: true, nextFreeAt: null };
        const status = await deps.balance.photoGradeStatus(user.id, user.origin);
        return { unlimited: false, gradesLeft: status.gradesLeft, gradesPerSearch: perSearch, canOpenPack: status.freeToday || status.paid > 0, nextFreeAt: status.nextFreeAt };
    }
    router.use((_req, res, next) => { res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }); next(); });

    router.get("/allowance", async (req, res) => {
        if (who(req, res).signedOut) { res.status(401).json({ error: "Sign in to continue.", code: "SIGN_IN_REQUIRED" }); return; }
        try { res.json(await allowance(req, res)); }
        catch { res.status(503).json({ error: "Your photo grades could not be checked. Try again shortly." }); }
    });

    router.post("/", async (req, res) => {
        const user = who(req, res);
        if (user.signedOut) { res.status(401).json({ error: "Sign in to continue.", code: "SIGN_IN_REQUIRED" }); return; }
        let photos: CardPhotos;
        try { photos = parsePhotos(req.body?.photos); }
        catch (error) { res.status(400).json({ error: error instanceof PhotoGradeInputError ? error.message : "Add a photo of the front of the card." }); return; }
        const abort = new AbortController();
        res.once("close", () => { if (!res.writableFinished) abort.abort(); });
        try {
            // Admit only while the shared daily AI budget has room for one grade.
            const { committedUsd, limitUsd } = await deps.daily();
            if (committedUsd + STAGE_CEILINGS.grade > limitUsd) {
                res.status(402).json({ reason: "budget", error: "Today's AI budget is used up. Grading resumes at midnight Central." }); return;
            }
            let freeAllowed = true;
            if (!user.unlimited) {
                const status = await deps.balance.photoGradeStatus(user.id, user.origin);
                if (status.gradesLeft === 0) {
                    if (!status.freeToday && !status.paid) {
                        res.status(402).json({ code: "NO_SEARCHES_LEFT", reason: "used", nextFreeAt: status.nextFreeAt, error: `You've used today's photo grades. ${NEXT_FREE}` }); return;
                    }
                    const vpnBlocked = status.freeToday && await deps.vpn(user.origin.ip);
                    if (vpnBlocked && !status.paid) {
                        res.status(402).json({ reason: "vpn", error: "Free photo grades aren't available over a VPN or proxy. Turn it off to grade." }); return;
                    }
                    freeAllowed = !vpnBlocked;
                }
            }
            const id = randomUUID();
            const run = await withAiUsageContext({ searchId: id }, () => deps.grade(photos, abort.signal));
            const full = photoGradeResult(id, run.output, photos.roles), shown = firstLook(id, run.output, photos), reused = run.reused;
            if (shown.status === "graded" && !reused && !user.unlimited) {
                try { await deps.balance.chargePhotoGrade(user.id, id, { ...user.origin, freeAllowed }); }
                catch (error) { if (!(error instanceof NoSearchesLeftError)) throw error; /* Another tab spent the last one first; this grade stands. */ }
            }
            // Every answered grade is kept, retakes included (they teach the photo check). A repeat of the same photos is already kept.
            let savedForTraining = false;
            const validAnswer = validPhotoGradeOutput(run.output, photos.images.length);
            if (!run.reused && validAnswer) {
                try {
                    await deps.training.save({ id, accountId: user.id, model: GRADE_MODEL, images: photos.images, roles: photos.roles, output: run.output,
                        summary: { status: full.status, psa: full.psa, cgc: full.cgc, condition: full.condition, card: full.card } });
                    savedForTraining = true;
                } catch { console.error("A photo grade could not be saved for training."); }
            }
            const result: PhotoGradeResult = { ...shown, reused, savedForTraining,
                costUsd: user.admin ? (reused ? 0 : await deps.cost(id).catch(() => null)) : null,
                allowance: await allowance(req, res).catch(() => null) };
            result.noteAnswers = photos.notes ? cleanNoteAnswers((run.output as { noteAnswers?: unknown } | null)?.noteAnswers) : [];
            result.savedToGrades = false;
            if (result.status === "graded" && user.account) {
                try {
                    await deps.history.save(user.id, result, photos.notes ?? null, photos.images[0]!);
                    result.savedToGrades = true;
                } catch { console.error("Could not save a personal grade."); }
            }
            void auditGrade(() => gradeRow(user.id, result, photos.notes ?? null, photos.images, validAnswer ? run.output : null));
            // A malformed upstream answer says nothing about the photos.
            // Preserve the draft and let the user choose whether to retry it.
            if (!validAnswer) {
                console.error("Photo grade answer unreadable:", id);
                res.status(502).json({ code: "GRADE_RESPONSE_INVALID", error: "The grader returned an unreadable answer. Try again with the same photos." });
                return;
            }
            res.json(result);
        } catch (error) {
            if (abort.signal.aborted || refusedSpending(res, error)) return;
            console.error("Photo grade failed:", error instanceof Error ? error.message : error);
            res.status(502).json({ error: "The grader didn't answer. Try again in a moment; you weren't charged." });
        }
    });

    router.post("/:id/correction", async (req, res) => {
        const user = who(req, res);
        if (user.signedOut) { res.status(401).json({ error: "Sign in to continue.", code: "SIGN_IN_REQUIRED" }); return; }
        const correction = parseCorrection(req.body);
        if (!correction) { res.status(400).json({ error: "Enter a PSA grade from 1 to 10, a CGC grade in half steps, a condition, or a note." }); return; }
        try {
            if (!await deps.training.correct(req.params.id, user.id, correction)) { res.status(404).json({ error: "This grade wasn't saved, so it can't be corrected." }); return; }
            res.json({ saved: true });
        } catch { res.status(404).json({ error: "This grade wasn't saved, so it can't be corrected." }); }
    });

    /** One step of a closer look: the grade must be this account's, on a card that could be mint, with the photos it was graded from. */
    const closerLook = (step: (context: { req: Request; user: ReturnType<typeof who>; id: string; photos: CardPhotos; output: unknown; run: MintRun; signal: AbortSignal }) => Promise<object>) => async (req: Request, res: Response) => {
        const user = who(req, res), id = String(req.params.id).toLowerCase();
        if (user.signedOut) { res.status(401).json({ error: "Sign in to continue.", code: "SIGN_IN_REQUIRED" }); return; }
        const abort = new AbortController();
        res.once("close", () => { if (!res.writableFinished) abort.abort(); });
        try {
            const photos = parsePhotos(req.body?.photos);
            if (!await ownsGrade(user, id)) { res.status(404).json({ error: "This grade can't be checked further. Grade the card again to start over." }); return; }
            const { committedUsd, limitUsd } = await deps.daily();
            if (committedUsd + MINT_CALL_USD > limitUsd) { res.status(402).json({ reason: "budget", error: "Today's AI budget is used up. The closer look resumes at midnight Central." }); return; }
            const run: MintRun = async (...ask) => {
                const calls = mintCalls.get(id) ?? 0;
                if (calls >= MINT_CALLS) throw new PhotoGradeInputError("This card has had all its closer looks. Grade it again to start over.");
                if (!mintCalls.has(id) && mintCalls.size >= MAX_TRACKED) mintCalls.delete(mintCalls.keys().next().value!);
                mintCalls.set(id, calls + 1);
                return deps.mint(...ask);
            };
            const reply = await withAiUsageContext({ searchId: id }, async () => {
                // The first look's answer is stored under these exact photos, so this reads it back for free.
                const { output } = await deps.grade(photos, abort.signal);
                if (!offersMintCheck(firstLook(id, output, photos))) throw new PhotoGradeInputError("This card doesn't need a closer look.");
                return step({ req, user, id, photos, output, run, signal: abort.signal });
            });
            res.json(reply);
        } catch (error) {
            if (abort.signal.aborted) return;
            if (error instanceof PhotoGradeInputError) { res.status(400).json({ error: error.message }); return; }
            if (refusedSpending(res, error)) return;
            console.error("Mint check failed:", error instanceof Error ? error.message : error);
            res.status(502).json({ error: "That didn't go through. Try again in a moment; your photos are still here." });
        }
    };
    async function ownsGrade(user: ReturnType<typeof who>, id: string) {
        if (!user.account) return true; // This installation has no accounts.
        const saved = await deps.history.get(user.id, id).catch(() => undefined);
        return saved ? couldBeMint(saved.result) || !!saved.result.mint : (await deps.training.read(id).catch(() => null))?.accountId === user.id;
    }

    router.post("/:id/looks", closerLook(async ({ photos, output, run, signal }) => ({ looks: await chooseLooks(run, photos, output, signal) })));
    router.post("/:id/note", closerLook(async ({ req, photos, output, run, signal }) => {
        const { about } = req.body as { about?: { id?: unknown; place?: unknown; side?: unknown; question?: unknown } | null };
        const short = (value: unknown) => typeof value === "string" ? value.slice(0, 90) : "";
        const look = about && typeof about.id === "string" && /^[a-z0-9-]{1,60}$/.test(about.id)
            ? { id: about.id, place: short(about.place), side: about.side === "back" ? "back" : "front", question: short(about.question) || undefined } as MintLook : null;
        return { looks: await readMintNote(run, photos, output, parseNote(req.body.note), look, signal) };
    }));
    router.post("/:id/final", closerLook(async ({ req, user, id, photos, output, run, signal }) => {
        const sent = parseMintCheck(req.body, photos, output), answer = await takeFinalLook(run, photos, sent, signal);
        const first = { ...firstLook(id, output, photos), noteAnswers: photos.notes ? cleanNoteAnswers((output as { noteAnswers?: unknown }).noteAnswers) : [] };
        const shown = mintResult(first, answer, photos, sent), { images, roles } = finalPhotos(photos, sent), kept = await deps.training.read(id).catch(() => null);
        const result: PhotoGradeResult = { ...shown, reused: false, savedForTraining: kept?.accountId === user.id, savedToGrades: false,
            costUsd: user.admin ? await deps.cost(id).catch(() => null) : null, allowance: null };
        // Every photo someone takes to grade a card is kept, these too, as their own record beside the first look's.
        try {
            await deps.training.save({ id: randomUUID(), closerLookOf: id, accountId: user.id, model: GRADE_MODEL, images, roles, output: { ...answer as object, answers: sent.progress.answers, notes: sent.progress.notes },
                summary: { status: shown.status, psa: shown.psa, cgc: shown.cgc, condition: shown.condition, card: shown.card } });
        } catch { console.error("A closer look could not be saved for training."); }
        if (user.account) {
            try { await deps.history.update(user.id, id, result); result.savedToGrades = true; }
            catch { console.error("Could not update a personal grade."); }
        }
        void auditGrade(() => gradeRow(user.id, result, photos.notes ?? null, images, answer));
        return result;
    }));

    return router;
}

/** What the first photos show: both grades held to an 8, with what the card is in and where it sits in each photo. */
function firstLook(id: string, output: unknown, photos: CardPhotos) {
    const result = photoGradeResult(id, output, photos.roles);
    return result.status === "graded" ? { ...capGrade(result, FIRST_LOOK_TOP), ...pageFacts(output) } : result;
}

/** Answers a request the AI budget or its safety checks refused. False when the error was something else. */
function refusedSpending(res: Response, error: unknown): boolean {
    const spending = aiSpendingFailure(error);
    if (!spending) return false;
    console.error("Photo grade refused:", spending.code, spending.message);
    const budget = spending.code === "AI_BUDGET";
    res.status(budget ? 402 : 503).json({ code: spending.code, error: budget ? spending.message
        : "Grading is unavailable right now. Try again in a few minutes; you weren't charged." });
    return true;
}
