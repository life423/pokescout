import "dotenv/config";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import sql from "mssql";
import { dbSettings } from "../server/db/config.ts";
import { historyLines } from "../server/db/history.ts";
import { applySchema, loadSchemaFiles } from "../server/db/migrate.ts";
import { closePool, getPool } from "../server/db/pool.ts";
import { privateFiles, type PrivateFiles } from "../server/storage/private-files.ts";

// A SQL Server copy of the live database on this computer. It has the same tables, so the same
// queries work. Rows stay here after they leave the live database, except deleted grades and,
// with POKESCOUT_LOCAL_DELETIONS=true, sellers who closed their eBay account. Without it those are only counted.
//   npm run local-db -- refresh                      copies what is new from the live database
//   npm run local-db -- behind                       counts what the live database has that this copy doesn't, copying nothing
//   npm run local-db -- check                        compares every copied table with the live one
//   npm run local-db -- "SELECT TOP 5 * FROM dbo.search_runs"      or the name of a .sql file
// Refreshing only ever reads the live database. Tables of your own belong in the `work` schema,
// which a refresh never touches.

// Large tables where a new or changed row always gets a new time, so only recent rows are read.
const GROWING = new Set(["dbo.listing_verdicts", "dbo.search_decisions", "dbo.shared_assessments", "dbo.ai_costs"]);
// The live database's own list of moved files, kept exactly as it is there.
const MIRRORED = new Set(["dbo.history_files", "dbo.history_sellers"]);
// Listing copies that must expire, and the live app's own work lists.
const SKIPPED = new Set(["dbo.saved_search_copies", "dbo.cost_jobs", "dbo.schema_version"]);
// Photos stay in files, found by blob_path.
const PHOTO_BYTES = new Set(["media.photo_files.image_bytes", "training.card_photos.jpeg"]);
// Pictures named by their own hash (a rule in the table), so one that is already here is never read again.
const HASHED_PICTURES: Record<string, { key: string; bytes: string }> = { "catalog.reference_images": { key: "image_sha", bytes: "webp" } };
const PAGE = 2000, OVERLAP_MS = 3600_000;

export function localPool(env = process.env, database = "pokescout") {
    const password = env.POKESCOUT_LOCAL_SQL_PASSWORD;
    if (!password) throw Error("Set POKESCOUT_LOCAL_SQL_PASSWORD to use the database on this computer.");
    return new sql.ConnectionPool({ server: "127.0.0.1", port: Number(env.POKESCOUT_LOCAL_SQL_PORT) || 14330, database, user: "pokescout_local", password,
        options: { encrypt: true, trustServerCertificate: true }, requestTimeout: 600_000, pool: { min: 1, max: 1 } });
}

interface Column { name: string; type: string; declared: string; key: boolean; identity: boolean }
interface Table { name: string; columns: Column[] }
async function describe(pool: sql.ConnectionPool): Promise<Table[]> {
    const { recordset } = await pool.request().query<Column & { tableName: string }>(`
        SELECT CONCAT(s.name,'.',t.name) tableName, c.name, y.name type, c.is_identity [identity],
            CONVERT(bit, CASE WHEN k.column_id IS NULL THEN 0 ELSE 1 END) [key],
            CONCAT(y.name, CASE WHEN y.name IN ('nvarchar','nchar') THEN CONCAT('(',IIF(c.max_length=-1,'max',CONVERT(varchar(9),c.max_length/2)),')')
                WHEN y.name IN ('varchar','char','varbinary','binary') THEN CONCAT('(',IIF(c.max_length=-1,'max',CONVERT(varchar(9),c.max_length)),')')
                WHEN y.name IN ('decimal','numeric') THEN CONCAT('(',c.precision,',',c.scale,')')
                WHEN y.name IN ('datetime2','time','datetimeoffset') THEN CONCAT('(',c.scale,')') END) declared
        FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id JOIN sys.columns c ON c.object_id=t.object_id AND c.is_computed=0
        JOIN sys.types y ON y.user_type_id=c.user_type_id
        LEFT JOIN sys.indexes i ON i.object_id=t.object_id AND i.is_primary_key=1
        LEFT JOIN sys.index_columns k ON k.object_id=t.object_id AND k.index_id=i.index_id AND k.column_id=c.column_id
        WHERE s.name NOT IN ('work','refresh') ORDER BY tableName, c.column_id`);
    const tables = new Map<string, Table>();
    for (const { tableName: name, ...column } of recordset) {
        if (SKIPPED.has(name) || PHOTO_BYTES.has(`${name}.${column.name}`)) continue;
        if (!tables.has(name)) tables.set(name, { name, columns: [] });
        tables.get(name)!.columns.push(column);
    }
    return [...tables.values()];
}
const names = (table: Table) => table.columns.map(c => `[${c.name}]`).join(",");
const staging = (table: Table) => `refresh.[${table.name}]`;
const photoRows = (table: Table) => table.name === "media.photo_files" || table.name === "training.card_photos" ? " AND blob_path IS NOT NULL" : "";
/** Dates and exact numbers travel as text, so nothing is rounded on the way. */
const selected = (table: Table) => table.columns.map(({ name, type }) =>
    /^(date|time|datetime)/.test(type) ? `CONVERT(varchar(40),[${name}],126) [${name}]`
        : /^(bigint|decimal|numeric)$/.test(type) ? `CONVERT(varchar(50),[${name}]) [${name}]` : `[${name}]`).join(",");

type Row = Record<string, unknown>;
async function stage(local: sql.ConnectionPool, table: Table, rows: Row[]) {
    const page = table.name in HASHED_PICTURES ? 50 : PAGE;
    for (let at = 0; at < rows.length; at += page) {
        const json = JSON.stringify(rows.slice(at, at + page), (_, value) => value?.type === "Buffer" ? Buffer.from(value.data).toString("base64") : value);
        await local.request().input("rows", sql.NVarChar(sql.MAX), json).query(`INSERT ${staging(table)} (${names(table)}) SELECT ${names(table)}
            FROM OPENJSON(@rows) WITH (${table.columns.map(c => `[${c.name}] ${c.declared}`).join(",")})`);
    }
}
/** Read in time order, a page at a time, from shortly before the newest row already here. Ties keep rows
    saved at the same moment on one page, so only the time index is needed and nothing is sorted.
    `t.` orders by the saved time itself, not by its copy as text. */
async function readNew(live: sql.ConnectionPool, local: sql.ConnectionPool, table: Table) {
    const { recordset: [last] } = await local.request().query<{ at: Date | null }>(`SELECT MAX(recorded_at) at FROM ${table.name}`);
    let from = last?.at ? new Date(last.at.getTime() - OVERLAP_MS).toISOString().slice(0, -1) : "2000-01-01", count = 0;
    for (;;) {
        const { recordset } = await live.request().input("from", sql.VarChar(40), from).query<Row>(`
            DECLARE @at datetime2(3)=@from; SELECT TOP (${PAGE}) WITH TIES ${selected(table)} FROM ${table.name} t
            WHERE t.recorded_at>@at ORDER BY t.recorded_at`);
        await stage(local, table, recordset);
        count += recordset.length;
        if (recordset.length < PAGE) return count;
        from = String(recordset.at(-1)!.recorded_at);
        await new Promise(resolve => setTimeout(resolve, 200)); // The live database is small: leave room for searches.
    }
}
function save(table: Table) {
    const identity = table.columns.some(c => c.identity), same = table.columns.filter(c => c.key).map(c => `old.[${c.name}]=new.[${c.name}]`).join(" AND ");
    if (!same) throw Error(`${table.name} has no key.`);
    return `SET XACT_ABORT ON; BEGIN TRANSACTION;
        ${MIRRORED.has(table.name) ? `DELETE ${table.name};` : `DELETE old FROM ${table.name} old JOIN ${staging(table)} new ON ${same};`}
        ${table.name === "dbo.search_runs" /* A newer save of a search can replace its key. */ ? `DELETE old FROM ${table.name} old JOIN ${staging(table)} new ON old.search_id=new.search_id;` : ""}
        ${identity ? `SET IDENTITY_INSERT ${table.name} ON;` : ""}
        INSERT ${table.name} (${names(table)}) SELECT ${names(table)} FROM ${staging(table)};
        ${identity ? `SET IDENTITY_INSERT ${table.name} OFF;` : ""}
        DROP TABLE ${staging(table)}; COMMIT;`;
}
/** Every row's details, so hiding or showing a picture carries over, but only the pictures that aren't here yet. */
async function readPictures(live: sql.ConnectionPool, local: sql.ConnectionPool, table: Table, { key, bytes }: { key: string; bytes: string }) {
    const { recordset: here } = await local.request().query<{ sha: string }>(`SELECT [${key}] sha FROM ${table.name}`);
    const { recordset } = await live.request().input("here", sql.NVarChar(sql.MAX), JSON.stringify(here.map(row => row.sha))).query<Row>(`
        SELECT ${selected({ ...table, columns: table.columns.filter(c => c.name !== bytes) })}, CASE WHEN h.sha IS NULL THEN [${bytes}] END [${bytes}]
        FROM ${table.name} LEFT JOIN (SELECT CONVERT(char(64),value) sha FROM OPENJSON(@here)) h ON h.sha=[${key}]`);
    await local.request().query(emptyStaging(table));
    await local.request().query(`ALTER TABLE ${staging(table)} ALTER COLUMN [${bytes}] varbinary(max) NULL`);
    await stage(local, table, recordset);
    await local.request().query(`UPDATE new SET [${bytes}]=old.[${bytes}] FROM ${staging(table)} new JOIN ${table.name} old ON old.[${key}]=new.[${key}] WHERE new.[${bytes}] IS NULL`);
    return recordset.length;
}
async function readAll(live: sql.ConnectionPool, local: sql.ConnectionPool, table: Table) {
    const pictures = HASHED_PICTURES[table.name];
    if (pictures) return readPictures(live, local, table, pictures);
    const { recordset } = await live.request().query<Row>(`SELECT ${selected(table)} FROM ${table.name} WHERE 1=1${photoRows(table)}`);
    await local.request().query(emptyStaging(table));
    await stage(local, table, recordset);
    return recordset.length;
}
/** Search records the live database has already moved to files. */
async function loadFiles(local: sql.ConnectionPool, tables: Table[], files: PrivateFiles) {
    const { recordset } = await local.request().query<{ path: string; tableName: string }>(`SELECT path, CONCAT('dbo.',table_name) tableName FROM dbo.history_files f
        WHERE ready=1 AND NOT EXISTS (SELECT 1 FROM refresh.loaded_files l WHERE l.path=f.path) ORDER BY day, saved_at`);
    for (const { path, tableName } of recordset) {
        const table = tables.find(t => t.name === tableName), file = await files.get(path);
        if (!table || !file) throw Error(`Can't load history file ${path}.`);
        const rows = (await historyLines(file.bytes)).map(line => {
            const { payload: _, ...row } = JSON.parse(line) as Row, start = line.indexOf(',"payload":') + 11;
            return { ...row, recorded_at: String(row.recorded_at).replace(/Z$/, ""), payload: line.slice(start, -1) };
        });
        await local.request().query(emptyStaging(table));
        await stage(local, table, rows);
        await local.request().input("path", sql.VarChar(120), path).query(`SET XACT_ABORT ON; BEGIN TRANSACTION;
            DELETE old FROM ${table.name} old JOIN ${staging(table)} new ON old.row_key=new.row_key AND old.recorded_at<new.recorded_at;
            INSERT ${table.name} (${names(table)}) SELECT ${names(table)} FROM ${staging(table)} new WHERE NOT EXISTS (SELECT 1 FROM ${table.name} old WHERE old.row_key=new.row_key);
            INSERT refresh.loaded_files(path) VALUES(@path); DROP TABLE ${staging(table)}; COMMIT;`);
    }
    return recordset.length;
}
// The UNION drops the identity property, so ids are copied as they are.
const emptyStaging = (table: Table) => `DROP TABLE IF EXISTS ${staging(table)};
    SELECT TOP 0 ${names(table)} INTO ${staging(table)} FROM ${table.name} UNION ALL SELECT TOP 0 ${names(table)} FROM ${table.name};`;

export async function refresh(live: sql.ConnectionPool, local: sql.ConnectionPool, files: PrivateFiles, { log = () => {}, removeClosedSellers = false }: { log?: (line: string) => void; removeClosedSellers?: boolean } = {}) {
    const { recordset: [lock] } = await local.request().query("DECLARE @got int; EXEC @got=sp_getapplock @Resource='refresh', @LockMode='Exclusive', @LockOwner='Session', @LockTimeout=0; SELECT @got got;");
    if (lock.got < 0) throw Error("Another refresh is running.");
    // Same tables as the live database, even when this checkout is ahead of it.
    const { recordset: [{ version }] } = await live.request().query("SELECT MAX(version) version FROM dbo.schema_version");
    const schema = await loadSchemaFiles();
    if (version > schema.at(-1)!.version) throw Error("The live database is newer than this checkout. Update it first.");
    await applySchema(local, schema.filter(file => file.version <= version));
    for (const name of ["refresh", "work"]) await local.request().batch(`IF SCHEMA_ID('${name}') IS NULL EXEC('CREATE SCHEMA ${name}')`);
    await local.request().batch(`IF OBJECT_ID('refresh.loaded_files') IS NULL CREATE TABLE refresh.loaded_files (path varchar(120) PRIMARY KEY);
        IF OBJECT_ID('refresh.runs') IS NULL CREATE TABLE refresh.runs (finished_at datetime2(0) NOT NULL DEFAULT SYSUTCDATETIME());`);
    const tables = await describe(local);
    for (const table of tables) {
        await local.request().query(emptyStaging(table));
        const count = GROWING.has(table.name) ? await readNew(live, local, table) : await readAll(live, local, table);
        await local.request().query(save(table));
        log(`${table.name}: ${count} rows read`);
    }
    // Read after the tables, so a row that moved to a file in the meantime is still picked up.
    const history = tables.find(table => table.name === "dbo.history_files")!;
    await readAll(live, local, history);
    await local.request().query(save(history));
    const loaded = await loadFiles(local, tables, files);
    // Read last for the same reason.
    const gone = async (name: string, key: string) => JSON.stringify((await live.request().query<{ gone: string }>(`SELECT ${key} gone FROM ${name}`)).recordset.map(row => row.gone));
    await local.request().input("gone", sql.NVarChar(sql.MAX), await gone("dbo.grade_erasure", "grade_key")).query("DELETE dbo.grade_results WHERE row_key IN (SELECT value FROM OPENJSON(@gone))");
    const closed = await gone("dbo.seller_erasure", "fingerprint"), closedSellerRows: Record<string, number> = {};
    for (const { name, columns } of tables) {
        if (MIRRORED.has(name) || !columns.some(c => c.name === "seller_key")) continue;
        const from = `FROM ${name} WHERE seller_key IN (SELECT CONVERT(char(64),value) FROM OPENJSON(@gone))`;
        const { recordset: [{ rows }] } = await local.request().input("gone", sql.NVarChar(sql.MAX), closed).query(`SELECT COUNT(*) rows ${from}`);
        if (!rows) continue;
        closedSellerRows[name] = rows;
        if (removeClosedSellers) await local.request().input("gone", sql.NVarChar(sql.MAX), closed).query(`DELETE ${from}`);
    }
    await local.request().query("INSERT refresh.runs DEFAULT VALUES");
    return { tables: tables.length, files: loaded, closedSellerRows, removed: removeClosedSellers };
}

/** BINARY_CHECKSUM stops partway through long text, so that is hashed first. A picture is named by its hash already. */
const contents = (table: Table) => table.columns.filter(c => c.name !== HASHED_PICTURES[table.name]?.bytes)
    .map(c => c.declared.endsWith("(max)") ? `HASHBYTES('SHA2_256',[${c.name}])` : `[${c.name}]`).join(",");

/** Every live row must be here with the same contents. Growing tables compare the live rows older than an hour. */
export async function check(live: sql.ConnectionPool, local: sql.ConnectionPool) {
    const before = new Date(Date.now() - OVERLAP_MS).toISOString().slice(0, -1), results = [];
    for (const table of await describe(local)) {
        if (!GROWING.has(table.name)) {
            const rows = await readAll(live, local, table);
            const { recordset: [{ different }] } = await local.request().query(`SELECT COUNT(*) different FROM (SELECT ${names(table)} FROM ${staging(table)} EXCEPT SELECT ${names(table)} FROM ${table.name}) d; DROP TABLE ${staging(table)};`);
            results.push({ table: table.name, live: rows, same: different === 0 });
            continue;
        }
        const from = (await live.request().query<{ first: string | null }>(`SELECT CONVERT(varchar(40),MIN(recorded_at),126) first FROM ${table.name}`)).recordset[0]!.first ?? before;
        const ask = async (pool: sql.ConnectionPool) => (await pool.request().input("from", sql.VarChar(40), from).input("before", sql.VarChar(40), before)
            .query<{ rows: number; sum: number | null }>(`SELECT COUNT(*) rows, CHECKSUM_AGG(BINARY_CHECKSUM(${contents(table)})) sum FROM ${table.name}
                WHERE recorded_at>=CONVERT(datetime2(3),@from) AND recorded_at<CONVERT(datetime2(3),@before)`)).recordset[0]!;
        const there = await ask(live), here = await ask(local);
        results.push({ table: table.name, live: there.rows, same: there.rows === here.rows && there.sum === here.sum });
    }
    return results;
}

/** How many live rows are missing here or have changed since the last refresh. The live database sends only
    keys and checksums, or a count for a growing table, so this is much lighter than check. */
export async function behind(live: sql.ConnectionPool, local: sql.ConnectionPool) {
    const newest = "SELECT MAX(version) version FROM dbo.schema_version", counts: { table: string; rows: number }[] = [];
    const [there, here] = [(await live.request().query(newest)).recordset[0].version, (await local.request().query(newest)).recordset[0].version];
    for (const table of await describe(local)) {
        if (GROWING.has(table.name)) {
            const { recordset: [last] } = await local.request().query<{ at: string | null }>(`SELECT CONVERT(varchar(40),MAX(recorded_at),126) at FROM ${table.name}`);
            const { recordset: [{ rows }] } = await live.request().input("from", sql.VarChar(40), last?.at ?? "2000-01-01")
                .query(`SELECT COUNT(*) rows FROM ${table.name} WHERE recorded_at>CONVERT(datetime2(3),@from)`);
            counts.push({ table: table.name, rows });
            continue;
        }
        const read = async (pool: sql.ConnectionPool) => (await pool.request().query<{ id: string; sum: number }>(`SELECT
            CONCAT_WS('|',${table.columns.filter(c => c.key).map(c => /^(date|time|datetime)/.test(c.type) ? `CONVERT(varchar(40),[${c.name}],126)` : `[${c.name}]`).join(",")},'') id,
            BINARY_CHECKSUM(${contents(table)}) sum FROM ${table.name} WHERE 1=1${photoRows(table)}`)).recordset;
        const known = new Map((await read(local)).map(row => [row.id, row.sum]));
        counts.push({ table: table.name, rows: (await read(live)).filter(row => known.get(row.id) !== row.sum).length });
    }
    return { newTables: there > here, counts: counts.filter(count => count.rows) };
}
/** One line for a person, or nothing when the copy is current. Today's AI spending total changes all day, so it doesn't count. */
export function behindLine({ newTables, counts }: Awaited<ReturnType<typeof behind>>) {
    const pictures = counts.find(c => c.table === "catalog.reference_images")?.rows ?? 0;
    const rows = counts.filter(c => c.table !== "catalog.reference_images" && c.table !== "dbo.ai_daily_budget").reduce((sum, c) => sum + c.rows, 0);
    const parts = [rows && `${rows.toLocaleString("en-US")} new or changed row${rows === 1 ? "" : "s"}`, pictures && `${pictures.toLocaleString("en-US")} new or changed card picture${pictures === 1 ? "" : "s"}`,
        newTables && "a newer table layout"].filter(Boolean);
    return parts.length ? `Azure has ${parts.join(" and ")} that this copy doesn't.` : null;
}

async function main(words: string[]) {
    const [command] = words;
    if (!command) throw Error('Say refresh, behind, check, or a query such as "SELECT COUNT(*) FROM dbo.search_runs".');
    const local = await localPool().connect();
    try {
        if (command === "refresh" || command === "check" || command === "behind") {
            const settings = dbSettings();
            if (!settings) throw Error("Set POKESCOUT_SQL_SERVER first.");
            const live = await getPool(settings);
            if (command === "refresh") console.log("Up to date.", await refresh(live, local, privateFiles("history"),
                { log: console.log, removeClosedSellers: process.env.POKESCOUT_LOCAL_DELETIONS === "true" }));
            else if (command === "behind") {
                const found = await behind(live, local);
                if (found.counts.length) console.table(found.counts);
                console.log(behindLine(found) ?? "Up to date.");
            } else {
                const results = await check(live, local);
                console.table(results);
                if (results.some(result => !result.same)) process.exitCode = 1;
            }
        } else {
            const text = /\.sql$/i.test(command) ? await readFile(command, "utf8") : words.join(" ");
            for (const rows of (await local.request().query(text)).recordsets as unknown[][]) console.log(JSON.stringify(rows, null, 2));
        }
    } finally { await local.close(); await closePool(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
    main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
