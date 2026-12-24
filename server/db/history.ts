import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import sql from "mssql";
import { privateFiles, storageAccount, type PrivateFiles } from "../storage/private-files.ts";
import { dbSettings } from "./config.ts";
import { getPool } from "./pool.ts";

// Search history grows far faster than anything the app reads back. Rows older than these
// ages move to compressed files, one JSON record a line, in private storage. No row leaves
// the database until its file has been read back and matches.
export const HISTORY_DAYS = { listing_verdicts: 3, search_decisions: 3, shared_assessments: 21, ai_costs: 45 } as const;
export type HistoryTable = keyof typeof HISTORY_DAYS;
const tables = Object.keys(HISTORY_DAYS) as HistoryTable[];
const PAGE = 2000;
const DAY_MS = 86_400_000;
// Past this share of the plan's size, keep half as many days.
const FULL_SHARE = 0.7;

export interface HistoryRow { row_key: string; recorded_at: string; search_id: string | null; item_id: string | null; seller_key: string | null; payload: string }
const zip = promisify(gzip), unzip = promisify(gunzip);
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Payloads are copied as saved. A line break in JSON can only be spacing, never part of a value. */
export const encodeHistory = (rows: readonly HistoryRow[]) => zip(rows.map(({ payload, ...row }) =>
    `${JSON.stringify(row).slice(0, -1)},"payload":${payload.replace(/[\r\n]+/g, " ")}}\n`).join(""), { level: 9 });
export async function historyLines(bytes: Buffer) {
    return (await unzip(bytes)).toString("utf8").split("\n").filter(Boolean);
}

const lock = `SET XACT_ABORT ON; BEGIN TRANSACTION;
DECLARE @status int;
EXEC @status=sys.sp_getapplock @Resource='observation_writes', @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=5000;
IF @status < 0 THROW 51001, 'Observation writer busy', 1;`;

/** Moves one page of one day. Returns how many rows moved; 0 means nothing is old enough. */
export async function archivePage(pool: sql.ConnectionPool, files: PrivateFiles, table: HistoryTable, before: Date, page = PAGE): Promise<number> {
    if (!tables.includes(table)) throw Error("Unknown history table.");
    const { recordset } = await pool.request().input("before", sql.DateTime2(3), before).input("page", sql.Int, page).query<HistoryRow>(`
        SELECT TOP (@page) row_key, CONVERT(varchar(33),recorded_at,126) recorded_at, search_id, item_id, seller_key, payload
        FROM dbo.${table} WHERE recorded_at < @before ORDER BY recorded_at, row_key`);
    if (!recordset.length) return 0;
    const day = recordset[0]!.recorded_at.slice(0, 10);
    const rows = recordset.filter(row => row.recorded_at.startsWith(day));
    const bytes = await encodeHistory(rows), hash = sha(bytes);
    const path = `${table}/${day}/${hash.slice(0, 24)}.ndjson.gz`;
    const sellers = [...new Set(rows.flatMap(row => row.seller_key ?? []))];
    // Listed before it is written, so a seller deletion can always find the file.
    await pool.request().input("path", sql.VarChar(120), path).input("table", sql.VarChar(40), table).input("day", sql.Date, new Date(day))
        .input("rows", sql.Int, rows.length).input("sha", sql.Char(64), hash).input("sellers", sql.NVarChar(sql.MAX), JSON.stringify(sellers)).query(`${lock}
        IF NOT EXISTS (SELECT 1 FROM dbo.history_files WHERE path=@path)
            INSERT dbo.history_files(path,table_name,day,rows_count,sha) VALUES(@path,@table,@day,@rows,@sha);
        ELSE UPDATE dbo.history_files SET rows_count=@rows, sha=@sha, ready=0, saved_at=SYSUTCDATETIME() WHERE path=@path;
        INSERT dbo.history_sellers(seller_key,path) SELECT value,@path FROM OPENJSON(@sellers)
            WHERE NOT EXISTS (SELECT 1 FROM dbo.history_sellers h WHERE h.seller_key=value AND h.path=@path);
        COMMIT;`);
    await files.put(path, bytes, "application/gzip");
    const saved = await files.get(path);
    if (!saved || sha(saved) !== hash || (await historyLines(saved)).length !== rows.length) throw Error("A history file did not match after saving; its rows stay in the database.");
    // A row changed or deleted since it was read cancels the whole page. It is tried again later,
    // and the extra file is harmless: it stays listed, and readers keep one record per row_key.
    await pool.request().input("path", sql.VarChar(120), path).input("sha", sql.Char(64), hash).input("count", sql.Int, rows.length)
        .input("keys", sql.NVarChar(sql.MAX), JSON.stringify(rows.map(row => ({ k: row.row_key, t: row.recorded_at })))).query(`${lock}
        DELETE target FROM dbo.${table} target JOIN OPENJSON(@keys) WITH (k char(64), t datetime2(3)) moved
            ON moved.k=target.row_key AND moved.t=target.recorded_at;
        IF @@ROWCOUNT <> @count THROW 51002, 'History rows changed while being saved', 1;
        UPDATE dbo.history_files SET ready=1 WHERE path=@path AND sha=@sha;
        IF @@ROWCOUNT <> 1 THROW 51003, 'History file changed while being saved', 1;
        COMMIT;`);
    return rows.length;
}

/** Removes sellers from saved files. Throws when a file can't be cleaned, so the deletion request is retried. */
export async function purgeHistory(pool: sql.ConnectionPool, keys: string[], files: PrivateFiles = privateFiles("history")) {
    const { recordset } = await pool.request().input("keys", sql.NVarChar(sql.MAX), JSON.stringify(keys)).query<{ path: string; stale: boolean }>(`
        SELECT f.path, CONVERT(bit, CASE WHEN f.ready=0 AND f.saved_at < DATEADD(hour,-1,SYSUTCDATETIME()) THEN 1 ELSE 0 END) stale
        FROM dbo.history_files f WHERE f.path IN (SELECT h.path FROM dbo.history_sellers h JOIN OPENJSON(@keys) k ON k.value=h.seller_key)`);
    const blocked = new Set(keys);
    for (const { path, stale } of recordset) {
        const bytes = await files.get(path);
        // Listed but not written yet: wait for it. After an hour it was abandoned.
        if (!bytes && !stale) throw Error("A history file is still being saved.");
        const update = pool.request().input("path", sql.VarChar(120), path).input("keys", sql.NVarChar(sql.MAX), JSON.stringify(keys));
        let set = "";
        if (bytes) {
            const kept = (await historyLines(bytes)).filter(line => !blocked.has(JSON.parse(line).seller_key));
            const next = await zip(kept.map(line => `${line}\n`).join(""), { level: 9 });
            await files.put(path, next, "application/gzip");
            update.input("sha", sql.Char(64), sha(next)).input("rows", sql.Int, kept.length);
            set = "UPDATE dbo.history_files SET sha=@sha, rows_count=@rows WHERE path=@path;";
        }
        await update.query(`${lock} ${set}
            DELETE h FROM dbo.history_sellers h JOIN OPENJSON(@keys) k ON k.value=h.seller_key WHERE h.path=@path; COMMIT;`);
    }
}

export async function archiveHistory(pool: sql.ConnectionPool, files: PrivateFiles, { now = Date.now(), signal, page = PAGE, pauseMs = 1000 }: { now?: number; signal?: AbortSignal; page?: number; pauseMs?: number } = {}) {
    const { recordset: [space] } = await pool.request().query<{ share: number }>(`
        SELECT SUM(CONVERT(float,FILEPROPERTY(name,'SpaceUsed')))*8192 / NULLIF(CONVERT(float,DATABASEPROPERTYEX(DB_NAME(),'MaxSizeInBytes')),0) share
        FROM sys.database_files WHERE type=0`);
    const keep = (space?.share ?? 0) > FULL_SHARE ? 0.5 : 1;
    const moved: Partial<Record<HistoryTable, number>> = {};
    for (const table of tables) {
        const before = new Date(now - HISTORY_DAYS[table] * keep * DAY_MS);
        for (let count = 1; count && !signal?.aborted;) {
            count = await archivePage(pool, files, table, before, page);
            if (count) { moved[table] = (moved[table] ?? 0) + count; await new Promise(resolve => setTimeout(resolve, pauseMs)); }
        }
    }
    return moved;
}

/** Runs in the hosted app only (POKESCOUT_HISTORY_ARCHIVE=true): soon after start, then every six hours. */
export function startHistoryArchive(signal: AbortSignal, env = process.env) {
    if (env.POKESCOUT_HISTORY_ARCHIVE !== "true" || !storageAccount("history", env)) return;
    let running = false;
    const run = async () => {
        const settings = dbSettings();
        if (running || signal.aborted || !settings) return;
        running = true;
        try {
            const moved = await archiveHistory(await getPool(settings), privateFiles("history"), { signal });
            if (Object.keys(moved).length) console.log(`Search history moved to files: ${JSON.stringify(moved)}`);
        } catch (error) { console.error(`Search history stays in the database for now. ${error instanceof Error ? error.message.slice(0, 200) : ""}`); }
        finally { running = false; }
    };
    const first = setTimeout(() => void run(), 5 * 60_000).unref(), timer = setInterval(() => void run(), 6 * 3600_000).unref();
    signal.addEventListener("abort", () => { clearTimeout(first); clearInterval(timer); }, { once: true });
}
