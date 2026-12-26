import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createAiSpendingGuard } from "../../server/ai/spending.ts";
import { bothBudgets, createScriptRun } from "../../server/ai/script-spending.ts";
import { allocateDaily, releaseDaily, type Allocate, type Release } from "../../server/db/ai-budget.ts";
import { ownBudget } from "../../scripts/grade-eval/own-budget.ts";

// The shared daily total as the database keeps it (dbo.ai_daily_budget): one row per Central day,
// grants of at least 25 cents unless less is left, never past the cap the caller passes.
const UNITS = 1e9, SHARE = 0.25 * UNITS;
function sharedRow() {
    const days = new Map<string, number>();
    let failing = 0;
    const allocate: Allocate = async (day, need, cap) => {
        if (failing > 0) { failing--; throw Error("Shared spending database unavailable"); }
        const used = days.get(day) ?? 0;
        if (need <= 0) return { allocated: used, granted: 0 };
        const remaining = cap - used;
        const granted = need <= remaining ? (need >= SHARE ? need : Math.min(SHARE, remaining)) : 0;
        days.set(day, used + granted);
        return { allocated: used + granted, granted };
    };
    const release: Release = async (day, amount) => {
        const used = days.get(day) ?? 0;
        if (amount > 0 && used >= amount) days.set(day, used - amount);
    };
    return { allocate, release, days, fail(times: number) { failing = times; }, usd: (day: string) => (days.get(day) ?? 0) / UNITS };
}

// Central noon on Dec 26, 2026, and the edges of that Central day.
const centralNoon = Date.parse("2026-12-26T18:00:00Z");
const clock = (start = centralNoon) => { let at = start; return { now: () => at, set(iso: string) { at = Date.parse(iso); } }; };

const folder = () => path.join(isolatedDataDir, randomUUID());
async function guardFor(shared: { allocate: Allocate; release: Release }, now = () => centralNoon, directory = folder()) {
    const guard = createAiSpendingGuard({ directory, now, allocate: shared.allocate, release: shared.release, holdWaitMs: 0 });
    await guard.configure({ paused: false, perSearchCapUsd: null });
    return guard;
}

// A small sol call with no photos: held at about 1.1 cents, reported at about 0.4 cents.
const body = { model: "gpt-6.2-sol", service_tier: "default", max_output_tokens: 1000, input: "Grade this card." };
const receipt = { service_tier: "default", usage: { input_tokens: 1500, output_tokens: 100, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } } };
const reported = (1500 * 2 + 100 * 10) / 1e6;

/** A script run whose OpenAI requests are answered here. `sends` counts requests that would have been billed. */
function scriptRun(guard: Parameters<typeof createScriptRun>[0]["guard"], answer: () => Response | Promise<Response> = () => Response.json(receipt)) {
    const counter = { sends: 0 };
    const run = createScriptRun({ guard, apiKey: "test-key", onExit: false, request: (async (url: string, init: RequestInit) => {
        counter.sends++;
        assert.equal(url, "https://api.openai.com/v1/responses");
        assert.deepEqual(JSON.parse(String(init.body)), body);
        return answer();
    }) as typeof fetch });
    return Object.assign(run, { counter, spend: (options?: { countedInputTokens?: number }) => run.respond(body, options) });
}

function withDailyLimit<T>(usd: string, run: () => Promise<T>) {
    const before = process.env.POKESCOUT_DAILY_AI_USD;
    process.env.POKESCOUT_DAILY_AI_USD = usd;
    return run().finally(() => {
        if (before === undefined) delete process.env.POKESCOUT_DAILY_AI_USD; else process.env.POKESCOUT_DAILY_AI_USD = before;
    });
}

test("a script's calls count toward the same daily total as the app's, and stop when the app has used it", () => withDailyLimit("0.5", async () => {
    const shared = sharedRow();
    const app = await guardFor(shared), script = scriptRun(await guardFor(shared));
    // The app's searches take the first quarter of a 50-cent day, the script's first call the second.
    const held = await app.reserve(body, { searchId: randomUUID() });
    assert.deepEqual(await script.spend(), receipt);
    assert.equal(shared.usd("2026-12-26"), 0.5);
    // Nothing left for another grant: the script is refused before anything is sent.
    await app.settle(held, receipt);
    await assert.rejects(script.spend({ countedInputTokens: 250_000 }), { code: "AI_BUDGET" });
    assert.equal(script.counter.sends, 1);
}));

test("parallel script calls never get more than the shared total allows", () => withDailyLimit("0.5", async () => {
    const shared = sharedRow();
    await scriptRun(await guardFor(shared)).spend(); // the app's quarter
    const runs = await Promise.all([1, 2, 3].map(async () => scriptRun(await guardFor(shared))));
    const outcomes = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => runs[i % runs.length]!.spend({ countedInputTokens: 20_000 })));
    const refused = outcomes.filter(outcome => outcome.status === "rejected");
    assert.ok(refused.length > 0, "some calls must be refused");
    // Refused for want of money, or because another grant in the same process was still on its way: never sent either way.
    for (const outcome of refused) assert.match((outcome as PromiseRejectedResult).reason.code, /^AI_(BUDGET|ACCOUNTING)$/);
    const sends = runs.reduce((sum, run) => sum + run.counter.sends, 0);
    assert.equal(sends, outcomes.length - refused.length);
    assert.ok(sends >= 1);
    assert.ok(shared.usd("2026-12-26") <= 0.5, String(shared.usd("2026-12-26")));
}));

test("the daily total starts over at Central midnight, not at OpenAI's UTC midnight (6 PM Central)", () => withDailyLimit("0.25", async () => {
    const shared = sharedRow(), time = clock();
    // The app used the whole 25-cent day before noon Central.
    shared.days.set("2026-12-26", 0.25 * UNITS);
    // Each try is a new script process, so it has no money left over from an earlier grant.
    const spend = async () => scriptRun(await guardFor(shared, time.now)).spend();
    await assert.rejects(spend(), { code: "AI_BUDGET" });
    // 6:30 PM Central is already Dec 27 in UTC, where OpenAI's billing day starts. The app's day does not.
    time.set("2026-12-27T00:30:00Z");
    await assert.rejects(spend(), { code: "AI_BUDGET" });
    time.set("2026-12-27T05:59:00Z"); // 11:59 PM Central
    await assert.rejects(spend(), { code: "AI_BUDGET" });
    time.set("2026-12-27T06:01:00Z"); // 12:01 AM Central, Dec 27
    await spend();
    assert.equal(shared.usd("2026-12-26"), 0.25);
    assert.equal(shared.usd("2026-12-27"), 0.25);
}));

test("an unavailable shared total refuses without sending, and the next call works once it is back", async () => {
    const shared = sharedRow();
    const run = scriptRun(await guardFor(shared));
    shared.fail(10);
    await assert.rejects(run.spend(), { code: "AI_ACCOUNTING" });
    assert.equal(run.counter.sends, 0);
    shared.fail(0);
    await run.spend();
    assert.equal(run.counter.sends, 1);
});

test("a call that fails after it was sent keeps its whole hold as the cost; a good receipt books OpenAI's cost", async () => {
    const shared = sharedRow();
    const guard = await guardFor(shared);
    let answer = () => new Response("busy", { status: 500 });
    const run = scriptRun(guard, () => answer());
    await assert.rejects(run.spend(), /HTTP 500/);
    const after = await guard.summary(run.runId);
    assert.equal(after.heldUsd, 0);
    assert.ok(after.settledUsd > reported, "an unknown outcome is booked at its hold, not at a guess");
    answer = () => Response.json(receipt);
    await run.spend();
    assert.ok(Math.abs((await guard.summary(run.runId)).settledUsd - after.settledUsd - reported) < 1e-9);
    assert.equal(run.counter.sends, 2);
});

test("a script with no API key sends nothing and holds nothing", async () => {
    const guard = await guardFor(sharedRow());
    const run = createScriptRun({ guard, apiKey: "", onExit: false, request: (async () => assert.fail("sent")) as typeof fetch });
    await assert.rejects(run.respond(body), /OPENAI_API_KEY/);
    assert.equal((await guard.summary(run.runId)).attempts, 0);
});

test("with no shared spending database set up, scripts and the app send no paid calls", async () => {
    // The real database allocator, as a checkout without POKESCOUT_SQL_SERVER would use it.
    const guard = await guardFor({ allocate: allocateDaily, release: releaseDaily });
    const run = scriptRun(guard);
    await assert.rejects(run.spend(), (error: any) => {
        assert.equal(error.code, "AI_ACCOUNTING");
        assert.match(String(error.cause?.message), /Shared spending database unavailable/);
        return true;
    });
    await assert.rejects(guard.reserve(body, { searchId: randomUUID(), rawSearch: true }, "review"), { code: "AI_ACCOUNTING" });
    assert.equal(run.counter.sends, 0);
});

const ownFile = () => { const file = path.join(folder(), "total.json"); fs.mkdirSync(path.dirname(file), { recursive: true }); return file; };

test("a scoring run with its own budget also draws from the shared daily total, and needs room in both", () => withDailyLimit("0.5", async () => {
    const shared = sharedRow(), own = ownBudget(ownFile());
    const run = scriptRun(await guardFor(bothBudgets(own, shared)));
    await run.spend();
    assert.equal(shared.usd("2026-12-26"), 0.25);
    assert.equal((await own.allocate("", 0)).allocated, 0.25 * UNITS);
    // The shared day is full: the scoring run's own grant is handed back and nothing is sent.
    await shared.allocate("2026-12-26", 0.25 * UNITS, 0.5 * UNITS);
    await assert.rejects(run.spend({ countedInputTokens: 250_000 }), { code: "AI_BUDGET" });
    assert.equal(run.counter.sends, 1);
    assert.equal((await own.allocate("", 0)).allocated, 0.25 * UNITS);
}));

test("when the shared grant fails after the zero check passed, the scoring run's own grant is handed back", async () => {
    const own = ownBudget(ownFile()), reports: unknown[] = [];
    // The shared database answers the read but fails on the real grant.
    const shared = { allocate: (async (_day, need) => {
        if (need <= 0) return { allocated: 0, granted: 0 };
        throw Error("connection reset");
    }) as Allocate, release: (async () => {}) as Release };
    const run = scriptRun(await guardFor(bothBudgets(own, shared, (_m, detail) => reports.push(detail))));
    await assert.rejects(run.spend(), { code: "AI_ACCOUNTING" });
    assert.equal(run.counter.sends, 0);
    assert.equal((await own.allocate("", 0)).allocated, 0);
    assert.deepEqual(reports, []);
});

test("a failed hand-back is reported once, never retried, and its money stays counted", async () => {
    const reports: Record<string, unknown>[] = [];
    let ownReleases = 0, ownUsed = 0;
    const own = { allocate: (async (_day, need) => {
        if (need <= 0) return { allocated: ownUsed, granted: 0 };
        ownUsed += need; return { allocated: ownUsed, granted: need };
    }) as Allocate, release: (async () => { ownReleases++; throw Error("disk full"); }) as Release };
    const shared = sharedRow();
    shared.days.set("2026-12-26", 30 * UNITS); // the shared day is used up
    const both = bothBudgets(own, shared, (_m, detail) => reports.push(detail));
    assert.deepEqual(await both.allocate("2026-12-26", 0.1 * UNITS, 30 * UNITS), { allocated: 30 * UNITS, granted: 0 });
    assert.equal(ownReleases, 1);
    assert.equal(ownUsed, 0.1 * UNITS);
    assert.equal(reports.length, 1);
    assert.equal(reports[0]!.budget, "own");
    assert.equal(reports[0]!.usd, 0.1);
    // Handing back unused money from both sides says which side failed, after trying both.
    shared.days.set("2026-12-26", 1 * UNITS);
    await assert.rejects(both.release("2026-12-26", 0.25 * UNITS), /own budget/);
    assert.equal(shared.usd("2026-12-26"), 0.75);
});

test("a failed shared hand-back keeps the shared total at what was granted", async () => {
    const reports: Record<string, unknown>[] = [];
    // The scoring run's own budget grants exactly what is asked; the shared side rounds up to 25 cents but can't take the rest back.
    const own = { allocate: (async (_day, need) => ({ allocated: Math.max(need, 0), granted: Math.max(need, 0) })) as Allocate, release: (async () => {}) as Release };
    const shared = { allocate: (async (_day, need) => need > 0 ? { allocated: 0.25 * UNITS, granted: 0.25 * UNITS } : { allocated: 0, granted: 0 }) as Allocate,
        release: (async () => { throw Error("connection reset"); }) as Release };
    const result = await bothBudgets(own, shared, (_m, detail) => reports.push(detail)).allocate("2026-12-26", 0.1 * UNITS, 30 * UNITS);
    assert.deepEqual(result, { allocated: 0.25 * UNITS, granted: 0.1 * UNITS });
    assert.equal(reports.length, 1);
    assert.equal(reports[0]!.budget, "shared");
    assert.ok(Math.abs((reports[0]!.usd as number) - 0.15) < 1e-12);
});

test("a request changed while its hold is being saved goes out as it was held", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const held: unknown[] = [], sent: unknown[] = [];
    const guard = {
        async reserve(request: unknown) { held.push(structuredClone(request)); await gate; return { searchId: randomUUID(), attemptId: "a", model: "gpt-6.2-sol" }; },
        async settle() { return null; },
    } as unknown as Parameters<typeof createScriptRun>[0]["guard"];
    const run = createScriptRun({ guard, apiKey: "test-key", onExit: false, request: (async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body))); return Response.json(receipt);
    }) as typeof fetch });
    const request: Record<string, unknown> = { ...body };
    const done = run.respond(request);
    request.max_output_tokens = 100_000;
    request.input = "A much longer request with photos added after the hold.";
    release();
    await done;
    assert.deepEqual(sent, [body]);
    assert.deepEqual(held, [body]);
});

test("parallel scoring-run grants from both budgets add up exactly on each side", async () => {
    const own = ownBudget(ownFile()), shared = sharedRow();
    const both = bothBudgets(own, shared);
    const results = await Promise.all(Array.from({ length: 12 }, () => both.allocate("2026-12-26", 0.1 * UNITS, 2 * UNITS)));
    const granted = results.reduce((sum, result) => sum + result.granted, 0);
    // Eight 25-cent grants fit a $2 day; the other four are refused on both sides.
    assert.equal(granted, 2 * UNITS);
    assert.equal(results.filter(result => result.granted === 0).length, 4);
    assert.equal(shared.days.get("2026-12-26"), granted);
    assert.equal((await own.allocate("", 0)).allocated, granted);
});

test("every script that calls OpenAI imports the spending guard", () => {
    const root = path.resolve(import.meta.dirname, "..", "..");
    const scripts: string[] = [];
    const walk = (directory: string) => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) walk(file);
            else if (/\.(m?[jt]s|cjs)$/.test(entry.name)) scripts.push(file);
        }
    };
    walk(path.join(root, "scripts"));
    // Comments can't satisfy the check; any mention of OpenAI's API host counts, however the address is built.
    const code = (file: string) => fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
    const guarded = /\bimport\b[^;]*\b(createScriptRun|aiSpending|reserveBatchItem|createAiSpendingGuard)\b[^;]*from\s*["'][^"']*\/server\/ai\/(spending|script-spending|text)\.ts["']/;
    // Also calls through OpenAI's own library, however the client is named.
    const callers = scripts.filter(file => /api\.openai\.com|from\s*["']openai["']|require\(\s*["']openai["']\s*\)|\.responses\.create\(|\.chat\.completions\.create\(|\.batches\.create\(/.test(code(file)));
    assert.ok(callers.some(file => file.endsWith("overnight-grade.ts")), "the scan must see overnight-grade.ts, whose address is built from a template");
    assert.deepEqual(callers.filter(file => !guarded.test(code(file))).map(file => path.relative(root, file)), []);
});

// A sol call with three photos, as a scoring script sends it.
const photo = "data:image/jpeg;base64," + Buffer.alloc(3000, 7).toString("base64");
const photoBody = { model: "gpt-6.2-sol", service_tier: "default", max_output_tokens: 1000,
    input: [{ role: "user", content: [{ type: "input_text", text: "Grade this card." }, ...[1, 2, 3].map(() => ({ type: "input_image", image_url: photo, detail: "high" }))] }] };
const photoReceipt = { service_tier: "default", usage: { input_tokens: 4200, output_tokens: 300, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } } };
function photoRun(guard: Parameters<typeof createScriptRun>[0]["guard"], { count = 4200 as number | null, fail = false } = {}) {
    const calls = { counts: 0, sends: 0 };
    const run = createScriptRun({ guard, apiKey: "test-key", onExit: false, request: (async (url: string, init: RequestInit) => {
        if (url.endsWith("/responses/input_tokens")) {
            calls.counts++;
            assert.deepEqual(Object.keys(JSON.parse(String(init.body))).sort(), ["input", "model"]);
            return count === null ? new Response("no", { status: 503 }) : Response.json({ object: "response.input_tokens", input_tokens: count });
        }
        calls.sends++;
        return fail ? new Response("busy", { status: 500 }) : Response.json(photoReceipt);
    }) as typeof fetch });
    return Object.assign(run, { calls });
}

test("photos are counted before the hold, so a three-photo call sets aside cents, not dollars", () => withDailyLimit("30", async () => {
    const shared = sharedRow();
    const run = photoRun(await guardFor(shared));
    await run.respond(photoBody);
    assert.equal(run.calls.counts, 1);
    // One ordinary 25-cent share covers it; uncounted, three photos would need about $5 of sol context.
    assert.equal(shared.usd("2026-12-26"), 0.25);
}));

test("without a count, photos keep the full cautious hold", () => withDailyLimit("30", async () => {
    const shared = sharedRow();
    const run = photoRun(await guardFor(shared), { count: null });
    await run.respond(photoBody);
    assert.ok(shared.usd("2026-12-26") > 5, String(shared.usd("2026-12-26")));
}));

test("closing a run hands back what it never used, and only that", async () => {
    const shared = sharedRow();
    const run = photoRun(await guardFor(shared));
    await run.respond(photoBody);
    await run.close();
    const spent = (4200 * 2 + 300 * 10) / 1e6;
    assert.ok(Math.abs(shared.usd("2026-12-26") - spent) < 1e-9, String(shared.usd("2026-12-26")));
    await run.close(); // twice is harmless
    assert.ok(Math.abs(shared.usd("2026-12-26") - spent) < 1e-9);
});

test("after a failed call, closing hands back the spare money but the failed call's hold stays counted", async () => {
    const shared = sharedRow();
    const run = photoRun(await guardFor(shared), { fail: true });
    await assert.rejects(run.respond(photoBody), /HTTP 500/);
    await run.close();
    const left = shared.usd("2026-12-26");
    assert.ok(left > (4200 * 2 + 300 * 10) / 1e6, "an unknown outcome is never handed back");
    assert.ok(left < 0.25, String(left));
});

test("a script that ends hands back its unused money by itself", async () => {
    const shared = sharedRow();
    const before = new Set(process.listeners("beforeExit"));
    const guard = await guardFor(shared);
    const run = createScriptRun({ guard, apiKey: "test-key", request: (async (url: string) => url.endsWith("/input_tokens")
        ? Response.json({ object: "response.input_tokens", input_tokens: 4200 }) : Response.json(photoReceipt)) as typeof fetch });
    await run.respond(photoBody);
    assert.equal(shared.usd("2026-12-26"), 0.25);
    const added = process.listeners("beforeExit").filter(listener => !before.has(listener));
    // This is the first run in this file that watches for the end; only its listener is fired, not the test runner's.
    assert.equal(added.length, 1);
    (added[0] as (code: number) => void)(0);
    await run.close(); // waits for the same hand-back
    assert.ok(Math.abs(shared.usd("2026-12-26") - (4200 * 2 + 300 * 10) / 1e6) < 1e-9, String(shared.usd("2026-12-26")));
});

test("the day's total shows what was really spent and what is only set aside", async () => {
    const shared = sharedRow();
    let receipts = 0.0114;
    const guard = createAiSpendingGuard({ directory: folder(), now: () => centralNoon, allocate: shared.allocate, release: shared.release,
        holdWaitMs: 0, spent: async day => { assert.equal(day, "2026-12-26"); return receipts; } });
    await guard.configure({ paused: false, perSearchCapUsd: null });
    // Another process (a script) spends 1.14 cents and still holds the rest of its 25-cent share.
    await photoRun(await guardFor(shared)).respond(photoBody);
    // Seen from the app: set aside, not spent.
    assert.deepEqual(await guard.sharedDailyBudget().then(({ committedUsd, spentUsd, setAsideUsd }) => ({ committedUsd, spentUsd, setAsideUsd })),
        { committedUsd: 0.25, spentUsd: 0.0114, setAsideUsd: 0.2386 });
    // An unreadable receipt total leaves the view out; nothing is blocked.
    receipts = NaN;
    const failing = createAiSpendingGuard({ directory: folder(), now: () => centralNoon, allocate: shared.allocate, holdWaitMs: 0,
        spent: async () => { throw Error("offline"); } });
    const view = await failing.sharedDailyBudget();
    assert.equal(view.spentUsd, null);
    assert.equal(view.setAsideUsd, null);
});
