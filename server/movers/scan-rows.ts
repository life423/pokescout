import fs from "node:fs/promises";
import path from "node:path";
import sql from "mssql";
import { dbSettings } from "../db/config.ts";
import { startDatabase } from "../db/index.ts";
import { getPool } from "../db/pool.ts";
import { DATA_DIR } from "../lib/paths.ts";
import { ARCHIVE_COLUMNS, packDay, unpackDay, type ArchiveDay } from "./archive.ts";
import { createHistoryStore, type HistoryStore, type PriceHistory } from "./history.ts";

// Keeps each day's full scan in the database too, where the local copy of the database picks it up. Each call saves
// every day the database doesn't have yet, so one that failed is saved the next time.

async function database() {
    const settings = dbSettings();
    if (!settings) return null;
    if (!await startDatabase()) throw new Error("The database is offline.");
    return getPool(settings);
}

/** The Near Mint prices the 31-day price line has for a day. Nothing else about that day is known. */
export function dayFromHistory({ days, prices }: PriceHistory, day: string): ArchiveDay {
    const at = days.indexOf(day);
    return { version: 1, day, columns: ARCHIVE_COLUMNS, rows: Object.entries(prices).flatMap(([key, list]): ArchiveDay["rows"] => {
        const price = list[at], split = key.indexOf("|");
        return typeof price === "number" ? [[key.slice(0, split), key.slice(split + 1), "Near Mint", price, null, null, null, null, null, null]] : [];
    }) };
}

/** Saves the days that are missing, and `scanned` again if it was already there. Returns the days it saved. */
export async function saveScanRows({ scanned, directory = path.join(DATA_DIR, "movers", "days"), history = createHistoryStore(), connect = database }:
    { scanned?: string; directory?: string; history?: HistoryStore; connect?: () => Promise<sql.ConnectionPool | null> } = {}): Promise<string[]> {
    const pool = await connect();
    if (!pool) return [];
    const { recordset } = await pool.request().query<{ day: string; source: string }>("SELECT CONVERT(char(10),day,23) day, source FROM dbo.movers_scans");
    const saved = new Map(recordset.map(row => [row.day, row.source])), done: string[] = [];
    // A full scan replaces that day's price line, never the other way round.
    const save = async (source: "scan" | "price-history", { day, rows }: ArchiveDay, packed: Buffer) => {
        await pool.request().input("day", sql.VarChar(10), day).input("source", sql.VarChar(16), source).input("rows", sql.Int, rows.length).input("scan", sql.VarBinary(sql.MAX), packed)
            .query(`MERGE dbo.movers_scans WITH (HOLDLOCK) old USING (SELECT CONVERT(date,@day) day) new ON old.day=new.day
                WHEN MATCHED AND @source='scan' THEN UPDATE SET source=@source, row_count=@rows, scan_gz=@scan, recorded_at=SYSUTCDATETIME()
                WHEN NOT MATCHED THEN INSERT (day,source,row_count,scan_gz) VALUES(new.day,@source,@rows,@scan);`);
        saved.set(day, source);
        done.push(day);
    };
    const files = await fs.readdir(directory).catch(error => { if ((error as NodeJS.ErrnoException).code === "ENOENT") return [] as string[]; throw error; });
    for (const file of files.sort()) {
        const day = /^(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(file)?.[1];
        if (!day || saved.get(day) === "scan" && day !== scanned) continue;
        const packed = await fs.readFile(path.join(directory, file));
        // One damaged file must not keep the other days out.
        const body = await unpackDay(packed).catch(() => null);
        if (body?.day === day && body.rows.length) await save("scan", body, packed);
        else console.error("movers-scans: unreadable file", { day });
    }
    const line = await history.load();
    for (const day of line.days) {
        if (saved.has(day)) continue;
        const body = dayFromHistory(line, day);
        if (body.rows.length) await save("price-history", body, await packDay(body));
    }
    return done;
}

/** The same, for callers that must carry on whatever happens. */
export async function keepScanRows(scanned?: string, save = saveScanRows): Promise<void> {
    try {
        const days = await save({ scanned });
        if (days.length) console.info("movers-scans", JSON.stringify({ saved: days }));
    } catch (error) { console.error("movers-scans failed", { error: error instanceof Error ? error.message : "unknown" }); }
}
