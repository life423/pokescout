// Overnight pre-grading through OpenAI's Batch API, at half the standard price
// (a quarter of Fast). Each card is searched the way the app searches it, but
// every photo check the shared grade store cannot answer is queued instead of
// sent. The queue goes out as one batch; its answers are saved in the grade
// store and the saved-answer cache under the exact keys a live search uses.
// The search then runs again for the next stage (first looks, then full
// condition checks), until nothing is left to queue. A daytime search of the
// same card reuses those grades and pays only for new listings, the finalist
// check and the comparison.
//   node --import tsx scripts/overnight-grade.ts "Dark Blastoise 3/82 Team Rocket" ["Typhlosion 17/111 Neo Genesis" ...]
// With no cards named it reads data/overnight-cards.json: [{ "text": "...", "pick": "optional printing text" }].
// It spends real eBay calls (searches use the automation pacing) and real AI
// money (booked in the spending ledger at the batch price). Nothing is bought or bid on.
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import "dotenv/config";
import { DATA_DIR } from "../server/lib/paths.ts";
import { prepareCardSearch } from "../server/search/plan.ts";
import { withAiUsageContext } from "../server/ai/usage-context.ts";
import { countInputTokens } from "../server/ai/token-count.ts";
import { SearchCostLimitError } from "../server/ai/spending.ts";
import { setBatchCollector, reserveBatchItem, saveBatchAnswer, type DeferredAnalysis, type ReservedAnalysis } from "../server/ai/text.ts";
import { createSearchRuns } from "../server/search/search-run.ts";
import type { PrintingGroup } from "../shared/search-pipeline.ts";

const MAX_ROUNDS = 4;
const BATCH_FILE_BYTES = 150 * 1024 * 1024; // OpenAI accepts up to 200 MB per batch file.
const POLL_MS = 60_000, WAIT_MS = 20 * 60 * 60_000;
const apiKey = process.env.OPENAI_API_KEY?.trim();
if (!apiKey) throw new Error("OPENAI_API_KEY is not set.");
const auth = { authorization: `Bearer ${apiKey}` };

const named = process.argv.slice(2).filter(arg => !arg.startsWith("--"));
const cards: { text: string; pick?: string }[] = named.length ? named.map(text => ({ text }))
    : JSON.parse(await fs.readFile(path.join(DATA_DIR, "overnight-cards.json"), "utf8"));
const started = Date.now();
const elapsed = () => `${Math.round((Date.now() - started) / 1000)}s`;

const queued = new Map<string, DeferredAnalysis>();
setBatchCollector(item => { queued.set(item.key, item); });

/** Runs one card's search to its end, continuing with a printing when one must be chosen. */
async function search(card: { text: string; pick?: string }) {
    const searchId = randomUUID();
    const plan = await withAiUsageContext({ searchId }, () => prepareCardSearch({ input: card.text }, new AbortController().signal));
    if (plan.criteria.grader !== "raw") { console.log(`  ${card.text}: graded requests are not pre-graded.`); return; }
    const runs = createSearchRuns();
    let groups: PrintingGroup[] = [], note = "";
    const watch = () => runs.watch(searchId, event => {
        if (event.type === "outcome") { groups = event.outcome.status === "needs-selection" ? event.outcome.groups : []; note = event.outcome.status; }
        if (event.type === "error") note = `error: ${event.message}`;
    })!.done;
    await runs.start(searchId, { kind: "new", criteria: { ...plan.criteria, year: plan.year ?? 0 } });
    await watch();
    const pick = card.pick?.toLowerCase();
    const chosen = !groups.length ? undefined : !pick || pick === "largest"
        ? [...groups].sort((a, b) => b.listingIds.length - a.listingIds.length)[0]
        : groups.find(group => `${group.card.name} ${group.card.set} ${group.card.number} ${group.criteria.finish ?? ""}`.toLowerCase().includes(pick));
    if (chosen) { await runs.start(searchId, { kind: "continue", selected: chosen.key }); await watch(); }
    console.log(`[${elapsed()}]   ${card.text}: ${note}${chosen ? ` (printing ${chosen.card.set} ${chosen.card.number})` : ""}`);
}

async function api(url: string, init?: RequestInit) {
    const response = await fetch(`https://api.openai.com/v1/${url}`, { ...init, headers: { ...auth, ...init?.headers } });
    if (!response.ok) throw new Error(`OpenAI ${url} returned HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
    return response;
}

/** Sends the queued checks as batches, waits for them and saves every answer. */
async function runBatches(items: DeferredAnalysis[]) {
    const chunks: DeferredAnalysis[][] = [[]];
    let bytes = 0;
    const lines = new Map<string, string>();
    for (const item of items) {
        const { service_tier: _tier, ...body } = item.body;
        const line = JSON.stringify({ custom_id: item.key, method: "POST", url: "/v1/responses", body });
        if (bytes + line.length > BATCH_FILE_BYTES && chunks.at(-1)!.length) { chunks.push([]); bytes = 0; }
        chunks.at(-1)!.push(item); lines.set(item.key, line); bytes += line.length + 1;
    }
    const batches: { id: string; items: Map<string, ReservedAnalysis> }[] = [];
    const full = new Set<string>();
    for (const chunk of chunks) {
        const held = new Map<string, ReservedAnalysis>();
        for (const item of chunk) {
            const id = item.context.searchId;
            if (!id || full.has(id)) continue;
            try {
                const tokens = await countInputTokens(item.body, apiKey!);
                held.set(item.key, await reserveBatchItem(item, tokens));
            } catch (error) {
                if (!(error instanceof SearchCostLimitError)) throw error;
                full.add(id);
            }
        }
        if (!held.size) continue;
        const form = new FormData();
        form.append("purpose", "batch");
        form.append("file", new Blob([[...held.keys()].map(key => lines.get(key)).join("\n") + "\n"], { type: "application/jsonl" }), "overnight.jsonl");
        const file: any = await (await api("files", { method: "POST", body: form })).json();
        const batch: any = await (await api("batches", { method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ input_file_id: file.id, endpoint: "/v1/responses", completion_window: "24h", metadata: { app: "pokescout-overnight" } }) })).json();
        console.log(`[${elapsed()}] Batch ${batch.id}: ${held.size} checks sent.`);
        batches.push({ id: batch.id, items: held });
    }
    let saved = 0, unusable = 0, failed = 0;
    for (const batch of batches) {
        let state: any;
        for (const deadline = Date.now() + WAIT_MS; ;) {
            state = await (await api(`batches/${batch.id}`)).json();
            if (["completed", "failed", "expired", "cancelled"].includes(state.status)) break;
            if (Date.now() > deadline) { console.log(`  Batch ${batch.id} is still ${state.status}; its answers are not saved.`); break; }
            await new Promise(resolve => setTimeout(resolve, POLL_MS));
        }
        console.log(`[${elapsed()}] Batch ${batch.id}: ${state.status} ${JSON.stringify(state.request_counts)}`);
        if (state.error_file_id) {
            const text = await (await api(`files/${state.error_file_id}/content`)).text();
            failed += text.split("\n").filter(Boolean).length;
            console.log(`  First error: ${text.split("\n")[0]?.slice(0, 300)}`);
        }
        if (!state.output_file_id) continue;
        const output = await (await api(`files/${state.output_file_id}/content`)).text();
        for (const line of output.split("\n").filter(Boolean)) {
            const row = JSON.parse(line), item = batch.items.get(row.custom_id);
            if (!item) continue;
            if (row.response?.status_code !== 200) { failed++; continue; }
            (await withAiUsageContext(item.context, () => saveBatchAnswer(item, row.response.body))) ? saved++ : unusable++;
        }
    }
    console.log(`[${elapsed()}] Saved ${saved} answers, ${unusable} unusable, ${failed} failed.`);
}

console.log(`Overnight pre-grading of ${cards.length} card${cards.length === 1 ? "" : "s"}.`);
for (let round = 1; round <= MAX_ROUNDS; round++) {
    queued.clear();
    console.log(`[${elapsed()}] Round ${round}: searching`);
    for (const card of cards) await search(card);
    if (!queued.size) { console.log(`[${elapsed()}] Nothing left to queue.`); break; }
    const steps = [...queued.values()].reduce<Record<string, number>>((all, item) => ({ ...all, [item.step]: (all[item.step] ?? 0) + 1 }), {});
    console.log(`[${elapsed()}] Round ${round}: ${queued.size} photo checks queued ${JSON.stringify(steps)}`);
    await runBatches([...queued.values()]);
}
setBatchCollector(null);
console.log(`Done in ${elapsed()}. Batch costs are recorded against each original search.`);
