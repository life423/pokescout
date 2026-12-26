// Runs one real card search end to end without the browser, through the same
// server search run the app streams, and prints where its AI money went, call
// by call. It uses the same ledgers and saved evidence as the app, so it
// spends real money and real eBay calls.
//   node --import tsx scripts/live-search.ts "1999 Blastoise 2/102 base set unlimited holo"
// Add --ungraded-only to refuse graded requests and --workers N to change how
// many reviews run at once. When the search asks for a printing, --pick TEXT
// continues with the first group whose card name or set contains TEXT, or the
// group with the most listings when TEXT is "largest". Nothing is bought or bid on.
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import "dotenv/config";
import { DATA_DIR } from "../server/lib/paths.ts";
import { prepareCardSearch } from "../server/search/plan.ts";
import { withProviderContext } from "../server/lib/provider-context.ts";
import { withAiUsageContext } from "../server/ai/usage-context.ts";
import { aiSpending } from "../server/ai/spending.ts";
import { createSearchRuns } from "../server/search/search-run.ts";
import { browseSearchAllowance } from "../server/ebay/search-budget.ts";
import type { PrintingGroup } from "../shared/search-pipeline.ts";

const flag = (name: string) => { const at = process.argv.indexOf(name); return at >= 0 ? process.argv[at + 1] : undefined; };
const workers = flag("--workers") ? Number(flag("--workers")) : undefined;
const pick = flag("--pick")?.toLowerCase();
const text = process.argv.slice(2).filter((arg, at, all) => !arg.startsWith("--") && !["--workers", "--pick"].includes(all[at - 1] ?? "")).join(" ").trim();
if (!text) { console.error("Describe the card, for example: \"1999 Blastoise 2/102 base set unlimited holo\""); process.exit(2); }
const started = Date.now();
const elapsed = () => `${((Date.now() - started) / 1000).toFixed(0)}s`;
const searchId = randomUUID();

const plan = await withProviderContext({ browseMode: "interactive-card-search" }, () =>
    withAiUsageContext({ searchId }, () => prepareCardSearch({ input: text }, new AbortController().signal)));
console.log(`[${elapsed()}] Interpreted: ${JSON.stringify(plan.criteria)} (${plan.catalogStatus}${plan.requiresReview ? ", needs a printing choice" : ""})`);
if (plan.criteria.grader !== "raw" && process.argv.includes("--ungraded-only")) throw new Error("This request is graded.");

const runs = createSearchRuns({ ...(workers && { workers }) });
await runs.start(searchId, { kind: "new", criteria: { ...plan.criteria, year: plan.year ?? 0 } });
let reviewed = 0;
let groups: PrintingGroup[] = [];
const watch = () => runs.watch(searchId, event => {
    switch (event.type) {
        case "batch": console.log(`[${elapsed()}] Listings so far: ${event.data.searched}`); break;
        case "phase": console.log(`[${elapsed()}] ${event.phase} (${event.total})`); break;
        case "reviewed": if (++reviewed % 25 === 0) console.log(`[${elapsed()}] ${reviewed} reviews done`); break;
        case "resolved": console.log(`[${elapsed()}] Printing chosen: ${event.group.card.name} ${event.group.card.set} ${event.group.card.number}`); break;
        case "outcome":
            console.log(`\n[${elapsed()}] Outcome: ${event.outcome.status}${event.outcome.note ? ` (${event.outcome.note})` : ""}`);
            for (const pick of event.outcome.evaluation?.recommendations ?? []) console.log(`  ${pick.label}: ${pick.listingId} — ${pick.reason}`);
            groups = event.outcome.status === "needs-selection" ? event.outcome.groups : [];
            for (const group of groups) console.log(`  printing: ${group.card.name} · ${group.card.set} ${group.card.number} ${group.criteria.finish ?? "any"} (${group.listingIds.length} listings)`);
            break;
        case "stopped": console.log(`[${elapsed()}] Stopped`); break;
        case "error": console.log(`[${elapsed()}] Error: ${event.message}`); break;
    }
})!.done;
await watch();
const chosen = !pick || !groups.length ? undefined : pick === "largest"
    ? [...groups].sort((a, b) => b.listingIds.length - a.listingIds.length)[0]
    : groups.find(group => `${group.card.name} ${group.card.set} ${group.card.number} ${group.criteria.finish ?? ""}`.toLowerCase().includes(pick));
if (chosen) {
    console.log(`[${elapsed()}] Continuing with ${chosen.card.name} · ${chosen.card.set} ${chosen.card.number}`);
    await runs.start(searchId, { kind: "continue", selected: chosen.key });
    await watch();
}
await report();
// Hand the day's spare money back: the idle timer doesn't keep the process alive, so without this it stays counted as spent.
await aiSpending.returnUnused();

/** Group this search's usage log by step: calls, reuses, tokens, photos and cost. */
async function report() {
    const day = new Date().toISOString().slice(0, 10);
    const lines = (await fs.readFile(path.join(DATA_DIR, "ai-usage", `${day}.ndjson`), "utf8").catch(() => ""))
        .split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.searchId === searchId);
    const rate = { input: 0.1, cached: 0.01, output: 0.5 };
    const cost = (row: any) => {
        const usage = row.usage; if (!usage) return 0;
        const cached = usage.input_tokens_details?.cached_tokens ?? 0, tier = row.tier === "flex" ? 0.5 : row.tier === "priority" || row.tier === "fast" ? 2 : 1;
        return tier * ((usage.input_tokens - cached) * rate.input + cached * rate.cached + usage.output_tokens * rate.output) / 1e6;
    };
    const steps = new Map<string, { calls: number; reused: number; input: number; output: number; cached: number; images: number; usd: number; fallbacks: number }>();
    for (const row of lines) {
        const step = steps.get(row.step) ?? { calls: 0, reused: 0, input: 0, output: 0, cached: 0, images: 0, usd: 0, fallbacks: 0 };
        if (row.reused) step.reused++;
        else {
            step.calls++; step.input += row.usage?.input_tokens ?? 0; step.output += row.usage?.output_tokens ?? 0;
            step.cached += row.usage?.input_tokens_details?.cached_tokens ?? 0; step.images += row.images ?? 0; step.usd += cost(row);
            if (row.flexFallback) step.fallbacks++;
        }
        steps.set(row.step, step);
    }
    console.log(`\nSearch ${searchId}, ${elapsed()}`);
    for (const [name, s] of steps) console.log(`  ${name.padEnd(28)} ${String(s.calls).padStart(4)} paid, ${String(s.reused).padStart(4)} reused, `
        + `$${s.usd.toFixed(4)}, ${s.calls ? Math.round(s.input / s.calls) : 0} in / ${s.calls ? Math.round(s.output / s.calls) : 0} out per call, `
        + `${s.calls ? (s.images / s.calls).toFixed(1) : 0} photos per call, ${s.input ? Math.round(100 * s.cached / s.input) : 0}% cached${s.fallbacks ? `, ${s.fallbacks} Flex fallbacks` : ""}`);
    const ledger = await aiSpending.summary(searchId);
    console.log(`  Ledger: $${ledger.settledUsd.toFixed(4)} settled, $${ledger.heldUsd.toFixed(4)} still held, ${ledger.attempts} paid attempts`);
    const ebay = await withProviderContext({ searchId }, () => browseSearchAllowance());
    console.log(`  eBay: ${ebay?.used ?? "?"} Browse calls for this search`);
}
