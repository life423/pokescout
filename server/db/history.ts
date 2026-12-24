import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import sql from "mssql";
import { privateFiles, storageAccount, type PrivateFiles } from "../storage/private-files.ts";
import { dbSettings } from "./config.ts";
import { getPool } from "./pool.ts";

// Search history grows far faster than anything the app reads back. Rows older than these
// ages move to compressed files, one JSON record a line, in private storage. No row leaves
// the database until its file has been read back and matches.
// ai_costs stays: resaving an old search or grade adds up all of its receipts again.
export const HISTORY_DAYS = { listing_verdicts: 3, search_decisions: 3, shared_assessments: 21 } as const;
export type HistoryTable = keyof typeof HISTORY_DAYS;
const tables = Object.keys(HISTORY_DAYS) as HistoryTable[];
const PAGE = 2000;
const DAY_MS = 86_400_000;
// Past this share of the plan's size, keep half as many days.
const FULL_SHARE = 0.7;

export interface HistoryRow { row_key: string; recorded_at: string; search_id: string | null; item_id: string | null; seller_key: string | null; payload: string }
const zip = promisify(gzip), unzip = promisify(gunzip);
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Times are UTC. Payloads are copied as saved. A line break in JSON can only be spacing, never part of a value. */
export const encodeHistory = (rows: readonly HistoryRow[]) => zip(rows.map(({ payload, ...row }) =>
    `${JSON.stringify({ ...row, recorded_at: `${row.recorded_at}Z` }).slice(0, -1)},"payload":${payload.replace(/[\r\n]+/g, " ")}}\n`).join(""), { level: 9 });
export async function historyLines(bytes: Buffer) {
    return (await unzip(bytes)).toString("utf8").split("\n").filter(Boolean);
}

const lock = `SET XACT_ABORT ON; BEGIN TRANSACTION;
DECLARE @status int;
EXEC @status=sys.sp_getapplock @Resource='observation_writes', @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=5000;
IF @status < 0 THROW 51001, 'Observation writer busy', 1;`;

/** Moves one page of one day, starting at `from`. Returns how many rows moved, 0 when nothing is old enough, and the time to go on from. */
export async function archivePage(pool: sql.ConnectionPool, files: PrivateFiles, table: HistoryTable, before: Date, page = PAGE, from = "2000-01-01"): Promise<{ moved: number; until: string }> {
    if (!tables.includes(table)) throw Error("Unknown history table.");
    const { recordset } = await pool.request().input("before", sql.DateTime2(3), before).input("from", sql.VarChar(33), from).input("page", sql.Int, page).query<HistoryRow>(`
        SELECT TOP (@page) WITH TIES row_key, CONVERT(varchar(33),recorded_at,126) recorded_at, search_id, item_id, seller_key, payload
        FROM dbo.${table} t WHERE t.recorded_at >= CONVERT(datetime2(3),@from) AND t.recorded_at < @before ORDER BY t.recorded_at`); // Not the text copy: that would sort the whole table for each page.
    if (!recordset.length) return { moved: 0, until: from };
    const day = recordset[0]!.recorded_at.slice(0, 10);
    const rows = recordset.filter(row => row.recorded_at.startsWith(day));
    const bytes = await encodeHistory(rows), hash = sha(bytes);
    // Each attempt has its own file, so two jobs can never write to the same one.
    const path = `${table}/${day}/${randomUUID()}.ndjson.gz`;
    const sellers = [...new Set(rows.flatMap(row => row.seller_key ?? []))];
    // Listed before it is written, so a later seller deletion always finds the file. A deletion that
    // came first has already recorded the seller under this same lock, and stops the page here.
    await pool.request().input("path", sql.VarChar(120), path).input("table", sql.VarChar(40), table).input("day", sql.Date, new Date(day))
        .input("rows", sql.Int, rows.length).input("sha", sql.Char(64), hash).input("sellers", sql.NVarChar(sql.MAX), JSON.stringify(sellers)).query(`${lock}
        IF EXISTS (SELECT 1 FROM dbo.seller_erasure e JOIN OPENJSON(@sellers) s ON s.value=e.fingerprint)
            THROW 51004, 'A seller on this page was deleted while it was being read', 1;
        INSERT dbo.history_files(path,table_name,day,rows_count,sha) VALUES(@path,@table,@day,@rows,@sha);
        INSERT dbo.history_sellers(seller_key,path) SELECT value,@path FROM OPENJSON(@sellers);
        COMMIT;`);
    await files.put(path, bytes, "application/gzip", null);
    const saved = await files.get(path);
    if (!saved || sha(saved.bytes) !== hash || (await historyLines(saved.bytes)).length !== rows.length) throw Error("A history file did not match after saving; its rows stay in the database.");
    // A row changed, deleted or already moved since it was read cancels the whole page. It is tried
    // again later, and the extra file is harmless: it stays listed but unfinished, so readers skip it.
    await pool.request().input("path", sql.VarChar(120), path).input("sha", sql.Char(64), hash).input("count", sql.Int, rows.length)
        .input("keys", sql.NVarChar(sql.MAX), JSON.stringify(rows.map(row => ({ k: row.row_key, t: row.recorded_at })))).query(`${lock}
        DELETE target FROM dbo.${table} target JOIN OPENJSON(@keys) WITH (k char(64), t datetime2(3)) moved
            ON moved.k=target.row_key AND moved.t=target.recorded_at;
        IF @@ROWCOUNT <> @count THROW 51002, 'History rows changed while being saved', 1;
        UPDATE dbo.history_files SET ready=1 WHERE path=@path AND sha=@sha;
        IF @@ROWCOUNT <> 1 THROW 51003, 'History file changed while being saved', 1;
        COMMIT;`);
    return { moved: rows.length, until: rows.at(-1)!.recorded_at };
}

/** Removes sellers from saved files. Throws when a file can't be cleaned, so the deletion request is retried. */
export async function purgeHistory(pool: sql.ConnectionPool, keys: string[], files: PrivateFiles = privateFiles("history")) {
    const { recordset } = await pool.request().input("keys", sql.NVarChar(sql.MAX), JSON.stringify(keys)).query<{ path: string; ready: boolean }>(`
        SELECT f.path, f.ready FROM dbo.history_files f
        WHERE f.path IN (SELECT h.path FROM dbo.history_sellers h JOIN OPENJSON(@keys) k ON k.value=h.seller_key)`);
    const blocked = new Set(keys);
    for (const { path, ready } of recordset) {
        const file = await files.get(path);
        // A finished file can't be missing. The wrong account may be set, so never report it as cleaned.
        if (!file && ready) throw Error(`A saved history file is missing: ${path}`);
        // Listed but not written, because its job is still running or was cut off: an empty file
        // takes its place, so a late save fails and that page's rows stay in the database.
        const kept = file ? (await historyLines(file.bytes)).filter(line => !blocked.has(JSON.parse(line).seller_key)) : [];
        let bytes: Buffer = await zip(kept.map(line => `${line}\n`).join(""), { level: 9 }), count = kept.length;
        // Another deletion rewriting this file first makes this fail, so neither seller comes back.
        await files.put(path, bytes, "application/gzip", file?.version ?? null);
        // Another deletion may rewrite it from here on. Record what the file holds now, until both agree.
        for (let tries = 1; ; tries++) {
            const hash = sha(bytes);
            await pool.request().input("path", sql.VarChar(120), path).input("sha", sql.Char(64), hash).input("rows", sql.Int, count)
                .query("UPDATE dbo.history_files SET sha=@sha, rows_count=@rows WHERE path=@path");
            const now = await files.get(path);
            if (now && sha(now.bytes) === hash) break;
            if (!now || tries === 5) throw Error("A history file changed while a seller was being removed.");
            bytes = now.bytes;
            count = (await historyLines(bytes)).length;
        }
        await pool.request().input("path", sql.VarChar(120), path).input("keys", sql.NVarChar(sql.MAX), JSON.stringify(keys))
            .query("DELETE h FROM dbo.history_sellers h JOIN OPENJSON(@keys) k ON k.value=h.seller_key WHERE h.path=@path");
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
        // Going on from the last page skips the rows just deleted, which SQL Server clears away a little later.
        for (let last = { moved: 1, until: "2000-01-01" }; last.moved && !signal?.aborted;) {
            last = await archivePage(pool, files, table, before, page, last.until);
            if (last.moved) { moved[table] = (moved[table] ?? 0) + last.moved; await new Promise(resolve => setTimeout(resolve, pauseMs)); }
        }
    }
    return moved;
}

/** Runs in the hosted app only (POKESCOUT_HISTORY_ARCHIVE=true): soon after start, then every six hours, or sooner after a failure. */
export function startHistoryArchive(signal: AbortSignal, env = process.env) {
    if (env.POKESCOUT_HISTORY_ARCHIVE !== "true") return;
    try { if (!storageAccount("history", env)) return; }
    catch (error) { return console.error(`Search history stays in the database. ${(error as Error).message}`); } // A bad setting must not stop the app.
    let timer: NodeJS.Timeout;
    const run = async () => {
        let next = 6 * 3600_000;
        try {
            const settings = dbSettings();
            const moved = settings ? await archiveHistory(await getPool(settings), privateFiles("history"), { signal }) : {};
            if (Object.keys(moved).length) console.log(`Search history moved to files: ${JSON.stringify(moved)}`);
        } catch (error) {
            next = 30 * 60_000;
            console.error(`Search history stays in the database for now. ${error instanceof Error ? error.message.slice(0, 200) : ""}`);
        }
        if (!signal.aborted) timer = setTimeout(() => void run(), next).unref();
    };
    timer = setTimeout(() => void run(), 5 * 60_000).unref();
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
}
