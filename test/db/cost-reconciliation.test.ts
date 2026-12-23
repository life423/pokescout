import "../fixtures/isolated-data.ts";
import test from "node:test";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { loadSchemaFiles } from "../../server/db/migrate.ts";
import { createSearchAudit } from "../../server/db/search-audit.ts";
import * as observations from "../../server/db/observations.ts";

test("independent writers order summaries by run start even when the first process finishes last", async () => {
    const rows = [];
    const write = () => createSearchAudit(async () => ({ costUsd: 0, pendingUsd: 0, ebayCalls: 0 }),
        project => rows.push(...project()));
    const run = { searchId: "s", kind: "auction", shown: 1 };
    await write()({ ...run, startedAt: 20, revision: Promise.resolve(2), status: "complete" });
    await write()({ ...run, startedAt: 10, revision: Promise.resolve(1), status: "stopped" });
    assert.ok(rows[0].data.revision > rows[1].data.revision);
    const sql = observations.mergeStatement("search_runs");
    assert.match(sql, /ORDER BY .*revision.*DESC.*seq DESC/i);
    assert.match(sql, /WHEN MATCHED AND .*revision.*>.*revision/i);
});

test("late receipts reconcile unique attempts, preserve zero, and never treat an estimate as actual", async () => {
    const { costPatch } = await import("../../server/db/cost-reconciliation.ts");
    const before = { expected: 2, receipts: 1, reported: 0.02, estimated: 0, uncertain: 0, pending: 0.04, booked: 0.02 };
    const pending = costPatch(before);
    assert.equal(pending.usageProvisional, true);
    assert.equal(pending.pendingUsd, 0.04);
    const paid = costPatch({ ...before, receipts: 2, reported: 0.03 });
    assert.equal(paid.costUsd, 0.03);
    assert.equal(paid.pendingUsd, 0);
    assert.equal(paid.usageProvisional, false);
    assert.ok(!("status" in paid || "picks" in paid));
    const estimated = costPatch({ ...before, receipts: 2, estimated: 0.04, uncertain: 1 });
    assert.equal(estimated.estimatedUsd, 0.04);
    assert.equal(estimated.costUsd, null);
    assert.equal(estimated.usageProvisional, true);
    assert.equal(costPatch({ ...before, receipts: 0, booked: null }).costUsd, null);
    assert.equal(costPatch({ ...before, reused: true }).costUsd, 0);
});

test("history migration removes no row, keeps one current snapshot, sets ties aside and is repeatable", async () => {
    const script = (await loadSchemaFiles()).find(f => f.name === "cost_reconciliation");
    assert.ok(script);
    const db = new DatabaseSync(":memory:");
    db.exec("ATTACH ':memory:' AS dbo");
    db.exec(`CREATE TABLE dbo.search_runs(row_key TEXT PRIMARY KEY, search_id TEXT, recorded_at INT, payload TEXT, seller_key TEXT, item_id TEXT, superseded INT NOT NULL DEFAULT 0);
        CREATE TABLE dbo.ai_costs(search_id TEXT);
        INSERT INTO dbo.search_runs(row_key,search_id,recorded_at,payload,seller_key,item_id) VALUES
        ('a','one',1,'{"costUsd":0.01,"ebayCalls":1,"status":"stopped"}',NULL,NULL),
        ('b','one',2,'{"costUsd":0.03,"ebayCalls":3,"status":"complete"}',NULL,NULL),
        ('c','two',3,'{"status":"error"}',NULL,NULL),
        ('d','two',3,'{"status":"complete"}',NULL,NULL),
        ('f','four',1,'{"status":"partial","ebayCalls":7}',NULL,NULL),
        ('g','four',2,'{"status":"error","ebayCalls":4}',NULL,NULL),
        ('e','three',4,'{"costUsd":0}',NULL,NULL);`);
    const sql = script.batches.find(batch => batch.includes("-- portable history"))!;
    db.function("JSON_VALUE", (value, path) => JSON.parse(value)[path.slice(2)] ?? null);
    const inventory = await readFile(new URL("../../scripts/cost-inventory.sql", import.meta.url), "utf8");
    assert.equal(db.prepare(inventory).all().length, 3);
    db.exec("BEGIN");
    db.exec(sql);
    db.exec("ROLLBACK");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM dbo.search_runs").get().n, 7);
    const saved = () => db.prepare("SELECT row_key,search_id,recorded_at,payload FROM dbo.search_runs ORDER BY row_key").all();
    const before = saved();
    db.exec(sql);
    db.exec(sql);
    assert.deepEqual(saved(), before, "every saved row is still there, unchanged");
    assert.doesNotMatch(script.batches.join("\n"), /\bDELETE\b|\bTRUNCATE\b|\bDROP\b/);
    assert.doesNotMatch(script.batches.join("\n"), /INSERT (INTO )?dbo\.cost_jobs/, "saved costs are not recalculated");
    assert.doesNotMatch(script.batches.join("\n"), /SET payload/);
    db.exec("CREATE UNIQUE INDEX dbo.ux_search_run_id ON search_runs(search_id) WHERE superseded=0");
    assert.throws(() => db.exec("INSERT INTO dbo.search_runs(row_key,search_id) VALUES('h','one')"), /UNIQUE/);
    assert.deepEqual(db.prepare("SELECT row_key FROM dbo.search_runs WHERE superseded=0 ORDER BY row_key").all().map(r => r.row_key), ["b","e"]);
    assert.equal(JSON.parse(db.prepare("SELECT payload FROM dbo.search_runs WHERE row_key='b'").get().payload).costUsd, 0.03);
    db.close();
});
test("incomplete bounded receipts and held fallbacks are labeled as estimates", async () => {
    const { chargeBasis } = await import("../../server/ai/spending.ts");
    const result = { service_tier: "default", usage: { input_tokens: 10, output_tokens: 2 } };
    assert.equal(chargeBasis("gpt-6-luna", null, true), "estimated");
    assert.equal(chargeBasis("gpt-6-luna", result, true), "estimated");
    result.usage.input_tokens_details = { cached_tokens: 0, cache_write_tokens: 0 };
    assert.equal(chargeBasis("gpt-6-luna", result, true), "reported");
});

test("queue replays late receipts after restart, with no insert on deletion or stale generation", async () => {
    const { totalsSql, applySql, costPatch } = await import("../../server/db/cost-reconciliation.ts");
    const db = new DatabaseSync(":memory:");
    db.exec("ATTACH ':memory:' AS dbo");
    db.function("JSON_VALUE", (value, path) => value && (JSON.parse(value)[path.slice(2)] ?? null));
    db.function("JSON_MODIFY", (value, path, field) => JSON.stringify({ ...JSON.parse(value), [path.split(".")[1]]: field }));
    db.exec(`CREATE TABLE dbo.ai_costs(row_key TEXT PRIMARY KEY, search_id TEXT, payload TEXT);
        CREATE TABLE dbo.grade_erasure(grade_key TEXT PRIMARY KEY);
        CREATE TABLE dbo.grade_results(row_key TEXT PRIMARY KEY, search_id TEXT, payload TEXT, seller_key TEXT);
        CREATE TABLE dbo.search_runs(row_key TEXT PRIMARY KEY, search_id TEXT, payload TEXT, seller_key TEXT, superseded INT NOT NULL DEFAULT 0);
        CREATE TABLE jobs(search_id TEXT PRIMARY KEY, generation INT);
        INSERT INTO jobs VALUES ('s',1),('g',1),('gone',1);
        INSERT INTO dbo.search_runs(row_key,search_id,payload,seller_key) VALUES('s','s','{"status":"complete","picks":3}',NULL);
        INSERT INTO dbo.grade_results VALUES('g','g','{"psa":8}',NULL),('gone','gone','{}',NULL);
        INSERT INTO dbo.ai_costs VALUES ('t1','s','{"actual":0.02,"attempts":2,"basis":"reported"}');
        INSERT OR IGNORE INTO dbo.ai_costs VALUES ('t1','s','{"actual":0.02,"attempts":2,"basis":"reported"}');`);
    const read = () => db.prepare(totalsSql).all().find(r => r.search_id === "s");
    assert.equal(read().receipts, 1);
    db.exec(`UPDATE jobs SET generation=2;
        INSERT INTO dbo.ai_costs VALUES ('t2','s','{"actual":0.01,"attempts":2,"basis":"reported"}');
        DELETE FROM dbo.grade_results WHERE row_key='gone';
        INSERT INTO dbo.grade_erasure VALUES('g'),('gone');`);
    const total = read();
    assert.equal(total.receipts, 2);
    const patch = costPatch({ ...total, expected: 2, pending: 0.04, booked: 0.02 });
    assert.equal(patch.costUsd, 0.03);
    // Adapt SQL Server's UPDATE alias and temporary-table syntax only.
    const updates = [...applySql.matchAll(/UPDATE target SET payload=([\s\S]*?)FROM dbo\.(\w+) target JOIN #patch p ON target.search_id=p.search_id\s+WHERE ([^;]+);/g)];
    assert.equal(updates.length, 2);
    db.exec("CREATE TABLE patch(search_id TEXT, bookedUsd REAL, costUsd REAL, reportedUsd REAL, estimatedUsd REAL, pendingUsd REAL, usageProvisional INT)");
    function commit(token) {
        db.exec("DELETE FROM patch");
        db.prepare("INSERT INTO patch SELECT search_id,?,?,?,?,?,? FROM jobs WHERE generation=?")
            .run(patch.bookedUsd, patch.costUsd, patch.reportedUsd, patch.estimatedUsd, patch.pendingUsd, Number(patch.usageProvisional), token);
        for (const [, expr, table, guard] of updates)
            db.exec(`UPDATE dbo.${table} AS target SET payload=${expr} FROM patch p WHERE target.search_id=p.search_id AND ${guard}`);
    }
    const result = () => JSON.parse(db.prepare("SELECT payload FROM dbo.search_runs").get().payload);
    commit(1);
    assert.equal(result().costUsd, undefined);
    commit(2);
    commit(2);
    assert.deepEqual([result().status, result().picks, result().costUsd], ["complete",3,0.03]);
    assert.deepEqual(db.prepare("SELECT payload FROM dbo.grade_results").all().map(r => JSON.parse(r.payload)), [{ psa: 8 }]);
    assert.match(applySql,/j.generation=CONVERT/);
    assert.doesNotMatch(applySql,/INSERT|MERGE/);
    db.close();
});
test("admission order uses the shared sequence even with inverted host clocks", async () => {
    const rows = [];
    for (const [startedAt, revision] of [[2, 102],[100,101]]) {
        const audit = createSearchAudit(async () => ({ costUsd: 0, pendingUsd: 0, ebayCalls: 0 }), p => rows.push(...p()));
        await audit({ kind: "auction", searchId: "s", status: "complete", shown: 0, startedAt, revision: Promise.resolve(revision) });
    }
    assert.deepEqual(rows.map(r => r.data.revision), [102,101]);
});

test("sleeping workers coalesce wakes and never overlap", async () => {
    const { costWorker } = await import("../../server/db/cost-reconciliation.ts");
    const block = Promise.withResolvers<boolean>();
    let active = 0, peak = 0, calls = 0;
    const done = Promise.withResolvers<void>();
    const wake = costWorker(async () => {
        peak = Math.max(peak, ++active);
        try {
            if (++calls === 1) return await block.promise;
            done.resolve();
            return false;
        } finally { active--; }
    });
    wake(0);
    await new Promise(r => setTimeout(r, 15));
    for (let i=0; i<500; i++) wake(0);
    block.resolve(false);
    const timeout = setTimeout(() => done.reject(Error("worker stalled")), 2000);
    try { await done.promise; } finally { clearTimeout(timeout); }
    assert.equal(peak, 1);
    assert.equal(calls, 2);
});
test("queued snapshots cannot publish a held fallback as actual while the worker sleeps", async () => {
    const { stageCost } = await import("../../server/db/cost-reconciliation.ts");
    const summary = { table: "search_runs", data: { attempts: 1, costUsd: 0.03, pendingUsd: 0 } };
    const staged = stageCost(summary);
    assert.equal(staged.data.costUsd, null);
    assert.equal(staged.data.bookedUsd, 0.03);
    assert.equal(staged.data.usageProvisional, true);
    assert.equal(summary.data.costUsd, 0.03);
    assert.equal(stageCost({ table: "grade_results", data: { reused: true, costUsd: 0 } }).data.costUsd, 0);
    assert.equal(stageCost({ table: "grade_results", data: { attempts: 0, costUsd: null } }).data.costUsd, null);
});
test("partial late settlement reduces holds without pretending the total is final", async () => {
    const { costPatch } = await import("../../server/db/cost-reconciliation.ts");
    const evidence = { expected: 3, snapshotAttempts: 3, receipts: 2, reported: 0.02, estimated: 0,
        uncertain: 0, pending: 0.06, receiptPending: 0.02, receiptAttempts: 3, booked: 0.01 };
    const patch = costPatch(evidence);
    assert.equal(patch.pendingUsd, 0.02);
    assert.equal(patch.usageProvisional, true);
    assert.equal(patch.costUsd, null);
    assert.equal(costPatch({ ...evidence, receiptAttempts: 2 }).pendingUsd, 0.06);
});
test("SQL batch order and the persisted revision guard reject stale and equal terminal writes", () => {
    const db = new DatabaseSync(":memory:");
    db.function("JSON_VALUE", (value, path) => JSON.parse(value)[path.slice(2)] ?? null);
    db.exec(`CREATE TABLE incoming(search_id TEXT, seq INT, payload TEXT, row_key TEXT);
        CREATE TABLE current_runs(search_id TEXT PRIMARY KEY, payload TEXT);
        INSERT INTO incoming(search_id,seq,payload) VALUES ('s',1,'{"revision":8,"status":"complete"}'),('s',2,'{"revision":6,"status":"stopped"}');`);
    const sql = observations.mergeStatement("search_runs").replaceAll("TRY_CONVERT(bigint,", "CAST_AS_BIGINT(");
    db.function("CAST_AS_BIGINT", value => value);
    const order = sql.match(/ROW_NUMBER\(\) OVER\((.*?)\) AS rn/)![1];
    const guard = sql.match(/WHEN MATCHED AND (.*) THEN UPDATE/)![1].replaceAll("s.payload", "excluded.payload");
    const flush = () => db.exec(`INSERT INTO current_runs AS target
        SELECT search_id,payload FROM (SELECT *,ROW_NUMBER() OVER(${order}) AS rn FROM incoming) WHERE rn=1
        ON CONFLICT(search_id) DO UPDATE SET payload=excluded.payload WHERE ${guard};`);
    flush();
    for (const revision of [7,8,0]) {
        db.exec(`DELETE FROM incoming; INSERT INTO incoming(search_id,seq,payload) VALUES ('s',1,'{"revision":${revision},"status":"error"}')`);
        flush();
    }
    assert.equal(JSON.parse(db.prepare("SELECT payload FROM current_runs").get().payload).status, "complete");
    db.close();
});

test("legacy evidence preserves booked totals without fabricating a confirmed receipt", async () => {
    const { costPatch } = await import("../../server/db/cost-reconciliation.ts");
    const patch = costPatch({ expected: null, receipts: 1, receiptBooked: 0.03, reported: 0,
        estimated: 0, legacy: 1, uncertain: 0, pending: null, booked: 0.02 });
    assert.equal(patch.bookedUsd, 0.03);
    assert.equal(patch.costUsd, null);
    assert.equal(patch.usageProvisional, true);
});
test("failed work leaves the durable job for a restarted worker", async () => {
    const { costWorker } = await import("../../server/db/cost-reconciliation.ts");
    const jobs = new Set(["s"]);
    const stop = new AbortController();
    const attempted = Promise.withResolvers<void>(), recovered = Promise.withResolvers<void>();
    const timeout = setTimeout(() => { attempted.reject(Error("no first run")); recovered.reject(Error("no retry")); }, 3000);
    try {
        costWorker(async () => {
            attempted.resolve();
            throw Error("SQL offline");
        }, stop.signal)(0);
        await attempted.promise;
        stop.abort();
        assert.equal(jobs.size, 1);
        costWorker(async () => {
            jobs.delete("s");
            recovered.resolve();
            return false;
        })(0);
        await recovered.promise;
        assert.equal(jobs.size, 0);
    } finally { clearTimeout(timeout); }
});

test("live-run rows sharing an app search ID survive the migration, the index and later saves", async () => {
    const script = (await loadSchemaFiles()).find(f => f.name === "cost_reconciliation")!;
    const db = new DatabaseSync(":memory:");
    db.exec("ATTACH ':memory:' AS dbo");
    db.function("JSON_VALUE", (value, path) => value && (JSON.parse(value)[path.slice(2)] ?? null));
    db.function("TRY_BIGINT", value => value === null ? null : Number(value));
    db.function("CONCAT", (a, b) => `${a ?? ""}${b ?? ""}`);
    const index = script.batches.join("\n");
    const slot = index.match(/ADD run_slot AS CAST\((CASE [\s\S]*?END) AS varchar/)![1];
    db.exec(`CREATE TABLE dbo.search_runs(row_key TEXT PRIMARY KEY, search_id TEXT, recorded_at INT, payload TEXT, seller_key TEXT, item_id TEXT, superseded INT NOT NULL DEFAULT 0);
        INSERT INTO dbo.search_runs(row_key,search_id,recorded_at,payload) VALUES
        ('app','one',1,'{"costUsd":0.03,"status":"complete"}'),
        ('live','one',2,'{"kind":"live-run","status":"complete"}'),
        ('live-rerun','one',3,'{"kind":"live-run","status":"complete"}'),
        ('live-failed',NULL,4,'{"kind":"live-run","status":"error"}'),
        ('live-failed-2',NULL,5,'{"kind":"live-run","status":"error"}');`);
    const keys = () => db.prepare("SELECT row_key FROM dbo.search_runs ORDER BY row_key").all().map(r => r.row_key);
    const before = keys();
    db.exec(script.batches.find(batch => batch.includes("-- portable history"))!);
    assert.deepEqual(keys(), before);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM dbo.search_runs WHERE superseded=1").get().n, 0);
    const slots = db.prepare(`SELECT ${slot} AS slot FROM dbo.search_runs`).all().map(r => r.slot);
    assert.equal(new Set(slots).size, before.length, "every existing row fits the unique index");
    assert.match(index, /CREATE UNIQUE INDEX \w+ ON dbo\.search_runs\(run_slot\)/);
    assert.equal(db.prepare(`SELECT ${slot} AS slot FROM (SELECT 'second' row_key, 'one' search_id, 0 superseded, '{"status":"complete"}' payload)`).get().slot,
        "search:one", "a second app row for one search still collides");

    // The writer must find a live run by its own key, never through the app's row.
    const sql = observations.mergeStatement("search_runs").replaceAll("TRY_CONVERT(bigint,", "TRY_BIGINT(");
    const match = sql.match(/ON (target\.run_slot=[\s\S]*?END)\s/)![1].replace("target.run_slot", slot.replace(/\b(search_id|payload|row_key|superseded)\b/g, "target.$1"));
    const newer = sql.match(/WHEN MATCHED AND ([\s\S]*?) THEN UPDATE/)![1];
    const target = (key: string, search: string | null, payload: object) => db.prepare(`SELECT target.row_key, (${newer}) AS updates FROM dbo.search_runs target
        JOIN (SELECT ? row_key, ? search_id, ? payload) s ON ${match}`).all(key, search, JSON.stringify(payload)).map(r => [r.row_key, r.updates]);
    assert.deepEqual(target("live", "one", { kind: "live-run" }), [["live", 1]]);
    assert.deepEqual(target("new-live", "one", { kind: "live-run" }), [], "a new live run is inserted");
    assert.deepEqual(target("new-app", "one", { revision: 5 }), [["app", 1]]);
    db.close();

    const { applySql, stageCost } = await import("../../server/db/cost-reconciliation.ts");
    assert.match(applySql, /UPDATE target[^;]*dbo\.search_runs target[^;]*<>'live-run'/);
    const note = { table: "search_runs", data: { kind: "live-run", costUsd: null, cost: { usd: 0.1 } } };
    assert.equal(stageCost(note), note);
});

test("a job's version is read as hex by way of binary, the only form its write accepts", async () => {
    // SQL Server turns a rowversion straight into raw bytes, and then every cost update fails.
    const { readSql, applySql } = await import("../../server/db/cost-reconciliation.ts");
    assert.match(readSql, /CONVERT\(varchar\(18\),CONVERT\(binary\(8\),j\.generation\),1\) AS token/);
    assert.match(applySql, /j\.generation=CONVERT\(binary\(8\),p\.token,1\)/);
});
