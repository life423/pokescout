import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createAiSpendingGuard, reserveRawRequestUsd, SearchCostLimitError } from "../../server/ai/spending.ts";
import { getBudgetContext, withAiUsageContext } from "../../server/ai/usage-context.ts";
import { getBudgetContext as provider, withProviderContext } from "../../server/lib/provider-context.ts";
import { createPriceResearchBudget } from "../../server/pricing/research-budget.ts";

const body = { model: "gpt-6-luna", service_tier: "default", max_output_tokens: 1000 };
const open = (directory = path.join(isolatedDataDir, randomUUID())) => createAiSpendingGuard({ directory, holdWaitMs: 0 });

test("legacy limits off cannot bypass the configured Find ceiling at any phase", async t => {
    const old = process.env.POKESCOUT_AI_LIMITS;
    t.after(() => { if (old === undefined) delete process.env.POKESCOUT_AI_LIMITS; else process.env.POKESCOUT_AI_LIMITS = old; });
    process.env.POKESCOUT_AI_LIMITS = "off";
    const guard = open();
    await guard.configure({ paused: false, perSearchCapUsd: 0 });
    for (const context of [{buyNow:true}, {find:true}, {rawSearch:true}, {learning:true}, {rawSearch:true,buyNow:true}]) {
        for (const stage of ["prepare","review","verify","best-deal","compare","chat","titles"]) {
            const searchId = randomUUID();
            await assert.rejects(guard.reserve(body, { searchId, ...context }, stage), SearchCostLimitError);
            assert.equal((await guard.summary(searchId)).attempts, 0);
        }
    }
});

test("graded Find bounds parallel holds across restart, Ask and cancellation", async () => {
    const dir = path.join(isolatedDataDir, randomUUID()), guard = open(dir);
    const searchId = randomUUID(), cap = reserveRawRequestUsd(body, 5000, "standard");
    await guard.configure({ paused: false, perSearchCapUsd: cap });
    const jobs = await Promise.allSettled(Array.from({length: 6}, () => guard.reserve(body, {searchId,buyNow:true}, "review", undefined, 5000)));
    const accepted = jobs.filter(j => j.status === "fulfilled");
    assert.equal(accepted.length, 1);
    assert.equal((await guard.summary(searchId)).heldUsd, cap);
    await assert.rejects(open(dir).reserve(body, {searchId}, "chat"), SearchCostLimitError);
    await assert.rejects(guard.reserve(body, {searchId}, "compare", AbortSignal.abort()), { name: "AbortError" });
    await guard.settle(accepted[0].value, null);
    await assert.rejects(open(dir).reserve(body, {searchId}, "compare"), SearchCostLimitError);
});

test("nested price work cannot fork a Find budget or lift the provider cap", () => {
    const searchId = randomUUID(), child = randomUUID();
    withAiUsageContext({ searchId, buyNow:true }, () => withAiUsageContext({ searchId:child }, () => assert.equal(getBudgetContext().searchId, searchId)));
    withProviderContext({ searchId, feature:"find", creditCap: 50 }, () => withProviderContext({ searchId:child, creditCap:121 }, () => {
        assert.equal(provider().searchId, searchId);
        assert.equal(provider().creditCap, 50);
    }));
});

test("Find and auction pricing cannot spend from unknown prepaid headroom", async () => {
    for (const feature of ["find","auctions"]) {
        const budget = createPriceResearchBudget({ directory: path.join(isolatedDataDir,randomUUID()), creditsLeft: async () => null });
        await assert.rejects(budget.reserve("/cards/1/listings/ebay?limit=20", {searchId:randomUUID(),feature}), { kind:"CREDITS" });
    }
});

test("simultaneous Find searches cannot reuse the same remaining provider allowance", async () => {
    const { recordProviderUsage } = await import("../../server/lib/provider-usage.ts");
    const key = randomUUID(), directory = path.join(isolatedDataDir,randomUUID());
    await recordProviderUsage("PKMNPRICES", key, { limit: 500, remaining: 120, observedAt: new Date().toISOString(),
        resetsAt: new Date(Date.now()+3600000).toISOString() });
    const attempt = () => createPriceResearchBudget({directory,providerKey:key}).reserve("/cards/1/listings/ebay?limit=20",
        {searchId:randomUUID(),feature:"find"});
    const jobs = await Promise.allSettled([attempt(),attempt()]);
    assert.equal(jobs.filter(j => j.status === "fulfilled").length,1);
    await assert.rejects(attempt(), {kind:"CREDITS"});
});

test("Find finishes limited, saves once and replays without a new reservation when the configured cap is exhausted", async () => {
    const { createSearchRuns } = await import("../../server/search/search-run.ts");
    const guard = open(), searchId = randomUUID(), saved = [], events = [];
    await guard.configure({ paused: false, perSearchCapUsd: 0 });
    const row = { id: "a", price: 10, shipping: 0, total: 10, title: "Synthetic 9/111", images: [], match: "candidate", reasons: [] };
    const data = { searchId, query: "Synthetic", searched: 1, totalFound: 1, verified: [], candidates: [row],
        identityCandidateIds: ["a"], detailChecks: 0, excluded: 0, shippingDestination: null };
    let calls = 0;
    const runs = createSearchRuns({
        recordings: null, workers: 1, asks: async () => {}, admit: async () => {},
        search: async (_criteria, _signal, emit) => { await emit(data); return data; },
        review: async () => {
            calls++;
            return guard.reserve(body, getBudgetContext(), "review");
        },
        finished: (id, _data, outcome) => saved.push([id, outcome.status]),
    });
    await runs.start(searchId, { kind: "new", criteria: { name: "Synthetic", grader: "raw" } });
    await runs.watch(searchId, e => events.push(e)).done;
    assert.equal(events.at(-1).type, "outcome");
    assert.equal(events.at(-1).outcome.status, "limited");
    assert.equal(events.at(-1).outcome.evaluation?.recommendations.length ?? 0, 0);
    assert.deepEqual(saved, [[searchId,"limited"]]);
    assert.equal(runs.replayable(searchId), true);
    await runs.watch(searchId, () => {}).done;
    assert.equal(calls, 1);
    assert.equal((await guard.summary(searchId)).attempts, 0);
});

test("a pricing receipt older than the monitoring window cannot authorize a new Find request", async () => {
    const { createProviderUsageMonitor } = await import("../../server/lib/provider-usage.ts");
    const key = randomUUID(), then = Date.now() - 16 * 60_000;
    const monitor = createProviderUsageMonitor({ directory: path.join(isolatedDataDir, "provider-usage"), now: () => then });
    await monitor.record("PKMNPRICES", key, { limit: 500, remaining: 500, observedAt: new Date(then).toISOString(),
        resetsAt: new Date(then + 3600000).toISOString() });
    assert.equal((await monitor.latest("PKMNPRICES", key))?.remaining, 500);
    const budget = createPriceResearchBudget({ directory: path.join(isolatedDataDir, randomUUID()), providerKey: key });
    await assert.rejects(budget.reserve("/cards/1/listings/ebay?limit=20", { searchId: randomUUID(), feature: "find" }), { kind: "CREDITS" });
});
