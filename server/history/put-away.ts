import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sql from "mssql";
import type { PutAway } from "../../shared/history.ts";
import { dbSettings } from "../db/config.ts";
import { startDatabase } from "../db/index.ts";
import { getPool } from "../db/pool.ts";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { withFileLease } from "../lib/file-lease.ts";
import { DATA_DIR } from "../lib/paths.ts";

// Which past searches and grades each person archived or deleted, in Recent cards and in My grades alike. Deleting only hides one, so Undo always works.
// The copy to our own computer erases it after 30 days, once every row of it is there (eraseDeleted in scripts/local-database.ts). Nothing here can.

export const ownerKey = (id: string) => createHash("sha256").update(id).digest("hex");
/** Beside the past searches, where there is no database. */
const DIRECTORY = path.join(DATA_DIR, "past-searches", "put-away");

export async function historyDatabase(settings: NonNullable<ReturnType<typeof dbSettings>>): Promise<sql.ConnectionPool> {
    if (!await startDatabase()) throw new Error("Search history is offline");
    return getPool(settings);
}
type Marks = Record<string, { state: PutAway; at: string }>;

export function putAway(directory = DIRECTORY, settings = dbSettings(), connect = historyDatabase, now = Date.now) {
    const request = async () => (await connect(settings!)).request();
    const file = (key: string) => path.join(directory, key + ".json");
    async function local(key: string): Promise<Marks> {
        try { return JSON.parse(await fs.readFile(file(key), "utf8")); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
    }
    const update = (key: string, change: (marks: Marks) => void) => withFileLease(file(key), async () => {
        const marks = await local(key);
        change(marks);
        await writeJsonAtomic(file(key), marks);
    }, { timeoutError: () => new Error("Search history is busy") });

    async function clear(key: string, ids: readonly string[]): Promise<void> {
        if (!settings) {
            const marks = await local(key);
            return ids.some(id => marks[id]) ? update(key, marks => { for (const id of ids) delete marks[id]; }) : undefined;
        }
        await (await request()).input("owner", sql.Char(64), key).input("ids", sql.NVarChar(sql.MAX), JSON.stringify(ids))
            .query("DELETE FROM dbo.history_put_away WHERE owner_id=@owner AND entry_id IN (SELECT CONVERT(uniqueidentifier,value) FROM OPENJSON(@ids))");
    }

    return {
        /** What a person put away, by id. */
        async of(owner: string): Promise<Map<string, PutAway>> {
            const key = ownerKey(owner);
            if (!settings) return new Map(Object.entries(await local(key)).map(([id, { state }]) => [id, state]));
            const rows = await (await request()).input("owner", sql.Char(64), key)
                .query<{ entry_id: string; state: PutAway }>("SELECT entry_id, state FROM dbo.history_put_away WHERE owner_id=@owner");
            return new Map(rows.recordset.map(row => [row.entry_id.toLowerCase(), row.state]));
        },
        /** Null puts them back in the list. */
        async put(owner: string, ids: readonly string[], state: PutAway | null): Promise<void> {
            const key = ownerKey(owner), at = new Date(now());
            if (!state) return clear(key, ids);
            if (!settings) return update(key, marks => { for (const id of ids) marks[id] = { state, at: at.toISOString() }; });
            await (await request()).input("owner", sql.Char(64), key).input("ids", sql.NVarChar(sql.MAX), JSON.stringify([...new Set(ids)]))
                .input("state", sql.VarChar(8), state).input("at", sql.DateTime2(3), at)
                .query(`MERGE dbo.history_put_away WITH (HOLDLOCK) old
                    USING (SELECT CONVERT(uniqueidentifier,value) id FROM OPENJSON(@ids)) new ON old.owner_id=@owner AND old.entry_id=new.id
                    WHEN MATCHED THEN UPDATE SET state=@state, put_at=@at
                    WHEN NOT MATCHED THEN INSERT(owner_id,entry_id,state,put_at) VALUES(@owner,new.id,@state,@at);`);
        },
        clear,
    };
}
export type PutAwayStore = ReturnType<typeof putAway>;
