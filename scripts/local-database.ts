import "dotenv/config";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import sql from "mssql";
import { dbSettings } from "../server/db/config.ts";
import { historyLines } from "../server/db/history.ts";
import { localPool } from "../server/db/local-pool.ts";
import { applySchema, loadSchemaFiles } from "../server/db/migrate.ts";
import { closePool, getPool } from "../server/db/pool.ts";
import { privateFiles, type PrivateFiles } from "../server/storage/private-files.ts";

// A SQL Server copy of the live database on this computer. It has the same tables, so the same
// queries work. Rows stay here after they leave the live database, a person's deleted searches and grades included.
// Only POKESCOUT_LOCAL_DELETIONS=true removes sellers who closed their eBay account; without it their rows are only counted.
//   npm run local-db -- track                        once: turns on the live database's own list of changed rows
//   npm run local-db -- sync                         copies only the rows on that list; safe to run every few minutes.
//                                                Then erases what people deleted over 30 days ago from the live database, if it is all here
//                                                With POKESCOUT_CLEAR_OLD=true, also old eBay copies and search records that are here (CLEARED below)
//   npm run local-db -- old                          counts those and how many are here, removing nothing
//   npm run local-db -- refresh                      copies what is new from the live database
//   npm run local-db -- behind                       counts what the live database has that this copy doesn't, copying nothing
//   npm run local-db -- check                        compares every copied table with the live one
//   npm run local-db -- "SELECT TOP 5 * FROM dbo.search_runs"      or the name of a .sql file
// Apart from track and what sync erases, nothing here changes the live database. Tables of your own belong in the `work` schema,
// which a refresh never touches.

// Large tables where a new or changed row always gets a new time, so only recent rows are read.
const GROWING = new Set(["dbo.listing_verdicts", "dbo.search_decisions", "dbo.shared_assessments", "dbo.ai_costs"]);
// The live database's own list of moved files, kept exactly as it is there.
const MIRRORED = new Set(["dbo.history_files", "dbo.history_sellers"]);
// The live app's own work lists.
const SKIPPED = new Set(["dbo.cost_jobs", "dbo.schema_version"]);
// Photos stay in files, found by blob_path.
const PHOTO_BYTES = new Set(["media.photo_files.image_bytes", "training.card_photos.jpeg"]);
// Pictures named by their own hash (a rule in the table), so one that is already here is never read again.
const HASHED_PICTURES: Record<string, { key: string; bytes: string }> = { "catalog.reference_images": { key: "image_sha", bytes: "webp" } };
const PAGE = 2000, OVERLAP_MS = 3600_000;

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
/** The tables both databases have. Tables added on this computer, in any schema, are never copied, tracked or changed. */
async function shared(live: sql.ConnectionPool, local: sql.ConnectionPool): Promise<Table[]> {
    const there = new Set((await describe(live)).map(table => table.name));
    return (await describe(local)).filter(table => there.has(table.name));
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
        ${table.name === LISTINGS ? `INSERT ${REPLACED_LISTINGS} (${names(table)}) SELECT ${table.columns.map(c => `old.[${c.name}]`).join(",")} FROM ${LISTINGS} old JOIN ${staging(table)} new ON ${same}
            WHERE old.read_at<>new.read_at OR old.copy_json<>new.copy_json COLLATE Latin1_General_BIN2;` : ""}
        ${MIRRORED.has(table.name) ? `DELETE ${table.name};` : `DELETE old FROM ${table.name} old JOIN ${staging(table)} new ON ${same};`}
        ${table.name === "dbo.search_runs" /* A newer save of a search can replace its key. */ ? `DELETE old FROM ${table.name} old JOIN ${staging(table)} new ON old.search_id=new.search_id;` : ""}
        ${identity ? `SET IDENTITY_INSERT ${table.name} ON;` : ""}
        INSERT ${table.name} (${names(table)}) SELECT ${names(table)} FROM ${staging(table)};
        ${identity ? `SET IDENTITY_INSERT ${table.name} OFF;` : ""}
        DROP TABLE ${staging(table)}; COMMIT;`;
}
/** Every row's details, so hiding or showing a picture carries over, but only the pictures that aren't here yet. */
async function readPictures(live: sql.ConnectionPool, local: sql.ConnectionPool, table: Table, { key, bytes }: { key: string; bytes: string }, where: string) {
    const { recordset: here } = await local.request().query<{ sha: string }>(`SELECT [${key}] sha FROM ${table.name}`);
    const { recordset } = await live.request().input("here", sql.NVarChar(sql.MAX), JSON.stringify(here.map(row => row.sha))).query<Row>(`
        SELECT ${selected({ ...table, columns: table.columns.filter(c => c.name !== bytes) })}, CASE WHEN h.sha IS NULL THEN [${bytes}] END [${bytes}]
        FROM ${table.name} t LEFT JOIN (SELECT CONVERT(char(64),value) sha FROM OPENJSON(@here)) h ON h.sha=[${key}] WHERE ${where}`);
    await local.request().query(emptyStaging(table));
    await local.request().query(`ALTER TABLE ${staging(table)} ALTER COLUMN [${bytes}] varbinary(max) NULL`);
    await stage(local, table, recordset);
    await local.request().query(`UPDATE new SET [${bytes}]=old.[${bytes}] FROM ${staging(table)} new JOIN ${table.name} old ON old.[${key}]=new.[${key}] WHERE new.[${bytes}] IS NULL`);
    return recordset.length;
}
async function readAll(live: sql.ConnectionPool, local: sql.ConnectionPool, table: Table, where = "1=1") {
    const pictures = HASHED_PICTURES[table.name];
    if (pictures) return readPictures(live, local, table, pictures, where);
    const { recordset } = await live.request().query<Row>(`SELECT ${selected(table)} FROM ${table.name} t WHERE ${where}${photoRows(table)}`);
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

async function takeTurn(local: sql.ConnectionPool) {
    const { recordset: [lock] } = await local.request().query("DECLARE @got int; EXEC @got=sp_getapplock @Resource='refresh', @LockMode='Exclusive', @LockOwner='Session', @LockTimeout=0; SELECT @got got;");
    if (lock.got < 0) throw Error("Another refresh is running.");
}
// Saving a past search again gives new listings the same places as the old ones, which move here.
const LISTINGS = "dbo.saved_search_copies", REPLACED_LISTINGS = "refresh.replaced_listings";
/** Replacing a past search here must not take its listings along: the live database may no longer have them. */
const keepListings = (local: sql.ConnectionPool) => local.request().batch(`IF OBJECT_ID('dbo.fk_saved_search_copies') IS NOT NULL
        ALTER TABLE ${LISTINGS} DROP CONSTRAINT fk_saved_search_copies;
    IF OBJECT_ID('${REPLACED_LISTINGS}') IS NULL CREATE TABLE ${REPLACED_LISTINGS} (owner_id char(64) NOT NULL, search_id uniqueidentifier NOT NULL,
        position int NOT NULL, seller_key char(64) NOT NULL, read_at datetime2(3) NOT NULL, copy_json nvarchar(max) NOT NULL, replaced_at datetime2(0) NOT NULL DEFAULT SYSUTCDATETIME());`);
/** Where the live database's list of changed rows stands now, or null while it isn't kept. */
const changeVersion = async (live: sql.ConnectionPool) => (await live.request().query<{ version: string | null }>("SELECT CONVERT(varchar(20),CHANGE_TRACKING_CURRENT_VERSION()) version")).recordset[0]!.version;
const finished = (local: sql.ConnectionPool, version: string | null) => local.request().input("version", sql.VarChar(20), version).query("INSERT refresh.runs(version) VALUES(CONVERT(bigint,@version))");

/** Turns on SQL Server change tracking: a list of the keys of changed rows, kept for two weeks. It changes no rows. */
export async function track(live: sql.ConnectionPool, local: sql.ConnectionPool) {
    await live.request().batch(`IF NOT EXISTS (SELECT 1 FROM sys.change_tracking_databases WHERE database_id=DB_ID())
        ALTER DATABASE CURRENT SET CHANGE_TRACKING = ON (CHANGE_RETENTION = 14 DAYS, AUTO_CLEANUP = ON)`);
    for (const { name } of await shared(live, local)) await live.request().batch(`IF NOT EXISTS (SELECT 1 FROM sys.change_tracking_tables WHERE object_id=OBJECT_ID('${name}'))
        ALTER TABLE ${name} ENABLE CHANGE_TRACKING`);
}

/** Copies only the rows changed since the last run. Falls back to a full refresh the first time, after a schema
    update, or when the PC was off longer than the list is kept. Rows deleted from the live database stay here. */
export async function sync(live: sql.ConnectionPool, local: sql.ConnectionPool, files: PrivateFiles, options: Parameters<typeof refresh>[3] = {}) {
    const { recordset: [here] } = await local.request().query<{ version: string | null; layout: number }>(`IF COL_LENGTH('refresh.runs','version') IS NULL SELECT NULL version, 0 layout
        ELSE EXEC('SELECT (SELECT CONVERT(varchar(20),MAX(version)) FROM refresh.runs) version, (SELECT MAX(version) FROM dbo.schema_version) layout')`);
    const { recordset: [there] } = await live.request().query<{ version: string | null; layout: number }>(
        "SELECT CONVERT(varchar(20),CHANGE_TRACKING_CURRENT_VERSION()) version, (SELECT MAX(version) FROM dbo.schema_version) layout");
    if (there!.version === null) throw Error("Run track once first.");
    if (here!.version === there!.version && here!.layout === there!.layout) return { rows: 0, full: false };
    // A restored database starts counting from an earlier point.
    if (here!.version === null || here!.layout !== there!.layout || BigInt(here!.version) > BigInt(there!.version)) return { ...await refresh(live, local, files, options), full: true };
    await takeTurn(local);
    await keepListings(local);
    const tables = await shared(live, local), changed = new Set<string>();
    const { recordset: listed } = await live.request().input("tables", sql.NVarChar(sql.MAX), JSON.stringify(tables.map(t => t.name))).query<{ name: string; oldest: string | null }>(
        "SELECT value name, CONVERT(varchar(20),CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID(value))) oldest FROM OPENJSON(@tables)");
    let rows = 0;
    for (const table of tables) {
        const oldest = listed.find(row => row.name === table.name)?.oldest ?? null, listedHere = oldest !== null && BigInt(oldest) <= BigInt(here!.version);
        const changes = `CHANGETABLE(CHANGES ${table.name},${BigInt(here!.version)})`;
        let where = "1=1";
        if (listedHere) {
            const { recordset: [{ found }] } = await live.request().query(`SELECT CASE WHEN EXISTS (SELECT 1 FROM ${changes} c) THEN 1 ELSE 0 END found`);
            if (!found) continue;
            if (!MIRRORED.has(table.name)) where = `EXISTS (SELECT 1 FROM ${changes} c WHERE ${table.columns.filter(c => c.key).map(c => `c.[${c.name}]=t.[${c.name}]`).join(" AND ")})`;
        }
        changed.add(table.name);
        const count = await readAll(live, local, table, where);
        await local.request().query(save(table));
        if (count) options.log?.(`${table.name}: ${count} rows`);
        rows += count;
    }
    if (changed.has("dbo.history_files")) await loadFiles(local, tables, files);
    if (options.removeClosedSellers && changed.has("dbo.seller_erasure")) await closedSellers(live, local, tables, true);
    await finished(local, there!.version);
    return { rows, full: false };
}

/** Rows here of sellers who closed their eBay account: removed when `remove` is set, else only counted. */
async function closedSellers(live: sql.ConnectionPool, local: sql.ConnectionPool, tables: Table[], remove: boolean) {
    const closed = JSON.stringify((await live.request().query<{ gone: string }>("SELECT fingerprint gone FROM dbo.seller_erasure")).recordset.map(row => row.gone)), counts: Record<string, number> = {};
    const named = tables.filter(({ name, columns }) => !MIRRORED.has(name) && columns.some(c => c.name === "seller_key")).map(table => table.name);
    for (const name of [...named, REPLACED_LISTINGS]) {
        const from = `FROM ${name} WHERE seller_key IN (SELECT CONVERT(char(64),value) FROM OPENJSON(@gone))`;
        const { recordset: [{ rows }] } = await local.request().input("gone", sql.NVarChar(sql.MAX), closed).query(`SELECT COUNT(*) rows ${from}`);
        if (!rows) continue;
        counts[name] = rows;
        if (remove) await local.request().input("gone", sql.NVarChar(sql.MAX), closed).query(`DELETE ${from}`);
    }
    return counts;
}

export async function refresh(live: sql.ConnectionPool, local: sql.ConnectionPool, files: PrivateFiles, { log = () => {}, removeClosedSellers = false }: { log?: (line: string) => void; removeClosedSellers?: boolean } = {}) {
    await takeTurn(local);
    // Read first, so a row that changes during this refresh is copied again by the next sync.
    const changes = await changeVersion(live);
    // Same tables as the live database, even when this checkout is ahead of it.
    const { recordset: [{ version }] } = await live.request().query("SELECT MAX(version) version FROM dbo.schema_version");
    const schema = await loadSchemaFiles();
    if (version > schema.at(-1)!.version) throw Error("The live database is newer than this checkout. Update it first.");
    await applySchema(local, schema.filter(file => file.version <= version));
    for (const name of ["refresh", "work"]) await local.request().batch(`IF SCHEMA_ID('${name}') IS NULL EXEC('CREATE SCHEMA ${name}')`);
    await keepListings(local);
    await local.request().batch(`IF OBJECT_ID('refresh.loaded_files') IS NULL CREATE TABLE refresh.loaded_files (path varchar(120) PRIMARY KEY);
        IF OBJECT_ID('refresh.runs') IS NULL CREATE TABLE refresh.runs (finished_at datetime2(0) NOT NULL DEFAULT SYSUTCDATETIME());
        IF COL_LENGTH('refresh.runs','version') IS NULL ALTER TABLE refresh.runs ADD version bigint NULL;`);
    const tables = await shared(live, local);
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
    const closedSellerRows = await closedSellers(live, local, tables, removeClosedSellers);
    await finished(local, changes);
    return { tables: tables.length, files: loaded, closedSellerRows, removed: removeClosedSellers };
}

const GRADE_KEY = "LOWER(CONVERT(char(64),HASHBYTES('SHA2_256',LOWER(CONVERT(varchar(36),@id))),2))";
/** Every row of one past search or grade, with the note that its owner deleted it. */
const ENTRY: Record<string, string> = {
    "dbo.history_put_away": "owner_id=@owner AND entry_id=@id",
    "dbo.saved_searches": "owner_id=@owner AND search_id=@id",
    "dbo.saved_search_copies": "owner_id=@owner AND search_id=@id",
    "dbo.saved_search_replaced_copies": "owner_id=@owner AND search_id=@id",
    "dbo.photo_grades_saved": "owner_id=@owner AND grade_id=@id",
    "dbo.grade_results": `row_key=${GRADE_KEY} AND JSON_VALUE(payload,'$.owner')=@owner`,
};
/** Each database hashes its own text and pictures, so a difference in capitals or the last byte counts. */
const exactly = ({ name, type }: Column) => /char|binary/.test(type) ? `CONVERT(char(64),HASHBYTES('SHA2_256',[${name}]),2)`
    : /^(date|time)/.test(type) ? `CONVERT(varchar(40),[${name}],126)` : `CONVERT(varchar(50),[${name}])`;
const exact = (table: Table) => table.columns.map(column => `${exactly(column)} [${column.name}]`).join(",");

/** Erases what people deleted more than 30 days ago from the live database, one entry at a time and only when this
    computer has every row of it exactly as it is there. Anything else stays, hidden, and is tried again next time.
    The live rows stay locked from the comparison until they are gone, so none can change in between. */
export async function eraseDeleted(live: sql.ConnectionPool, local: sql.ConnectionPool) {
    const { recordset: due } = await live.request().query<{ owner: string; id: string }>(`IF OBJECT_ID('dbo.history_put_away') IS NOT NULL
        SELECT owner_id owner, entry_id id FROM dbo.history_put_away WHERE state='deleted' AND put_at<DATEADD(day,-30,SYSUTCDATETIME()) ORDER BY put_at`);
    const result = { erased: 0, waiting: 0 };
    if (!due?.length) return result;
    const tables = (await describe(live)).filter(table => table.name in ENTRY);
    if (tables.length !== Object.keys(ENTRY).length) throw Error("A table of past searches or grades is missing.");
    for (const { owner, id } of due) {
        const work = new sql.Transaction(live);
        const ask = (from: Pick<sql.ConnectionPool, "request">) => from.request().input("owner", sql.Char(64), owner).input("id", sql.UniqueIdentifier, id);
        await work.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
        try {
            // The lock every save of a search or grade takes.
            const { recordset: [still] } = await ask(work).query(`SET XACT_ABORT ON; DECLARE @got int;
                EXEC @got=sys.sp_getapplock @Resource='observation_writes', @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=5000;
                IF @got<0 THROW 51001, 'Past searches are busy', 1;
                SELECT 1 deleted FROM dbo.history_put_away WITH (UPDLOCK) WHERE ${ENTRY["dbo.history_put_away"]} AND state='deleted' AND put_at<DATEADD(day,-30,SYSUTCDATETIME())`);
            let here = Boolean(still);
            for (const table of here ? tables : []) {
                const read = async (from: Pick<sql.ConnectionPool, "request">) => (await ask(from).query<Row>(`SELECT ${exact(table)} FROM ${table.name} WHERE ${ENTRY[table.name]}`)).recordset.map(row => JSON.stringify(row));
                const known = new Set(await read(local));
                if (!(here = (await read(work)).every(row => known.has(row)))) break;
            }
            if (here) await ask(work).query(`INSERT dbo.grade_erasure(grade_key) SELECT ${GRADE_KEY} FROM dbo.photo_grades_saved
                    WHERE ${ENTRY["dbo.photo_grades_saved"]} AND NOT EXISTS (SELECT 1 FROM dbo.grade_erasure WHERE grade_key=${GRADE_KEY});
                ${["dbo.saved_search_replaced_copies", "dbo.saved_search_copies", "dbo.saved_searches", "dbo.grade_results", "dbo.photo_grades_saved", "dbo.history_put_away"].map(name => `DELETE ${name} WHERE ${ENTRY[name]};`).join("\n                ")}`);
            await work.commit();
            if (here) result.erased++; else if (still) result.waiting++;
        } catch (error) { await work.rollback().catch(() => {}); throw error; }
    }
    return result;
}

/** What the live site no longer reads, by when it was read or saved and after how many days it may leave:
    the eBay copies of past searches, which it hides after 6 hours, and the record of each check and choice a search made. */
const CLEARED: Record<string, { time: string; days: number }> = {
    "dbo.saved_search_copies": { time: "read_at", days: 1 }, "dbo.saved_search_replaced_copies": { time: "read_at", days: 1 },
    "dbo.listing_verdicts": { time: "recorded_at", days: 7 }, "dbo.search_decisions": { time: "recorded_at", days: 7 },
};
type Cleared = { table: string; old: number; here: number; removed: number; oldest: string | null; newest: string | null; bytes: number };
/** One of those rows leaves the live database only when this computer has that exact row, and only while it is still that exact row there.
    Counts them, and removes them only when `remove` is set. The live database is small, so it goes a page at a time and leaves the rest of a long list for the next run.
    Pass `results` to keep the counts when it stops partway. */
export async function clearOld(live: sql.ConnectionPool, local: sql.ConnectionPool, { remove = false, page = PAGE, results = [] }: { remove?: boolean; page?: number; results?: Cleared[] } = {}) {
    for (const table of (await describe(live)).filter(table => table.name in CLEARED)) {
        const { time, days } = CLEARED[table.name]!, keys = table.columns.filter(c => c.key), long = table.columns.filter(c => c.declared.endsWith("(max)"));
        const is = table.columns.map(c => `${exactly(c)} is_${c.name}`).join(","), same = (row: Row) => JSON.stringify(table.columns.map(c => row[`is_${c.name}`]));
        const result: Cleared = { table: table.name, old: 0, here: 0, removed: 0, oldest: null, newest: null, bytes: 0 };
        results.push(result);
        for (let from = "2000-01-01"; result.removed < 5 * page;) {
            const { recordset: rows } = await live.request().input("from", sql.VarChar(40), from).query<Row>(`DECLARE @at datetime2(3)=@from; SELECT TOP (${page}) WITH TIES ${keys.map(c => `[${c.name}] key_${c.name}`).join(",")}, ${is},
                ${long.map(c => `DATALENGTH([${c.name}])`).join("+")} bytes FROM ${table.name} t WHERE t.${time}>@at AND t.${time}<DATEADD(day,-${days},SYSUTCDATETIME()) ORDER BY t.${time}`);
            if (!rows.length) break;
            const given = `WITH (${keys.map(c => `key_${c.name} ${c.declared}`).join(",")}`, match = keys.map(c => `given.key_${c.name}=t.[${c.name}]`).join(" AND ");
            const known = new Set((await local.request().input("rows", sql.NVarChar(sql.MAX), JSON.stringify(rows.map(row => Object.fromEntries(keys.map(c => [`key_${c.name}`, row[`key_${c.name}`]])))))
                .query<Row>(`SELECT ${is} FROM ${table.name} t JOIN OPENJSON(@rows) ${given}) given ON ${match}`)).recordset.map(same));
            const here = rows.filter(row => known.has(same(row)));
            if (remove && here.length) result.removed += (await live.request().input("rows", sql.NVarChar(sql.MAX), JSON.stringify(here)).query(`DELETE t FROM ${table.name} t JOIN OPENJSON(@rows) ${given},
                ${table.columns.map(c => `is_${c.name} varchar(64)`).join(",")}) given ON ${match} AND ${table.columns.map(c => `ISNULL(given.is_${c.name},'')=ISNULL(${exactly(c)},'')`).join(" AND ")}`)).rowsAffected[0]!;
            result.old += rows.length; result.here += here.length;
            result.bytes += rows.reduce((sum, row) => sum + Number(row.bytes), 0);
            result.oldest ??= String(rows[0]![`is_${time}`]);
            from = result.newest = String(rows.at(-1)![`is_${time}`]);
            await new Promise(resolve => setTimeout(resolve, 200));
        }
    }
    return results;
}

/** BINARY_CHECKSUM stops partway through long text, so that is hashed first. A picture is named by its hash already. */
const contents = (table: Table) => table.columns.filter(c => c.name !== HASHED_PICTURES[table.name]?.bytes)
    .map(c => c.declared.endsWith("(max)") ? `HASHBYTES('SHA2_256',[${c.name}])` : `[${c.name}]`).join(",");

/** Every live row must be here with the same contents. Growing tables compare the live rows older than an hour. */
export async function check(live: sql.ConnectionPool, local: sql.ConnectionPool) {
    const before = new Date(Date.now() - OVERLAP_MS).toISOString().slice(0, -1), results = [];
    for (const table of await shared(live, local)) {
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
    for (const table of await shared(live, local)) {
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
    if (!command) throw Error('Say sync, refresh, behind, check, or a query such as "SELECT COUNT(*) FROM dbo.search_runs".');
    const local = await localPool().connect();
    try {
        if (command === "refresh" || command === "check" || command === "behind" || command === "track" || command === "sync" || command === "old") {
            const settings = dbSettings();
            if (!settings) throw Error("Set POKESCOUT_SQL_SERVER first.");
            const live = await getPool(settings);
            const options = { log: console.log, removeClosedSellers: process.env.POKESCOUT_LOCAL_DELETIONS === "true" };
            if (command === "refresh") console.log("Up to date.", await refresh(live, local, privateFiles("history"), options));
            else if (command === "sync") {
                console.log("Up to date.", await sync(live, local, privateFiles("history"), options));
                // The copy itself is done, so trouble here only waits for the next run.
                const { erased, waiting } = await eraseDeleted(live, local).catch(error => { console.log(`Deleted cards stay for now: ${error.message}`); return { erased: 0, waiting: 0 }; });
                if (erased || waiting) console.log(`Deleted over 30 days ago: ${erased} erased from the live database, ${waiting} kept there because this copy differs.`);
                if (process.env.POKESCOUT_CLEAR_OLD === "true") {
                    const cleared: Cleared[] = [];
                    await clearOld(live, local, { remove: true, results: cleared }).catch(error => console.log(`Old rows stay for now: ${error.message}`));
                    for (const { table, old, removed } of cleared) if (old) console.log(`Old rows in ${table}: ${removed} removed from the live database, ${old - removed} kept there because this copy differs.`);
                }
            }
            else if (command === "old") console.table(await clearOld(live, local));
            else if (command === "track") { await track(live, local); console.log("The live database now lists its changed rows."); }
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
