import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

// Takes the owner's card photos into the training folder: one straightened crop per card, labeled.
//
//   npm run cards:intake                      photos in inbox\ (moved to sheets\ once cropped), labeled up to $1
//   npm run cards:intake -- --from camera     a folder that stays where it is (here, the camera folder)
//   npm run cards:intake -- --no-label        crop only, no AI labels
//   npm run cards:intake -- --max-spend 3     raise the run's AI spending cap, in USD
//   npm run cards:intake -- --no-ai-corners   never ask the AI corner finder, even when no card is found
//   npm run cards:intake -- --limit 20        only the first 20 photos
//
// AI calls are paid at OpenAI's Flex rate (half price) unless POKESCOUT_AI_TIER says otherwise.
// The training folder is POKESCOUT_TRAINING_DIR, or Pictures\Pokescout card training.

const { values } = parseArgs({ options: {
    from: { type: "string", default: "inbox" }, "max-spend": { type: "string", default: "1" }, limit: { type: "string" },
    "no-label": { type: "boolean", default: false }, "no-ai-corners": { type: "boolean", default: false },
} });
process.env.POKESCOUT_AI_TIER ||= "flex";
const maxSpendUsd = Number(values["max-spend"]);
if (!(maxSpendUsd >= 0 && maxSpendUsd <= 20)) throw new Error("--max-spend takes 0 to 20 (USD).");
const limit = values.limit === undefined ? undefined : Number(values.limit);
if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) throw new Error("--limit takes a whole number of photos.");

const { createTrainingStore } = await import("../server/training/store.ts");
const { runIntake } = await import("../server/training/intake.ts");
type PhotoLabel = import("../server/training/intake.ts").PhotoLabel;

const store = createTrainingStore();
await fs.mkdir(store.folders.inbox, { recursive: true });
// Whole-photo labels from the earlier labeling run (labels.ndjson beside the folders), so single-card photos are labeled for free.
const photoLabels = new Map<string, PhotoLabel>();
try {
    for (const line of (await fs.readFile(path.join(store.folders.root, "labels.ndjson"), "utf8")).split("\n")) {
        if (!line.trim()) continue;
        const entry = JSON.parse(line) as { file?: string; label?: PhotoLabel };
        if (entry.file && entry.label) photoLabels.set(entry.file, entry.label);
    }
} catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }

console.log(`Training folder: ${store.folders.root}\nTaking photos from ${values.from} (AI cap $${maxSpendUsd.toFixed(2)}, ${process.env.POKESCOUT_AI_TIER} tier)`);
const started = Date.now();
const report = await runIntake({ store, from: values.from!, aiCorners: !values["no-ai-corners"], label: !values["no-label"], maxSpendUsd,
    photoLabels, limit, log: line => console.log(line) });
console.log(`
${report.photos} photos in ${Math.round((Date.now() - started) / 1000)} s: ${report.sheets} new, ${report.alreadyIn} already taken in.
${report.crops} crops cut; ${report.closeUps} close-ups kept whole; ${report.noCard} with no whole card; ${report.repeats} repeat shots marked.
Labels: ${report.labeled} by the model, ${report.labeledFree} from earlier photo labels; ${report.unlabeled} crops still unlabeled.
AI spend this run: $${report.spentUsd.toFixed(4)} (${report.aiCornerCalls} corner-finder calls)${report.stoppedAtCap ? ", stopped at the cap" : ""}.
${report.failed.length ? `Failed: ${report.failed.map(item => `${item.photo} (${item.error})`).join("; ")}` : "No failures."}
Review the crops in the app: account menu, then Training photos.`);
