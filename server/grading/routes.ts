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
import { LAMP_CHOICES, parseCorrection, type LampChoice, type PhotoGradeAllowance, type PhotoGradeResult } from "../../shared/photo-grade.ts";
import { createPhotoGrader, parsePhotos, centeringMatters, photoGradeResult, PhotoGradeInputError, validPhotoGradeOutput, withCentering, withLampRule, type CardPhotos } from "./photo-grade.ts";
import { measureCentering } from "./centering.ts";
import { sha256 } from "../ai/grade-store.ts";
import { createTrainingData, type TrainingData } from "./training-data.ts";

// POST   /api/photo-grade                     grade one card from a front photo, a back and up to 10 close-ups
// GET    /api/photo-grade/allowance           photo grades left for this account
// POST   /api/photo-grade/:id/correction      the owner's correction of a saved grade
//
// Every graded set of photos is kept as training data (training-data.ts); the terms
// and privacy policy tell users so.
//
// Administrators and unlimited accounts grade without limits. Everyone else spends
// one search from their allowance on a pack of photo grades (10 by default), and is
// charged only for a delivered grade: a retake request or a repeat of the same photos is free.
//
// A 10 needs two photos lit by a lamp from the side. Without them the page is asked for them first, free;
// the grade is charged once, when it is delivered with the lamp photos or without them (9 at most).

interface Dependencies {
    grade: ReturnType<typeof createPhotoGrader>;
    balance: Pick<BalanceStore, "photoGradeStatus" | "chargePhotoGrade">;
    training: TrainingData;
    history: Pick<ReturnType<typeof savedGrades>, "save">;
    required: () => boolean;
    daily: () => Promise<{ committedUsd: number; limitUsd: number }>;
    vpn: (ip: string | null | undefined) => Promise<boolean>;
    cost: (gradeId: string) => Promise<number>;
    measure: typeof measureCentering;
}

const MAX_WAITING = 1000;
const NEXT_FREE = "Your next free search, worth a new pack of photo grades, is ready at midnight Central.";

export function photoGradeRoutes(overrides: Partial<Dependencies> = {}) {
    const deps: Dependencies = {
        grade: createPhotoGrader(), history: savedGrades(), balance: createBalanceStore(), training: createTrainingData(),
        measure: measureCentering, required: () => true, daily: aiSpending.sharedDailyBudget, vpn: createVpnCheck(),
        cost: async gradeId => (await aiSpending.summary(gradeId)).committedUsd, ...overrides,
    };
    const router = Router();
    // Grades waiting for the lamp photos. The answer is already stored, so finishing without them reads as a repeat:
    // this is how that grade is still charged once and keeps its own id. Lost on a restart, when it is simply free.
    const waiting = new Map<string, { id: string; savedForTraining: boolean }>();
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
        const lamp: LampChoice | null = LAMP_CHOICES.find(choice => choice === req.body?.lamp) ?? null;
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
            const freshId = randomUUID();
            const run = await withAiUsageContext({ searchId: freshId }, () => deps.grade(photos, abort.signal));
            const waitingKey = sha256(JSON.stringify([user.id, photos])), held = run.reused ? waiting.get(waitingKey) : undefined;
            const id = held?.id ?? freshId;
            const seen = photoGradeResult(id, run.output, photos.roles);
            const full = withCentering(seen, centeringMatters(seen) ? await deps.measure(photos.images[0]!, seen.card) : null), shown = withLampRule(full, photos.capture, lamp);
            const reused = run.reused && !held;
            if (shown.status !== "lamp") waiting.delete(waitingKey);
            if (shown.status === "graded" && !reused && !user.unlimited) {
                try { await deps.balance.chargePhotoGrade(user.id, id, { ...user.origin, freeAllowed }); }
                catch (error) { if (!(error instanceof NoSearchesLeftError)) throw error; /* Another tab spent the last one first; this grade stands. */ }
            }
            // Every answered grade is kept, retakes included (they teach the photo check). A repeat of the same photos is already kept.
            let savedForTraining = held?.savedForTraining ?? false;
            const validAnswer = validPhotoGradeOutput(run.output, photos.images.length);
            if (!run.reused && validAnswer) {
                try {
                    await deps.training.save({ id, accountId: user.id, model: GRADE_MODEL, images: photos.images, roles: photos.roles, output: run.output,
                        summary: { status: full.status, psa: full.psa, cgc: full.cgc, condition: full.condition, card: full.card } });
                    savedForTraining = true;
                } catch { console.error("A photo grade could not be saved for training."); }
            }
            if (shown.status === "lamp" && !run.reused) {
                if (waiting.size >= MAX_WAITING) waiting.delete(waiting.keys().next().value!);
                waiting.set(waitingKey, { id, savedForTraining });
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
            if (abort.signal.aborted) return;
            const spending = aiSpendingFailure(error);
            if (spending) {
                console.error("Photo grade refused:", spending.code, spending.message);
                const budget = spending.code === "AI_BUDGET";
                res.status(budget ? 402 : 503).json({ code: spending.code, error: budget ? spending.message
                    : "Grading is unavailable right now. Try again in a few minutes; you weren't charged." });
                return;
            }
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

    return router;
}
