// The real photo-grade and My grades routes with written AI answers, for the closer look's own tests and its browser walk.
import { isolatedDataDir } from "./isolated-data.ts";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import { createGradeStore } from "../../server/ai/grade-store.ts";
import { createPhotoGrader, PAGE_ASK } from "../../server/grading/photo-grade.ts";
import type { MintRun } from "../../server/grading/mint-check.ts";
import { photoGradeRoutes } from "../../server/grading/routes.ts";
import { gradeHistoryRoutes, savedGrades } from "../../server/grading/saved-grades.ts";
import { createTrainingData } from "../../server/grading/training-data.ts";

export const jpeg = (seed: string) => `data:image/jpeg;base64,${Buffer.from(`photo-${seed}`.padEnd(30, "."), "utf8").toString("base64")}`;
export const BOX = { x: .1, y: .1, width: .8, height: .8 };
export const graded = (grade: number, cgcGrade: number, extra: Record<string, unknown> = {}, wear?: string) => ({
    photoCheck: { usable: true, problems: [], retakePhoto: null, advice: "" }, card: { name: "Blastoise", number: "2/102", set: "Base Set" }, surfaceMarks: [], noteAnswers: [],
    conditionAssessment: { findings: ["front", "back", "corners", "edges", "surface"].map(area => ({ area, detail: area === "corners" && wear ? wear : "Clean.", severity: area === "corners" && wear ? "minor" : "none-visible",
        photoIndices: area === "front" ? [1] : area === "back" ? [2] : [1, 2] })), coverage: { front: true, back: true, surface: true }, summary: "Clean.", confidence: "high",
        condition: grade >= 9 ? "mint" : grade >= 7 ? "near-mint" : "lightly-played", grade, cgcGrade }, ...extra });
export const first = (extra: Record<string, unknown> = {}) => graded(9, 9.5, { holder: "none", cardBox: { front: BOX, back: BOX }, ...extra });
export const look = (extra: Record<string, unknown> = {}) => ({ side: "front", x: .3, y: .4, frame: "spot", corner: null, place: "Holo, left of Blastoise", question: "Is there a line in the holo?", how: "Tilt it. A reflection moves, a line stays.",
    take: "Get close to the holo.", ask: null, example: "A thin line", ...extra });
export const sees = (count: number, change: Record<number, object> = {}) => Array.from({ length: count }, (_, index) => ({ photo: index + 3, sees: "clean", found: index === 4 ? "No scratches" : "Sharp, no white", x: null, y: null, ...change[index] }));

export async function mintApp({ answer = first(), looks = [look()], note = [look({ question: null, ask: "Take one in bright sun" })], finals = [] }: { answer?: unknown; looks?: unknown[]; note?: unknown[]; finals?: ((photos: number) => unknown)[] } = {}) {
    const directory = fs.mkdtempSync(path.join(isolatedDataDir, "mint-")), asked: { step: string; prompt: any; images: string[] }[] = [];
    const mint: MintRun = async (request, step) => {
        asked.push({ step, prompt: JSON.parse(request.prompt), images: request.images });
        return step === "Final mint look" ? finals.shift()!(request.images.length - 2) : { looks: step === "Read mint note" ? note : looks };
    };
    const training = createTrainingData({ directory: path.join(directory, "training") }), history = savedGrades(path.join(directory, "history"), null as never);
    let accountId = "user-1", charged = 0;
    const app = express();
    app.use(express.json({ limit: "34mb" }));
    app.use((_req, res, next) => { res.locals.account = { id: accountId, email: "player@example.com", status: "active" }; next(); });
    app.use("/api/my-grades", gradeHistoryRoutes(history));
    app.use("/api/photo-grade", photoGradeRoutes({ mint, training, history, required: () => true, daily: async () => ({ committedUsd: 0, limitUsd: 3 }), vpn: async () => false, cost: async () => .05,
        grade: createPhotoGrader({ ask: PAGE_ASK, store: createGradeStore({ directory: path.join(directory, "grades") }), run: async () => answer }),
        balance: { photoGradeStatus: async () => ({ gradesLeft: 5, freeToday: true, paid: 0, nextFreeAt: "" }), chargePhotoGrade: async () => { charged++; return { kind: "pack", gradesLeft: 4 }; } } as never }));
    const listener = app.listen(0, "127.0.0.1");
    await once(listener, "listening");
    const base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`, photos = { front: jpeg("front"), back: jpeg("back") };
    const post = async (url: string, body: object) => { const reply = await fetch(base + "/api/photo-grade" + url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ photos, ...body }) }); return { status: reply.status, body: await reply.json() as any }; };
    const saved = async (id: string) => await (await fetch(`${base}/api/my-grades/${id}`)).json() as any;
    return { base, post, saved, asked, directory, photos, as: (id: string) => { accountId = id; }, charges: () => charged, close: () => listener.close() };
}
