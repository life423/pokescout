import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createAiSpendingGuard } from "../../server/ai/spending.ts";
import { createSearchBrowseBudget } from "../../server/ebay/search-budget.ts";
import { getBudgetContext, withProviderContext } from "../../server/lib/provider-context.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createSearchAudit, createGradeAudit, usage } from "../../server/db/search-audit.ts";
import { batchWriter, digest, gradeRow, type Observation } from "../../server/db/observations.ts";

const run = (searchId: string, status: string, picks = 0) => ({
    searchId, startedAt: performance.now(), metrics: {}, reviews: {},
    events: [status === "error" || status === "stopped" ? { type: status } :
        { type: "outcome", outcome: { status, evaluation: { recommendations: Array.from({ length: picks }, () => ({})) } } }],
});
const totals = { costUsd: 0.21, pendingUsd: 0.1, ebayCalls: 7 };

test("pause, retry, stop and failure replace cumulative totals under one key per search", async () => {
    const rows = new Map<string, Observation>();
    const audit = createSearchAudit(async () => totals, project => {
        const [row] = project();
        rows.set(row.key, row);
    });
    for (const status of ["needs-selection", "stopped", "error", "complete"]) {
        await audit(run("a", status, 2));
        assert.equal(rows.size, 1);
        const data = rows.get(digest("a"))!.data;
        assert.equal(data.status, status);
        assert.equal(data.picks, ["stopped", "error"].includes(status) ? 0 : 2);
        for (const [key, value] of Object.entries(totals)) assert.equal(data[key], value);
    }
    await audit({ ...run("a", "error"), replaySource: {} });
    assert.equal(rows.get(digest("a"))!.data.status, "complete");
});

test("a slow earlier ledger read cannot overwrite a retry or another user", async () => {
    const slow = Promise.withResolvers<typeof totals>();
    const rows: Observation[] = [];
    let first = true;
    const audit = createSearchAudit(async id => {
        if (first) { first = false; return slow.promise; }
        return { ...totals, ebayCalls: id === "a" ? 30 : 1 };
    }, project => rows.push(...project()));
    const old = audit(run("a", "stopped"));
    await Promise.all([audit(run("a", "complete")), audit(run("b", "error"))]);
    slow.resolve(totals);
    await old;
    assert.deepEqual(rows.map(r => [r.search, r.data.ebayCalls]), [["a", 30], ["b", 1]]);
});

test("usage reads the requested ledgers, separates holds and preserves unknowns", async () => {
    const ai = async (id: string) => {
        assert.equal(id, "a");
        return { settledUsd: 0.12, committedUsd: 0.34, heldUsd: 0.22 };
    };
    const ebay = async () => {
        assert.equal(getBudgetContext().searchId, "a");
        return { used: 30 };
    };
    const failed = async () => { throw Error("offline"); };
    await withProviderContext({ watchBudgetId: "b" }, async () => {
        assert.deepEqual(await usage("a", ai, ebay), { costUsd: 0.12, pendingUsd: 0.22, ebayCalls: 30 });
        assert.deepEqual(await usage("a", failed, failed), { costUsd: null, pendingUsd: null, ebayCalls: null });
        assert.equal(getBudgetContext().searchId, "b");
    });
});

const grade = (id: string, reused = false) => gradeRow("owner",
    { id, psa: 7, cgc: 7.5, condition: "played", costUsd: null, reused }, null, ["front", "back", "detail"]);
const settled = { attempts: 2, unsettledAttempts: 0, settledUsd: 0.031, committedUsd: 0.09 };
test("per-card settlements include retries, missing charges stay unknown and reuse skips billing reads", async () => {
    const rows = new Map<string, Observation>();
    const reads: string[] = [];
    const audit = createGradeAudit(async id => {
        reads.push(id);
        if (id === "failed") throw Error("offline");
        if (id === "missing") return { ...settled, attempts: 0 };
        if (id === "pending") return { ...settled, unsettledAttempts: 1 };
        if (id === "zero") return { ...settled, settledUsd: 0 };
        return settled;
    }, project => {
        const row = project();
        rows.set(row.search!, row);
    });
    const ids = ["paid", "failed", "missing", "pending", "zero", "reuse"];
    await Promise.all(ids.map(id => audit(grade(id, id === "reuse"))));
    assert.deepEqual(reads, ids.slice(0, -1));
    assert.deepEqual(ids.map(id => rows.get(id)!.data.costUsd), [0.031, null, null, null, 0, 0]);
    for (const { data } of rows.values()) {
        assert.deepEqual([data.psa, data.cgc, data.condition, data.photoCount], [7, 7.5, "played", 3]);
        assert.doesNotMatch(JSON.stringify(data), /front|back|detail/);
    }
});

test("sleeping SQL cannot stall producers or grow the queue without bound", async () => {
    const slow = Promise.withResolvers<void>();
    const sizes: number[] = [];
    const queue = batchWriter(async rows => { sizes.push(rows.length); await slow.promise; });
    const audit = createGradeAudit(async () => settled, project => queue.add(project()));
    await audit(grade("first"));
    const draining = queue.flush();
    for (let i = 0; i < 8300; i++) await audit(grade(String(i)));
    assert.deepEqual(sizes, [1]);
    slow.resolve();
    await draining;
    assert.equal(Math.max(...sizes), 256);
    assert.equal(sizes.reduce((sum, n) => sum + n), 8193);
});

test("file ledgers reconcile two attempts, duplicate settlement and continuation without summing snapshots", async () => {
    const guard = createAiSpendingGuard({ directory: path.join(isolatedDataDir, "ai") });
    const browse = createSearchBrowseBudget({ directory: path.join(isolatedDataDir, "browse") });
    await guard.configure({ paused: false, perSearchCapUsd: 3 });
    const searchId = randomUUID();
    const reserve = () => guard.reserve({ model: "gpt-6-luna", service_tier: "default", max_output_tokens: 1000 },
        { searchId, rawSearch: true }, "review", undefined, 1000);
    const receipt = { service_tier: "default", usage: { input_tokens: 1000, output_tokens: 100 } };
    const rows = new Map<string, Observation>();
    const audit = createSearchAudit(id => usage(id, guard.summary, () => browse.status(getBudgetContext().searchId)),
        project => { for (const row of project()) rows.set(row.key, row); });
    const first = await reserve(), second = await reserve();
    await browse.reserve(searchId, async () => {});
    await guard.settle(first, receipt);
    await guard.settle(first, receipt);
    await audit(run(searchId, "stopped"));
    const prior = rows.get(digest(searchId))!.data;
    assert.equal(prior.costUsd, 0.0003);
    assert.ok(Number(prior.pendingUsd) > 0);
    await browse.reserve(searchId, async () => {});
    await guard.settle(second, receipt);
    await audit(run(searchId, "complete", 1));
    assert.equal(rows.size, 1);
    const final = rows.get(digest(searchId))!.data;
    assert.deepEqual([final.costUsd, final.pendingUsd, final.ebayCalls, final.picks, final.status], [0.0006, 0, 2, 1, "complete"]);
});
test("a delayed terminal callback from an older run cannot replace the newer outcome", async () => {
    const rows: Observation[] = [];
    const audit = createSearchAudit(async () => totals, project => rows.push(...project()));
    await audit({ ...run("a", "complete"), startedAt: 20 });
    await audit({ ...run("a", "stopped"), startedAt: 10 });
    assert.deepEqual(rows.map(row => row.data.status), ["complete"]);
});

test("only raw Find winners store private study misses and projection failures never persist details", async () => {
    const { trackMarket, studyForAudit } = await import("../../server/value/market-calibration.ts");
    const rows: Observation[] = [];
    const audit = createSearchAudit(async () => totals, project => rows.push(...project()));
    const raw = {...run("raw","complete",1), criteria:{grader:"raw"}};
    const evaluation = raw.events[0].outcome!.evaluation;
    let reads = 0;
    trackMarket(evaluation, () => { reads++; throw new Error("private seller, listing id and destination"); });
    await audit(raw);
    assert.equal(studyForAudit(evaluation), undefined);
    await audit(raw);
    assert.equal(reads,1);
    await audit({...run("graded","complete",1), criteria:{grader:"PSA"}});
    await audit({...run("empty","partial",0), criteria:{grader:"raw"}});
    await audit({...run("untracked","complete",1), criteria:{grader:"raw"}});
    assert.deepEqual(rows.map(row => row.data.marketStudyMiss),
        ["projection-error", "projection-error", undefined, undefined, "untracked-winner"]);
    assert.doesNotMatch(JSON.stringify(rows), /private seller|listing id|destination/);
    assert.doesNotMatch(JSON.stringify(evaluation), /marketStudy|projection-error/);
});

test("a wrong card set aside before its label read isn't recorded as a failed review", async () => {
    const rows: Observation[] = [];
    const audit = createSearchAudit(async () => totals, project => rows.push(...project()));
    const listing = (id: string) => ({ id, seller: { username: "seller" } });
    await audit({ ...run("a", "complete"), data: { candidates: [listing("wrong"), listing("failed")] },
        reviews: { wrong: { error: "The lead photo shows a different card.", screened: true }, failed: { error: "The label could not be read." } } });
    const reasons = rows.filter(row => row.table === "search_decisions").map(row => [row.item, row.data.reason]);
    assert.deepEqual(reasons, [["wrong", "screened"], ["failed", "review-error"]]);
});
