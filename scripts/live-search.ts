// Runs one real card search end to end without the browser and prints where
// its AI money went, call by call. It uses the same server code, ledgers and
// saved evidence as the app, so it spends real money and real eBay calls.
//   node --import tsx scripts/live-search.ts "1999 Blastoise 2/102 base set unlimited holo"
// Add --ungraded-only to refuse graded requests. Nothing is bought or bid on.
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import "dotenv/config";
import { DATA_DIR } from "../server/lib/paths.ts";
import { prepareCardSearch } from "../server/search/plan.ts";
import { searchCards } from "../server/search/card-search.ts";
import { reviewListing, refreshListingOffer } from "../server/search/listing-review.ts";
import { evaluateCurrentDeals } from "../server/search/deal-evaluation.ts";
import { admitSearchReview } from "../server/search/search-work-plan.ts";
import { withProviderContext } from "../server/lib/provider-context.ts";
import { withAiUsageContext } from "../server/ai/usage-context.ts";
import { aiSpending } from "../server/ai/spending.ts";
import { runDealWorkflow } from "../client/src/deal-workflow.ts";
import type { CardSearchRequest, CardSearchResponse } from "../shared/card-search.ts";

const text = process.argv.slice(2).filter(arg => !arg.startsWith("--")).join(" ").trim();
if (!text) { console.error("Describe the card, for example: \"1999 Blastoise 2/102 base set unlimited holo\""); process.exit(2); }
const started = Date.now();
const elapsed = () => `${((Date.now() - started) / 1000).toFixed(0)}s`;
const searchId = randomUUID();
const signal = new AbortController().signal;

// The interactive search route owns this scope; the script runs the same work.
await withProviderContext({ browseMode: "interactive-card-search" }, async () => {
    const plan = await withAiUsageContext({ searchId }, () => prepareCardSearch({ input: text }, signal));
    console.log(`[${elapsed()}] Interpreted: ${JSON.stringify(plan.criteria)} (${plan.catalogStatus}${plan.requiresReview ? ", needs a printing choice" : ""})`);
    if (plan.criteria.grader !== "raw" && process.argv.includes("--ungraded-only")) throw new Error("This request is graded.");
    const criteria = { ...plan.criteria, year: plan.year ?? 0 } as CardSearchRequest;

    // Stream Browse pages into the workflow the way the browser does.
    const queue: CardSearchResponse[] = [];
    let finished = false, wake = () => {};
    const retrieval = searchCards(criteria, signal, async batch => { queue.push(batch); wake(); }, { searchId })
        .then(result => { queue.push(result); }, error => { console.error("Retrieval stopped:", error instanceof Error ? error.message : error); })
        .finally(() => { finished = true; wake(); });
    const next = async () => {
        while (!queue.length && !finished) await new Promise<void>(resolve => { wake = resolve; });
        return queue.shift();
    };
    const first = await next();
    if (!first) throw new Error("The search returned no listings.");
    console.log(`[${elapsed()}] First page: ${first.searched} listings`);
    const incoming = (async function* () { for (let batch = await next(); batch; batch = await next()) yield batch; })();

    let reviewed = 0;
    const outcome = await runDealWorkflow(first, criteria, {
        review: async (listing, wanted, mode, abort) => {
            const body = { listingId: listing.id, searchId, criteria: wanted, mode };
            await admitSearchReview(body, abort);
            return reviewListing(body, abort);
        },
        refresh: (listing, wanted, abort) => refreshListingOffer({ listingId: listing.id, searchId, criteria: wanted }, abort),
        compare: (wanted, listingIds, abort) => evaluateCurrentDeals({ searchId, criteria: wanted, listingIds }, abort),
    }, {
        phase: (phase, total) => console.log(`[${elapsed()}] ${phase} (${total})`),
        started: () => {},
        reviewed: () => { if (++reviewed % 25 === 0) console.log(`[${elapsed()}] ${reviewed} reviews done`); },
        resolved: group => console.log(`[${elapsed()}] Printing chosen: ${group.card.name} ${group.card.set} ${group.card.number}`),
        received: batch => console.log(`[${elapsed()}] Listings so far: ${batch.searched}`),
    }, signal, { incoming });
    await retrieval;

    console.log(`\n[${elapsed()}] Outcome: ${outcome.status}${outcome.note ? ` (${outcome.note})` : ""}`);
    for (const pick of outcome.evaluation?.recommendations ?? [])
        console.log(`  ${pick.label}: ${pick.listingId} — ${pick.reason}`);
    await report();
});

/** Group this search's usage log by step: calls, reuses, tokens, photos and cost. */
async function report() {
    const day = new Date().toISOString().slice(0, 10);
    const lines = (await fs.readFile(path.join(DATA_DIR, "ai-usage", `${day}.ndjson`), "utf8").catch(() => ""))
        .split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.searchId === searchId);
    const rate = { input: 0.1, cached: 0.01, output: 0.5 };
    const cost = (row: any) => {
        const usage = row.usage; if (!usage) return 0;
        const cached = usage.input_tokens_details?.cached_tokens ?? 0, tier = row.tier === "flex" ? 0.5 : 1;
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
}
