import "dotenv/config";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { finished } from "node:stream/promises";
import sql from "mssql";
import { dbSettings } from "../server/db/config.ts";
import { HISTORY_DAYS, historyLines, type HistoryTable } from "../server/db/history.ts";
import { closePool, getPool } from "../server/db/pool.ts";
import { privateFiles } from "../server/storage/private-files.ts";

// Reads older search history back out of private storage as one plain JSON-lines file.
//   npm run history                                          lists what is stored
//   npm run history -- listing_verdicts C:\some\folder 2026-12-01 2026-12-31
const day = (value: string | undefined, fallback: string) => {
    if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw Error("Write dates like 2026-12-31.");
    return value ?? fallback;
};
async function main([table, folder, from, to]: string[]) {
    const settings = dbSettings();
    if (!settings) throw Error("Set POKESCOUT_SQL_SERVER first.");
    const pool = await getPool(settings);
    if (!table) {
        console.table((await pool.request().query(`SELECT table_name, COUNT(*) files, SUM(rows_count) records, CONVERT(varchar(10),MIN(day),23) first_day, CONVERT(varchar(10),MAX(day),23) last_day
            FROM dbo.history_files WHERE ready=1 GROUP BY table_name`)).recordset);
        return;
    }
    if (!Object.hasOwn(HISTORY_DAYS, table) || !folder) throw Error(`Give one of ${Object.keys(HISTORY_DAYS).join(", ")} and a folder.`);
    const { recordset } = await pool.request().input("table", sql.VarChar(40), table as HistoryTable).input("from", sql.VarChar(10), day(from, "2000-01-01")).input("to", sql.VarChar(10), day(to, "2999-12-31"))
        .query<{ path: string }>("SELECT path FROM dbo.history_files WHERE ready=1 AND table_name=@table AND day BETWEEN @from AND @to ORDER BY day, saved_at");
    await mkdir(folder, { recursive: true });
    const file = path.join(folder, `${table}.ndjson`), out = createWriteStream(file, { flags: "wx" });
    const files = privateFiles("history");
    let records = 0;
    for (const { path: stored } of recordset) {
        const found = await files.get(stored);
        if (!found) throw Error(`Missing history file ${stored}.`);
        for (const line of await historyLines(found.bytes)) { out.write(`${line}\n`); records++; }
    }
    out.end();
    await finished(out);
    console.log(`${records} records saved to ${file}`);
}
main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; }).finally(closePool);
