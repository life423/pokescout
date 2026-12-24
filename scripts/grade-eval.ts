// Measures the in-person grader against cards whose grade is already known. It asks the
// real grader (the same instructions, schema and limits the Grade page uses) and spends real money.
//   node --import tsx scripts/grade-eval.ts CASES.json --out RUN.json [--set raw] [--split tune] [--limit N] [--max-usd 1] [--workers 4] [--card-limit-usd 0.05]
//   node --import tsx scripts/grade-eval.ts CASES.json --rescore RUN.json     free: applies today's limits to saved answers
// --method flaws asks for the corner-by-corner flaw list instead (server/grading/flaw-list.ts) and counts it with --rule strict, loose or definite.
// Compare models with POKESCOUT_GRADE_MODEL and POKESCOUT_GRADE_EFFORT. Cases and photos stay outside the repo:
//   [{ "id": "a", "set": "slab", "split": "tune", "psa": 8, "photos": [{ "file": "front.jpg", "role": "front" }, ...] }]
// A case without an exact grade can give a range instead: "min": 7, "max": 9.
import "dotenv/config";
import { writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { withAiUsageContext } from "../server/ai/usage-context.ts";
import { aiSpending, STAGE_CEILINGS } from "../server/ai/spending.ts";
import { GRADE_EFFORT, GRADE_MODEL } from "../server/ai/text.ts";
import { createPhotoGrader, parsePhotos, photoGradeResult } from "../server/grading/photo-grade.ts";
import { countFlaws, COUNTING_RULES, listFlaws, validFlawList, type CountingRule, type FlawView } from "../server/grading/flaw-list.ts";
import { summarize, type Case, type Outcome } from "./grade-eval/score.ts";
import type { PhotoRole } from "../shared/photo-grade.ts";

const flag = (name: string) => { const at = process.argv.indexOf(name); return at >= 0 ? process.argv[at + 1] : undefined; };
const file = process.argv[2];
if (!file || file.startsWith("--") || !flag("--out") && !flag("--rescore")) { console.error("Usage: grade-eval.ts CASES.json --out RUN.json | --rescore RUN.json"); process.exit(2); }
// The app never sets aside more than this for one grade. Stronger models need more room for their worst case,
// so a test run may ask for up to 20 cents. It only changes this program, and the daily limit still applies.
const cardLimit = Number(flag("--card-limit-usd") ?? STAGE_CEILINGS.grade);
if (!(cardLimit > 0 && cardLimit <= 0.2)) { console.error("--card-limit-usd must be above 0 and at most 0.20."); process.exit(2); }
STAGE_CEILINGS.grade = cardLimit;
const method = flag("--method") ?? "grade", rule = (flag("--rule") ?? "strict") as CountingRule;
if (!["grade", "flaws"].includes(method) || !COUNTING_RULES.includes(rule)) { console.error("--method is grade or flaws, and --rule is strict, loose or definite."); process.exit(2); }
const root = path.dirname(path.resolve(file));
const cases = (JSON.parse(await fs.readFile(file, "utf8")) as Case[])
    .filter(item => (!flag("--set") || item.set === flag("--set")) && (!flag("--split") || item.split === flag("--split")))
    .slice(0, Number(flag("--limit") ?? Infinity));

const read = (item: Case, output: unknown, extra: Pick<Outcome, "costUsd" | "ms">): Outcome => {
    if (method === "flaws") {
        const { grade } = validFlawList(output, item.photos.length) ? countFlaws(output, rule) : { grade: null };
        return { id: item.id, status: grade === null ? "ungradable" : "graded", raw: grade, psa: grade, cgc: null, condition: null, findings: [], summary: "", output, ...extra };
    }
    const result = photoGradeResult(item.id, output, item.photos.map(photo => photo.role));
    const reading = (output as { conditionAssessment?: { grade: number | null; findings?: Outcome["findings"] } } | null)?.conditionAssessment;
    return { id: item.id, status: result.status, raw: reading?.grade ?? null, psa: result.psa, cgc: result.cgc, condition: result.condition,
        findings: reading?.findings ?? [], summary: result.summary, output, ...extra };
};
const dataUrl = async (name: string) => {
    const bytes = await fs.readFile(path.resolve(root, name));
    const type = bytes[0] === 0x89 ? "png" : bytes[0] === 0x52 ? "webp" : "jpeg";
    return `data:image/${type};base64,${bytes.toString("base64")}`;
};

let outcomes: Outcome[];
if (flag("--rescore")) {
    const saved = JSON.parse(await fs.readFile(flag("--rescore")!, "utf8")) as { outcomes: Outcome[] };
    const byId = new Map(cases.map(item => [item.id, item]));
    outcomes = saved.outcomes.flatMap(row => byId.has(row.id) ? [read(byId.get(row.id)!, row.output, { costUsd: row.costUsd, ms: row.ms })] : []);
} else {
    // Ask again every time: a saved answer would hide how much the grader varies.
    process.env.POKESCOUT_AI_FRESH = "1";
    const grade = createPhotoGrader(), limit = Number(flag("--max-usd") ?? 1);
    outcomes = [];
    let spent = 0;
    const waiting = cases.values();
    // A few cards at once: each still asks the grader exactly as the app does.
    const work = async () => { for (const item of waiting) {
        if (spent >= limit) { console.log(`Stopped at the $${limit} limit.`); break; }
        const searchId = randomUUID(), started = performance.now();
        let last: Outcome;
        try {
            const images = await Promise.all(item.photos.map(photo => dataUrl(photo.file)));
            const photos = parsePhotos({ front: images[0], back: images[1], closeUps: images.slice(2) });
            const run = await withAiUsageContext({ searchId }, async () => method === "flaws"
                ? { output: await listFlaws(photos.images, item.photos.map(photo => photo.view ?? photo.role) as FlawView[]) }
                : grade({ ...photos, roles: item.photos.map(photo => photo.role) as PhotoRole[] }));
            const costUsd = (await aiSpending.summary(searchId)).committedUsd;
            spent += costUsd;
            last = read(item, run.output, { costUsd, ms: Math.round(performance.now() - started) });
        } catch (error) {
            const costUsd = (await aiSpending.summary(searchId).catch(() => null))?.committedUsd ?? 0;
            spent += costUsd;
            last = { id: item.id, status: "error", raw: null, psa: null, cgc: null, condition: null, findings: [], output: null, costUsd,
                ms: Math.round(performance.now() - started), summary: error instanceof Error ? error.message : String(error) };
        }
        outcomes.push(last);
        console.log(`${item.id}: known ${item.psa ?? `${item.min}-${item.max}`}, AI ${last.raw}, final ${last.psa} (${last.status}, ${(last.ms / 1000).toFixed(0)}s)`);
        // Written in one go, so cards finishing together can't interleave.
        writeFileSync(flag("--out")!, JSON.stringify({ model: GRADE_MODEL, effort: GRADE_EFFORT, outcomes }, null, 1));
    } };
    await Promise.all(Array.from({ length: Number(flag("--workers") ?? 4) }, work));
}
// Money set aside from the day's shared AI limit but not spent goes back before the program closes.
await aiSpending.returnUnused();
console.log(JSON.stringify(summarize(cases, outcomes), null, 1));
