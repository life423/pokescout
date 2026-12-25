import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createGradeStore } from "../../server/ai/grade-store.ts";
import { createPhotoGrader, PAGE_ASK } from "../../server/grading/photo-grade.ts";
import { FINAL_SCHEMA, FINAL_INSTRUCTIONS, LOOKS_INSTRUCTIONS, NOTE_INSTRUCTIONS, safeLooks, type MintRun } from "../../server/grading/mint-check.ts";
import { photoGradeRoutes } from "../../server/grading/routes.ts";
import { gradeHistoryRoutes, savedGrades } from "../../server/grading/saved-grades.ts";
import { createTrainingData } from "../../server/grading/training-data.ts";
import { MAX_MINT_PHOTOS } from "../../server/ai/text.ts";
import { estimateRequestUsd, STAGE_CEILINGS } from "../../server/ai/spending.ts";
import { DUAL_GRADE_CONDITION_INSTRUCTIONS } from "../../server/search/listing-condition.ts";

const jpeg = (seed: string) => `data:image/jpeg;base64,${Buffer.from(`photo-${seed}`.padEnd(30, "."), "utf8").toString("base64")}`;
const BOX = { x: .1, y: .1, width: .8, height: .8 };
const graded = (grade: number, cgcGrade: number, extra: Record<string, unknown> = {}, wear?: string) => ({
    photoCheck: { usable: true, problems: [], retakePhoto: null, advice: "" }, card: { name: "Blastoise", number: "2/102", set: "Base Set" }, surfaceMarks: [], noteAnswers: [],
    conditionAssessment: { findings: ["front", "back", "corners", "edges", "surface"].map(area => ({ area, detail: area === "corners" && wear ? wear : "Clean.", severity: area === "corners" && wear ? "minor" : "none-visible",
        photoIndices: area === "front" ? [1] : area === "back" ? [2] : [1, 2] })), coverage: { front: true, back: true, surface: true }, summary: "Clean.", confidence: "high",
        condition: grade >= 9 ? "mint" : grade >= 7 ? "near-mint" : "lightly-played", grade, cgcGrade }, ...extra });
const first = (extra: Record<string, unknown> = {}) => graded(9, 9.5, { holder: "none", cardBox: { front: BOX, back: BOX }, ...extra });
const look = (extra: Record<string, unknown> = {}) => ({ side: "front", x: .3, y: .4, frame: "spot", corner: null, place: "Holo, left of Blastoise", question: "Is there a line in the holo?", how: "Tilt it. A reflection moves, a line stays.",
    take: "Get close to the holo.", ask: null, example: "A thin line", ...extra });
const sees = (count: number, change: Record<number, object> = {}) => Array.from({ length: count }, (_, index) => ({ photo: index + 3, sees: "clean", found: "Sharp, no white", x: null, y: null, ...change[index] }));

async function server({ answer = first(), looks = [look()], note = [look({ question: null, ask: "Take one in bright sun" })], finals = [] }: { answer?: unknown; looks?: unknown[]; note?: unknown[]; finals?: ((photos: number) => unknown)[] } = {}) {
    const directory = fs.mkdtempSync(path.join(isolatedDataDir, "mint-")), asked: { step: string; prompt: any; images: string[] }[] = [];
    const mint: MintRun = async (request, step) => {
        asked.push({ step, prompt: JSON.parse(request.prompt), images: request.images });
        return step === "Final mint look" ? finals.shift()!(request.images.length - 2) : { looks: step === "Read mint note" ? note : looks };
    };
    const training = createTrainingData({ directory: path.join(directory, "training") }), history = savedGrades(path.join(directory, "history"), null as never);
    let accountId = "user-1", charged = 0;
    const app = express();
    app.use(express.json({ limit: "12mb" }));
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
    return { post, saved, asked, directory, photos, as: (id: string) => { accountId = id; }, charges: () => charged, close: () => listener.close() };
}
const CORNERS = ["back-top-left", "back-top-right", "back-bottom-right", "back-bottom-left"];
const added = (ids: string[]) => Object.fromEntries(ids.map(id => [id, jpeg(id)]));
const progress = (extra: object = {}) => ({ at: 9, answers: {}, notes: {}, photos: added(CORNERS), skipped: [], followUps: {}, closed: true, ...extra });

test("the questions leave out the back corners, and lamp photos follow only when a 10 is possible", async () => {
    for (const [answer, ids] of [[first(), ["spot-1", "lamp-left", "lamp-right"]], [{ ...first(), conditionAssessment: graded(8, 8.5).conditionAssessment }, ["spot-1"]]] as const) {
        const app = await server({ answer, looks: [look({ side: "back", frame: "corner", corner: "top-left" }), look(), look({ x: .31 })] });
        try {
            const { body: { id } } = await app.post("", {}), reply = await app.post(`/${id}/looks`, {});
            assert.deepEqual(reply.body.looks.map((item: { id: string }) => item.id), ids);
            assert.ok(!JSON.stringify(app.asked).includes("confidence"));
        } finally { app.close(); }
    }
});

test("nobody is asked to touch, clean or bend a card, or to open a graded case", () => {
    const words = ["Rub the spot with a cloth.", "Wipe the glare off.", "Run your nail along the line.", "Gently press on the corner.", "Clean the card first.", "Take the card out of the PSA slab.", "Bend it slightly.", "Touch the line."];
    for (const text of words) for (const key of ["how", "take", "question"]) assert.equal(safeLooks({ looks: [look({ [key]: text })] }, "looks", "spot", BOX, 8).length, 0, `${key}: ${text}`);
    for (const text of ["Is there a bend line here?", "Is the edge clean and even?", "Does it look pressed in?"]) assert.equal(safeLooks({ looks: [look({ question: text })] }, "looks", "spot", BOX, 8).length, 1, text);
    for (const bad of [look({ x: 4 }), look({ side: "left" }), look({ question: null }), look({ place: "" }), null, 3]) assert.equal(safeLooks({ looks: [bad] }, "looks", "spot", BOX, 8).length, 0);
    for (const text of [LOOKS_INSTRUCTIONS, NOTE_INSTRUCTIONS]) assert.match(text, /Never ask anyone to touch, rub/);
});

test("a finished check earns a 9 on the same grade, uncharged, and the lamp photos a 10", async () => {
    const app = await server({ finals: [count => graded(10, 10, { closeLooks: sees(count) }), count => graded(10, 10, { closeLooks: sees(count) })] });
    try {
        const { body: { id, psa } } = await app.post("", {}), { body: { looks } } = await app.post(`/${id}/looks`, {});
        assert.equal(psa, 8);
        const nine = (await app.post(`/${id}/final`, { looks, progress: progress({ answers: { "spot-1": "no" } }) })).body;
        assert.deepEqual([nine.id, nine.psa, nine.cgc, nine.mint.title, nine.savedToGrades, nine.savedForTraining], [id, 9, 9.5, "It earned a 9", true, true]);
        assert.deepEqual(nine.mint.findings.map((item: any) => [item.place, item.wear, item.more.length]), [["Back corners", false, 3]]);
        const saved = await app.saved(id);
        assert.deepEqual([saved.psa, saved.mint.title], [9, "It earned a 9"]);
        const ten = (await app.post(`/${id}/final`, { looks, progress: progress({ answers: { "spot-1": "no" }, photos: added([...CORNERS, "lamp-left", "lamp-right"]) }) })).body;
        assert.deepEqual([ten.psa, ten.cgc, ten.mint.title], [10, 10, "It's mint"]);
        assert.ok(app.asked.at(-1)!.prompt.lampGuide);
        assert.equal(app.charges(), 1);
        const index = fs.readFileSync(path.join(app.directory, "training", "index.ndjson"), "utf8").trim().split("\n").map(line => JSON.parse(line));
        assert.deepEqual(index.map(entry => entry.closerLookOf ?? null), [null, id, id], "every photo is kept, with the grade it belongs to");
    } finally { app.close(); }
});

test("a skipped or unclear photo, a missing answer or an unfinished check keeps the 8, whatever the AI says", async () => {
    const clean = (count: number) => graded(10, 10, { closeLooks: sees(count) });
    const app = await server({ finals: [clean, clean, clean, count => graded(10, 10, { closeLooks: sees(count, { 1: { sees: "unclear", found: "Blurred" } }) }), count => graded(10, 10, { closeLooks: sees(count - 1) })] });
    try {
        const { body: { id } } = await app.post("", {}), { body: { looks } } = await app.post(`/${id}/looks`, {}), done = { answers: { "spot-1": "no" } };
        for (const sent of [progress({ ...done, photos: added(CORNERS.slice(0, 3)) }), progress(), progress({ ...done, closed: false })])
            assert.deepEqual([(await app.post(`/${id}/final`, { looks, progress: sent })).body].map(result => [result.psa, result.cgc]), [[8, 8.5]]);
        const blurred = (await app.post(`/${id}/final`, { looks, progress: progress(done) })).body;
        assert.deepEqual([blurred.psa, blurred.mint.unclear], [8, ["back-top-right"]]);
        assert.match(blurred.mint.summary, /Take it again/);
        assert.deepEqual((await app.post(`/${id}/final`, { looks, progress: progress(done) })).body.mint.unclear, ["back-bottom-left"], "a photo the AI said nothing about doesn't count");
    } finally { app.close(); }
});

test("a flaw found up close holds the 8 or lowers the grade, and is shown first", async () => {
    const nick = { 3: { sees: "flaw", found: "A small white nick", x: .4, y: .7 } };
    const app = await server({ looks: [], finals: [count => graded(9, 9.5, { closeLooks: sees(count, nick) }), count => graded(6, 6.5, { closeLooks: sees(count, nick) }, "White on the back corners.")] });
    try {
        const { body: { id } } = await app.post("", {}), { body: { looks } } = await app.post(`/${id}/looks`, {});
        const held = (await app.post(`/${id}/final`, { looks, progress: progress() })).body;
        assert.deepEqual([held.psa, held.mint.title, held.mint.summary], [8, "It stays at 8", "Back, bottom left corner: a small white nick. That keeps it from a 9."]);
        assert.deepEqual(held.mint.findings.map((item: any) => [item.look, item.place, item.wear, item.focus]), [["back-bottom-left", "Back, bottom left corner", true, "40% 70%"], ["back-top-left", "The other back corners", false, "50% 22%"]]);
        const lower = (await app.post(`/${id}/final`, { looks, progress: progress() })).body;
        assert.deepEqual([lower.psa, lower.mint.title, (await app.saved(id)).psa], [6, "Not mint", 6]);
        assert.equal((await app.post(`/${id}/final`, { looks, progress: progress() })).status, 502, "an unreadable answer changes nothing");
        assert.equal((await app.saved(id)).psa, 6);
    } finally { app.close(); }
});

test("a note is answered with the photos that would show it, and reaches the final look as a report", async () => {
    const app = await server({ finals: [count => graded(9, 9.5, { closeLooks: sees(count) })] });
    try {
        const { body: { id } } = await app.post("", {}), { body: { looks } } = await app.post(`/${id}/looks`, {});
        const { body: { looks: extra } } = await app.post(`/${id}/note`, { note: "a line that catches the light", about: looks[0] });
        assert.deepEqual(extra.map((item: any) => [item.id, item.ask, item.question]), [["spot-1-photo-1", "Take one in bright sun", undefined]]);
        const sent = progress({ notes: { "spot-1": "a line that catches the light" }, followUps: { "spot-1": extra }, photos: added([...CORNERS, "spot-1-photo-1"]) });
        assert.equal((await app.post(`/${id}/final`, { looks, progress: sent })).body.psa, 9);
        const { prompt } = app.asked.at(-1)!;
        assert.equal(prompt.closerLook[0].note, "a line that catches the light");
        assert.deepEqual([prompt.photos.length, prompt.photos[6].asked], [7, "Take one in bright sun"]);
        for (const note of ["", "x".repeat(501), 5]) assert.equal((await app.post(`/${id}/note`, { note })).status, 400);
    } finally { app.close(); }
});

test("a closer look needs this account's own grade, from the same photos, on a loose card at 8 or better", async () => {
    const app = await server();
    try {
        const { body: { id } } = await app.post("", {});
        app.as("user-2");
        assert.equal((await app.post(`/${id}/looks`, {})).status, 404);
        app.as("user-1");
        assert.equal((await app.post("/00000000-0000-4000-8000-000000000001/looks", {})).status, 404);
        const same = progress({ photos: { ...added(CORNERS), [CORNERS[0]!]: app.photos.front } });
        for (const sent of [same, progress({ photos: {} }), progress({ photos: { [CORNERS[0]!]: "https://example.com/a.jpg" } }), progress({ followUps: { "anything-else": [{ id: "back-top-left" }] } })])
            assert.equal((await app.post(`/${id}/final`, { looks: [], progress: sent })).status, 400);
        for (let call = 0; call < 20; call++) assert.equal((await app.post(`/${id}/looks`, {})).status, 200);
        assert.equal((await app.post(`/${id}/looks`, {})).status, 400, "one grade can't be used for endless free AI");
        assert.ok(app.asked.every(item => item.step === "Choose mint photos"));
    } finally { app.close(); }
    for (const answer of [first({ holder: "slab" }), first({ holder: "hard" })]) {
        const cased = await server({ answer });
        try { const { body } = await cased.post("", {}); assert.equal(body.psa, 8); assert.equal((await cased.post(`/${body.id}/looks`, {})).status, 400); assert.equal(cased.asked.length, 0); } finally { cased.close(); }
    }
});

test("the final look uses the same rubric, may drop a mark a close-up disproves, and fits its spending limit", () => {
    assert.ok(FINAL_INSTRUCTIONS.includes(DUAL_GRADE_CONDITION_INSTRUCTIONS));
    assert.match(FINAL_INSTRUCTIONS, /leave it out of the findings, the summary and the grade/);
    assert.ok(Object.keys(FINAL_SCHEMA.properties).indexOf("closeLooks") < Object.keys(FINAL_SCHEMA.properties).indexOf("conditionAssessment"));
    const held = estimateRequestUsd({ model: "gpt-6.2-sol", max_output_tokens: 6500, instructions: FINAL_INSTRUCTIONS, schema: FINAL_SCHEMA, notes: "x".repeat(8000), images: Array.from({ length: MAX_MINT_PHOTOS }, () => "data:image/jpeg;base64,") }, "standard");
    assert.ok(held <= .35 && held * 2 < STAGE_CEILINGS.mint, String(held));
});
