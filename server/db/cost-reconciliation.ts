import sql from "mssql";
import { dbSettings } from "./config.ts";
import { getPool } from "./pool.ts";
import type { Observation } from "./observations.ts";

// The ledger books a conservative fallback for missing receipts. Until we can
// classify all attempts, expose the booked total only as such.
export function stageCost(row: Observation): Observation {
    if (row.table !== "grade_results" && row.table !== "search_runs") return row;
    const d = row.data;
    if (d.kind === "live-run") return row; // A test run's own note, with its own cost record.
    if (d.reused || (row.table === "search_runs" && d.attempts === 0 && d.costUsd === 0)) return row;
    return { ...row, data: { ...d, bookedUsd: d.bookedUsd ?? d.costUsd ?? null, costUsd: null, usageProvisional: true } };
}

interface Evidence {
    expected: number | null; receipts: number; reported: number; estimated: number; uncertain: number;
    pending: number | null; booked: number | null; reused?: boolean; grade?: boolean; early?: boolean;
    receiptPending?: number | null; receiptAttempts?: number | null;
    legacy?: number; receiptBooked?: number | null; snapshotAttempts?: number | null; unknownCalls?: boolean;
}

// Recompute from immutable attempt IDs, never by adding to a prior snapshot.
export function costPatch(e: Evidence) {
    if (e.reused) return { bookedUsd: 0, costUsd: 0, reportedUsd: 0, estimatedUsd: 0, pendingUsd: 0, usageProvisional: false };
    const complete = e.expected !== null && e.receipts === e.expected && (!e.grade || e.receipts > 0);
    const known = complete && !e.uncertain && !e.legacy && (e.booked ?? 0) <= e.reported;
    // Within one attempt count, holds can only fall. A later reservation
    // increases that count and invalidates the previous minimum.
    let pendingUsd = e.expected === e.snapshotAttempts || e.snapshotAttempts === undefined ? e.pending : null;
    if (e.receiptAttempts === e.expected && e.receiptPending != null)
        pendingUsd = Math.min(pendingUsd ?? Infinity, e.receiptPending);
    if (complete) pendingUsd = 0;
    const bookedUsd = e.receiptBooked == null ? e.booked : Math.max(e.booked ?? 0, e.receiptBooked);
    return { bookedUsd, costUsd: known ? e.reported : null, reportedUsd: known || e.receipts > (e.legacy ?? 0) + e.uncertain ? e.reported : null,
        estimatedUsd: e.estimated, pendingUsd, usageProvisional: !known || !!e.early || !!e.unknownCalls };
}

// The primary key of ai_costs is the hash of the existing attempt ID. No
// receipt material, prompts, listings or grade contents cross this boundary.
export const totalsSql = `
SELECT j.search_id, COUNT(c.row_key) AS receipts,
    SUM(CAST(JSON_VALUE(c.payload,'$.actual') AS decimal(19,9))) AS receiptBooked,
    MAX(c.attemptCount) AS receiptAttempts,
    MIN(CASE WHEN c.attemptCount=c.newest THEN CAST(JSON_VALUE(c.payload,'$.pendingUsd') AS decimal(19,9)) END) AS receiptPending,
    COALESCE(SUM(CASE WHEN JSON_VALUE(c.payload,'$.basis')='reported' THEN CAST(JSON_VALUE(c.payload,'$.actual') AS decimal(19,9)) ELSE 0 END),0) AS reported,
    COALESCE(SUM(CASE WHEN JSON_VALUE(c.payload,'$.basis')='estimated' THEN CAST(JSON_VALUE(c.payload,'$.actual') AS decimal(19,9)) ELSE 0 END),0) AS estimated,
    SUM(CASE WHEN JSON_VALUE(c.payload,'$.basis')='estimated' THEN 1 ELSE 0 END) AS uncertain,
    SUM(CASE WHEN c.row_key IS NOT NULL AND (JSON_VALUE(c.payload,'$.actual') IS NULL OR
        COALESCE(JSON_VALUE(c.payload,'$.basis'),'') NOT IN ('reported','estimated')) THEN 1 ELSE 0 END) AS legacy
FROM jobs j LEFT JOIN (
    SELECT a.search_id,a.row_key,a.payload,CAST(JSON_VALUE(a.payload,'$.attempts') AS int) AS attemptCount,
        MAX(CAST(JSON_VALUE(a.payload,'$.attempts') AS int)) OVER(PARTITION BY a.search_id) AS newest
    FROM dbo.ai_costs a JOIN jobs wanted ON wanted.search_id=a.search_id
) c ON c.search_id=j.search_id
GROUP BY j.search_id`;

// A rowversion only turns into hex text by way of binary(8). Converted directly,
// SQL Server returns its raw bytes and the matching write below fails.
export const readSql = `
SELECT TOP (32) search_id,generation INTO #cost_page FROM dbo.cost_jobs ORDER BY generation;
;WITH jobs AS (SELECT * FROM #cost_page),
totals AS (${totalsSql})
SELECT t.*, CONVERT(varchar(18),CONVERT(binary(8),j.generation),1) AS token,
    CASE WHEN g.row_key IS NULL THEN 0 ELSE 1 END AS grade,
    JSON_VALUE(g.payload,'$.reused') AS reused,
    JSON_VALUE(r.payload,'$.status') AS outcome,
    JSON_VALUE(r.payload,'$.ebayCalls') AS calls,
    TRY_CONVERT(int,JSON_VALUE(COALESCE(g.payload,r.payload),'$.attempts')) AS snapshotAttempts,
    TRY_CONVERT(decimal(19,9),JSON_VALUE(COALESCE(g.payload,r.payload),'$.pendingUsd')) AS pending,
    TRY_CONVERT(decimal(19,9),COALESCE(JSON_VALUE(COALESCE(g.payload,r.payload),'$.bookedUsd'),
        JSON_VALUE(COALESCE(g.payload,r.payload),'$.costUsd'))) AS booked
FROM jobs j JOIN totals t ON t.search_id=j.search_id
LEFT JOIN dbo.grade_results g ON g.search_id=j.search_id
LEFT JOIN dbo.search_runs r ON r.search_id=j.search_id AND r.superseded=0 AND COALESCE(JSON_VALUE(r.payload,'$.kind'),'')<>'live-run';
DROP TABLE #cost_page;`;

// Strict mode keeps explicit JSON nulls. A job's rowversion changes whenever
// another receipt or snapshot arrives between the read and the short commit.
function patchSql(table: "grade_results" | "search_runs") {
    let expr = "target.payload";
    for (const field of ["bookedUsd", "costUsd", "pendingUsd", "reportedUsd", "estimatedUsd", "usageProvisional"]) {
        expr = `JSON_MODIFY(JSON_MODIFY(${expr}, '$.${field}', 0), 'strict $.${field}', p.${field})`;
    }
    return `UPDATE target SET payload=${expr}
        FROM dbo.${table} target JOIN #patch p ON target.search_id=p.search_id
        WHERE target.seller_key IS NULL ${table === "grade_results" ?
            "AND NOT EXISTS(SELECT 1 FROM dbo.grade_erasure e WHERE e.grade_key=target.row_key)" :
            "AND target.superseded=0 AND COALESCE(JSON_VALUE(target.payload,'$.kind'),'')<>'live-run'"};`;
}

export const applySql = `
SET XACT_ABORT ON; BEGIN TRANSACTION;
DECLARE @status int;
EXEC @status=sys.sp_getapplock @Resource='observation_writes', @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=5000;
IF @status < 0 THROW 51001, 'Cost reconciliation busy', 1;
SELECT p.* INTO #patch FROM OPENJSON(@patches) WITH (
    search_id varchar(128), token varchar(18), bookedUsd decimal(19,9), costUsd decimal(19,9), reportedUsd decimal(19,9),
    estimatedUsd decimal(19,9), pendingUsd decimal(19,9), usageProvisional bit
) p JOIN dbo.cost_jobs j ON j.search_id=p.search_id AND j.generation=CONVERT(binary(8),p.token,1);
${patchSql("grade_results")}
${patchSql("search_runs")}
DELETE j FROM dbo.cost_jobs j JOIN #patch p ON j.search_id=p.search_id;
COMMIT; DROP TABLE #patch;`;

async function page() {
    const settings = dbSettings();
    if (!settings) return false;
    const pool = await getPool(settings);
    const { recordset } = await pool.request().query(readSql);
    if (!recordset.length) return false;
    const patches = recordset.map(r => {
        const expected = r.receiptAttempts == null && r.snapshotAttempts == null ? null : Math.max(r.receiptAttempts ?? 0, r.snapshotAttempts ?? 0);
        return { search_id: r.search_id, token: r.token, ...costPatch({ ...r, expected, reused: r.reused === "true",
            early: ["stopped","interrupted","error"].includes(r.outcome), unknownCalls: !r.grade && r.calls == null }) };
    });
    await pool.request().input("patches", sql.NVarChar(sql.MAX), JSON.stringify(patches)).query(applySql);
    return recordset.length >= 32;
}

// Event-driven so idle databases can sleep. One bounded page in flight per
// process. Jobs survive shutdown, failures and competing workers.
export function costWorker(work: () => Promise<boolean>, signal?: AbortSignal) {
    let running = false, requested = false, timer: NodeJS.Timeout | undefined;
    function wake(delay = 100) {
        requested = true;
        if (running || timer || signal?.aborted) return;
        timer = setTimeout(async () => {
            timer = undefined;
            if (signal?.aborted) return;
            running = true;
            requested = false;
            let retry = 100;
            try { if (await work()) requested = true; }
            catch { retry = 60_000; requested = true; }
            finally { running = false; if (requested) wake(retry); }
        }, delay).unref();
    }
    return wake;
}
const controller = new AbortController();
export const wakeCostWorker = costWorker(page, controller.signal);
export const stopCostWorker = () => controller.abort();
