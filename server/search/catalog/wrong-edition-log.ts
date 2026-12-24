import { createHash } from "node:crypto";
import sql from "mssql";
import { dbSettings } from "../../db/config.ts";
import { startDatabase } from "../../db/index.ts";
import { getPool } from "../../db/pool.ts";
import path from "node:path";
import { DATA_DIR } from "../../lib/paths.ts";
import { writeJsonAtomic } from "../../lib/atomic-json.ts";
import { readDataFile } from "../../storage/data-file.ts";
import { sqlDocument, withDocumentLock } from "../../storage/documents.ts";
import type { PhotoEdition } from "../../../shared/catalog-photo.ts";

// Every time a catalog stock photo turns out to show another edition than the printing it was
// fetched for (or its edition can't be read), it is logged here: one row per photo and wanted
// edition, counted each time it happens. This is the work list for our own photo table, which
// will replace the catalog's photo for these printings. Hosted, it lives in Azure SQL like the
// other data documents; locally it is a JSON file in the data folder.

export interface WrongEditionRow {
    url: string;
    name: string;
    set: string;
    number: string;
    catalogId?: string;
    tcgplayerId?: string;
    /** The printing the photo was wanted for. */
    wanted: PhotoEdition;
    /** What the photo shows: another edition, or "unknown" when its printed marks can't be read. */
    shows: PhotoEdition | "unknown";
    /** Where it was seen. */
    where: "find" | "check-value" | "movers";
    count: number;
    firstSeen: string;
    lastSeen: string;
}
export interface WrongEditionLog { version: 1; rows: Record<string, WrongEditionRow> }
export type WrongEdition = Omit<WrongEditionRow, "count" | "firstSeen" | "lastSeen">;
export type LogWrongEdition = (entry: WrongEdition) => Promise<void>;

/** The most rows kept; the least recently seen go first. */
export const MAX_ROWS = 5000;

const rowKey = (entry: WrongEdition) => `${entry.url}|${entry.wanted}`;

export function addWrongEdition(log: WrongEditionLog, entry: WrongEdition, now: Date): WrongEditionLog {
    const key = rowKey(entry), at = now.toISOString(), seen = log.rows[key];
    const rows = { ...log.rows, [key]: { ...entry, count: (seen?.count ?? 0) + 1, firstSeen: seen?.firstSeen ?? at, lastSeen: at } };
    const keys = Object.keys(rows);
    if (keys.length > MAX_ROWS) for (const old of keys.sort((a, b) => rows[a]!.lastSeen.localeCompare(rows[b]!.lastSeen)).slice(0, keys.length - MAX_ROWS)) delete rows[old];
    return { version: 1, rows };
}

export function createWrongEditionLog(file = path.join(DATA_DIR, "catalog-photos", "wrong-edition.json"), now = () => new Date()) {
    const load = async (): Promise<WrongEditionLog> => {
        try {
            const saved = JSON.parse(await readDataFile(file, "utf8")) as WrongEditionLog;
            return saved?.version === 1 && saved.rows && typeof saved.rows === "object" ? saved : { version: 1, rows: {} };
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return { version: 1, rows: {} };
            throw error;
        }
    };
    // One write at a time in this process; the SQL lock covers other replicas.
    let queue: Promise<void> = Promise.resolve();
    const record: LogWrongEdition = entry => {
        const write = async () => { await writeJsonAtomic(file, addWrongEdition(await load(), entry, now())); };
        queue = queue.then(() => sqlDocument(file) ? withDocumentLock(file, write) : write()).catch(error =>
            console.warn(`Wrong-edition photo log could not be saved: ${error instanceof Error ? error.message : String(error)}`));
        return queue;
    };
    return { load, record };
}

const live = createWrongEditionLog();
// The app's hosted SQL pool is independent of the legacy file/document backend.
// Count under a serializable key lock so overlapping replicas cannot lose a sighting.
export const logWrongEdition: LogWrongEdition = async entry => {
    if (!process.env.CONTAINER_APP_NAME) return live.record(entry);
    try {
        const settings = dbSettings();
        if (!settings || !await startDatabase()) throw new Error("SQL unavailable");
        await (await getPool(settings)).request()
            .input("key", sql.Char(64), createHash("sha256").update(rowKey(entry)).digest("hex"))
            .input("detail", sql.NVarChar(sql.MAX), JSON.stringify(entry))
            .input("limit", sql.Int, MAX_ROWS)
            .query(`SET XACT_ABORT ON;
                BEGIN TRANSACTION;
                UPDATE dbo.catalog_photo_mismatches WITH (UPDLOCK, HOLDLOCK)
                    SET seen_count=seen_count+1, last_seen=SYSUTCDATETIME(), detail_json=@detail WHERE photo_key=@key;
                IF @@ROWCOUNT=0
                    INSERT dbo.catalog_photo_mismatches(photo_key,detail_json,seen_count) VALUES(@key,@detail,1);
                COMMIT;
                DELETE FROM dbo.catalog_photo_mismatches WHERE photo_key IN (
                    SELECT photo_key FROM dbo.catalog_photo_mismatches ORDER BY last_seen DESC,photo_key OFFSET @limit ROWS
                );`);
    } catch {
        console.warn("Catalog edition SQL log unavailable. Recording the mismatch in the durable file log.");
        await live.record(entry);
    }
};
