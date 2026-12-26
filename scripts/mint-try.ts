// One real closer look, through the real routes: node --import tsx scripts/mint-try.ts <photos folder> <folder for the answers> [env file]
// MINT_TRY_NOTE is what the owner types; without it nothing is typed. MINT_TRY_LOOSE=1 treats a card in a grading case as loose, for photos cut down to the card.
// Paid. It keeps everything in its own temporary folder and never touches the live database.
import dotenv from "dotenv";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import type { AddressInfo } from "node:net";

const [photos, out, env] = process.argv.slice(2) as [string, string, string?];
if (!process.env.MINT_TRY_FAKE) dotenv.config({ path: env, quiet: true });
for (const name of Object.keys(process.env)) if (/SQL|STORAGE/i.test(name)) delete process.env[name];
const dir = process.env.POKEMON_FLIPPER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "mint-try-"));
process.env.POKEMON_FLIPPER_STORAGE = "file";

fs.writeFileSync(path.join(dir, "ai-spending.json"), JSON.stringify({ version: 1, paused: false, perSearchCapUsd: null }));

const { default: express } = await import("express");
const { createPhotoGrader, PAGE_ASK } = await import("../server/grading/photo-grade.ts");
const { photoGradeRoutes } = await import("../server/grading/routes.ts");
const { savedGrades } = await import("../server/grading/saved-grades.ts");
const { createTrainingData } = await import("../server/grading/training-data.ts");
const { storageBackend } = await import("../server/storage/config.ts");
if (storageBackend() !== "file") throw new Error("The live database is still on. Stopped before spending anything.");
// Its own prepaid budget, in place of the live one: no call starts once this much has been set aside.
const { aiSpending, createAiSpendingGuard } = await import("../server/ai/spending.ts");
const CAP = 0.9e9;
let allocated = 0;
Object.assign(aiSpending, createAiSpendingGuard({ directory: dir, allocate: async (_day, need) => {
    if (process.env.MINT_TRY_DEBUG) console.log("need", need / 1e9);
    const granted = need > 0 && allocated + need <= CAP ? Math.min(Math.max(need, 0.25e9), CAP - allocated) : 0;
    return { allocated: allocated += granted, granted };
}, release: async (_day, amount) => { allocated -= amount; } }));
const grader = createPhotoGrader({ ask: PAGE_ASK }), holders: unknown[] = [];
const asLoose: typeof grader = async (...ask) => {
    const run = await grader(...ask), output = run.output as { holder?: unknown };
    holders.push(output.holder);
    return { ...run, output: { ...output, holder: "none" } };
};
const fake = process.env.MINT_TRY_FAKE ? await import("../test/fixtures/mint-app.ts") : null;

const app = express();
app.use(express.json({ limit: "34mb" }));
app.use("/", photoGradeRoutes({ required: () => false, daily: async () => ({ committedUsd: 0, limitUsd: 1 }), training: createTrainingData({ directory: path.join(dir, "training") }), history: savedGrades(path.join(dir, "history"), null as never),
    ...process.env.MINT_TRY_LOOSE && { grade: asLoose as never }, ...fake && { grade: (async () => { throw new Error("fake"); }) as never } }));
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const base = fake ? null : `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const fakeApp = fake && await fake.mintApp({ finals: [(count: number) => fake.graded(9, 9.5, { closeLooks: fake.sees(count, { 3: { sees: "flaw", found: "A small white nick", x: .4, y: .6 } }) })] });
const post = async (url: string, body: object) => {
    const started = Date.now(), reply = await fetch((base ?? `${fakeApp!.base}/api/photo-grade`) + url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const answer = await reply.json() as any;
    console.log(`${url} ${reply.status} ${((Date.now() - started) / 1000).toFixed(1)}s`);
    if (!reply.ok) throw new Error(`${url}: ${JSON.stringify(answer)}`);
    return answer;
};
const file = (name: string) => `data:image/jpeg;base64,${fs.readFileSync(path.join(photos, `${name}.jpg`)).toString("base64")}`;
const log: Record<string, unknown> = {};
fs.mkdirSync(out, { recursive: true });
const save = () => fs.writeFileSync(path.join(out, `try-${path.basename(dir)}.json`), JSON.stringify(log, null, 1));
try {
    const first = { front: file("front"), back: file("back") };
    const grade = log.grade = await post("/", { photos: first });
    save();
    if (grade.status !== "graded" || grade.psa !== 8) throw new Error(`The first look gave ${grade.status} ${grade.psa}, so there is no closer look to try.`);
    const { looks } = log.looks = await post(`/${grade.id}/looks`, { photos: first });
    const NOTE = process.env.MINT_TRY_NOTE ?? "";
    const asked = log.note = NOTE ? await post(`/${grade.id}/note`, { photos: first, note: NOTE, about: null }) : { looks: [] };
    const spare = ["bottom-left-close", "extra-1", "extra-2"];
    const progress = { at: 0, answers: Object.fromEntries(looks.filter((look: any) => look.question).map((look: any) => [look.id, "no"])), notes: NOTE ? { "anything-else": NOTE } : {}, skipped: [], followUps: NOTE ? { "anything-else": asked.looks } : {}, closed: true,
        photos: { "back-top-left": file("top-left"), "back-top-right": file("top-right"), "back-bottom-right": file("bottom-right"), "back-bottom-left": file("bottom-left"),
            ...Object.fromEntries(asked.looks.map((look: any, index: number) => [look.id, file(spare[index]!)])) } };
    const final = log.final = await post(`/${grade.id}/final`, { photos: first, looks, progress });
    console.log(JSON.stringify({ first: [grade.psa, grade.cgc, grade.holder], questions: looks.map((look: any) => look.question ?? look.id), asked: asked.looks.map((look: any) => look.ask), final: [final.psa, final.cgc, final.mint], costUsd: final.costUsd ?? grade.costUsd }, null, 1));
} catch (error) { log.error = String(error); console.error(error); process.exitCode = 1; }
finally {
    if (holders.length) { log.holderSeen = holders[0]; console.log("Holder the AI saw:", holders[0]); }
    save();
    const { calls, spentUsd } = Object.values((JSON.parse(fs.readFileSync(path.join(dir, "ai-spending-v2.json"), "utf8")) as any).searches ?? {}).reduce((sum: any, item: any) => ({ calls: [...sum.calls, item], spentUsd: sum.spentUsd + (item.spentUsd ?? 0) }), { calls: [], spentUsd: 0 }) as any;
    console.log("Spent:", spentUsd, JSON.stringify(calls).slice(0, 3000));
    console.log("Files:", dir);
    server.close(); fakeApp?.close();
}
