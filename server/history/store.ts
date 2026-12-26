import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import sql from "mssql";
import { LISTINGS_SHOWN_MS, type HistoryEntry, type HistoryKind, type PastSearch, type PastSearchDetails } from "../../shared/history.ts";
import { dbSettings } from "../db/config.ts";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { withFileLease } from "../lib/file-lease.ts";
import { DATA_DIR } from "../lib/paths.ts";
import { trackSharedWork } from "../lib/shared-work.ts";
import { historyDatabase, ownerKey, putAway } from "./put-away.ts";
import { restore, type SavedCopy, type SavedSearch } from "./record.ts";

// Each person's past searches: in the app's database, or in one file per person where there is none.

const pack = promisify(gzip), unpack = promisify(gunzip);
const DIRECTORY = path.join(DATA_DIR, "past-searches");
export const PAGE = 60;
export interface HistoryQuery { kind?: Exclude<HistoryKind, "grade">; text?: string; before?: string; limit?: number; /** Only these. */ only?: readonly string[]; /** All but these. */ skip?: readonly string[] }

const words = (text = "") => text.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
const searchText = ({ name, detail }: HistoryEntry) => `${name} ${detail}`.toLowerCase().slice(0, 400);
/** Every word must appear in the card's line. */
export const matches = (entry: HistoryEntry, text?: string) => { const line = searchText(entry); return words(text).every(word => line.includes(word)); };
const like = (word: string) => `%${word.replace(/[\\%_[]/g, "\\$&")}%`;

// The same lock a seller purge takes, so a copy can't be saved behind a purge that is already running.
const LOCK = `SET XACT_ABORT ON; BEGIN TRANSACTION;
    DECLARE @status int;
    EXEC @status = sys.sp_getapplock @Resource='observation_writes', @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=5000;
    IF @status < 0 THROW 51001, 'Search history busy', 1;`;

export function pastSearches(directory = DIRECTORY, settings = dbSettings(), connect = historyDatabase, now = Date.now, marks: Pick<ReturnType<typeof putAway>, "clear"> = putAway(path.join(directory, "put-away"), settings, connect, now)) {
    const keyed = async (key: string) => (await connect(settings!)).request().input("owner", sql.Char(64), key);
    const request = (owner: string) => keyed(ownerKey(owner));
    const file = (owner: string) => path.join(directory, ownerKey(owner) + ".json");
    async function local(name: string): Promise<SavedSearch[]> {
        try { return JSON.parse(await fs.readFile(name, "utf8")); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    }
    const update = (name: string, change: (rows: SavedSearch[]) => SavedSearch[]) => withFileLease(name,
        async () => writeJsonAtomic(name, change(await local(name))), { timeoutError: () => new Error("Search history is busy") });

    /** Files only. */
    async function dropCopies(gone: (copy: SavedCopy) => boolean): Promise<void> {
        const names = await fs.readdir(directory).catch(error => { if ((error as NodeJS.ErrnoException).code === "ENOENT") return [] as string[]; throw error; });
        for (const name of names.filter(name => /^[0-9a-f]{64}\.json$/.test(name))) {
            const file = path.join(directory, name);
            if (!(await local(file)).some(row => [...row.copies, ...row.replaced ?? []].some(gone))) continue;
            await update(file, rows => rows.map(row => ({ ...row, copies: row.copies.filter(copy => !gone(copy)),
                ...(row.replaced && { replaced: row.replaced.filter(copy => !gone(copy)) }) })));
        }
    }

    /** The result with only the copies that may still be shown. Older ones stay saved: nothing here is deleted for its age. */
    const opened = (entry: HistoryEntry, search: PastSearch, copies: readonly { readAt: string; copy: SavedCopy["copy"] }[]): PastSearchDetails => {
        const current = (at: string) => now() - Date.parse(at) < LISTINGS_SHOWN_MS, shown = copies.filter(({ readAt }) => current(readAt));
        return { entry, search: restore(search, shown.map(({ copy }) => copy)),
            listingsExpired: (search.kind === "find" || search.kind === "flip") && (shown.length < copies.length || !current(entry.at)) };
    };

    async function store(owner: string, row: SavedSearch): Promise<void> {
        const { entry, search, copies } = row;
        if (!settings) return update(file(owner), rows => {
            const old = rows.find(other => other.entry.id === entry.id), current = new Set(copies.map(copy => JSON.stringify(copy)));
            const replaced = old ? [...old.replaced ?? [], ...old.copies.filter(copy => !current.has(JSON.stringify(copy)))] : [];
            return [{ ...row, ...(replaced.length && { replaced }) }, ...rows.filter(other => other !== old)];
        });
        await (await request(owner)).input("id", sql.UniqueIdentifier, entry.id).input("kind", sql.VarChar(8), entry.kind).input("at", sql.DateTime2(3), new Date(entry.at))
            .input("text", sql.NVarChar(400), searchText(entry)).input("entry", sql.NVarChar(sql.MAX), JSON.stringify(entry))
            .input("result", sql.VarBinary(sql.MAX), await pack(JSON.stringify(search))).input("copies", sql.NVarChar(sql.MAX), JSON.stringify(copies))
            .query(`${LOCK}
                WITH incoming AS (SELECT c.seller,c.readAt,c.copy FROM OPENJSON(@copies) j
                    CROSS APPLY OPENJSON(j.value) WITH(seller char(64) '$.seller', readAt datetime2(3) '$.readAt', copy nvarchar(max) '$.copy' AS JSON) c)
                INSERT dbo.saved_search_replaced_copies(owner_id,search_id,position,seller_key,read_at,copy_json)
                    SELECT o.owner_id,o.search_id,o.position,o.seller_key,o.read_at,o.copy_json FROM dbo.saved_search_copies o
                    WHERE o.owner_id=@owner AND o.search_id=@id
                    AND NOT EXISTS(SELECT 1 FROM incoming i WHERE i.seller=o.seller_key AND i.readAt=o.read_at AND i.copy=o.copy_json);
                DELETE FROM dbo.saved_searches WHERE owner_id=@owner AND search_id=@id;
                INSERT dbo.saved_searches(owner_id,search_id,kind,searched_at,search_text,entry_json,result_gz) VALUES(@owner,@id,@kind,@at,@text,@entry,@result);
                INSERT dbo.saved_search_copies(owner_id,search_id,position,seller_key,read_at,copy_json)
                    SELECT @owner,@id,CONVERT(int,j.[key]),c.seller,c.readAt,c.copy FROM OPENJSON(@copies) j
                    CROSS APPLY OPENJSON(j.value) WITH(seller char(64) '$.seller', readAt datetime2(3) '$.readAt', copy nvarchar(max) '$.copy' AS JSON) c
                    WHERE NOT EXISTS(SELECT 1 FROM dbo.seller_erasure e WHERE e.fingerprint=c.seller);
                COMMIT;`);
    }

    return {
        /** Saving the same search again shows the newest result. The eBay copies it replaces are kept aside, never dropped.
         * Looking an archived or deleted one up again brings it back to the list. */
        async save(owner: string, row: SavedSearch): Promise<void> {
            await store(owner, row);
            await marks.clear(ownerKey(owner), [row.entry.id]);
        },
        /** Newest first. */
        async list(owner: string, { kind, text, before, limit = PAGE, only, skip = [] }: HistoryQuery = {}): Promise<HistoryEntry[]> {
            if (only && !only.length) return [];
            if (!settings) return (await local(file(owner))).map(row => row.entry)
                .filter(entry => (!only || only.includes(entry.id)) && !skip.includes(entry.id) && (!kind || entry.kind === kind) && (!before || entry.at < before) && matches(entry, text))
                .sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
            const query = (await request(owner)).input("limit", sql.Int, limit);
            if (kind) query.input("kind", sql.VarChar(8), kind);
            if (before) query.input("before", sql.DateTime2(3), new Date(before));
            if (only) query.input("only", sql.NVarChar(sql.MAX), JSON.stringify(only));
            if (skip.length) query.input("skip", sql.NVarChar(sql.MAX), JSON.stringify(skip));
            const listed = (name: string) => `(SELECT CONVERT(uniqueidentifier,value) FROM OPENJSON(@${name}))`;
            const wanted = words(text).map((word, index) => { query.input(`w${index}`, sql.NVarChar(420), like(word)); return ` AND search_text LIKE @w${index} ESCAPE '\\'`; });
            const rows = await query.query<{ entry_json: string }>(`SELECT TOP (@limit) entry_json FROM dbo.saved_searches WHERE owner_id=@owner${kind ? " AND kind=@kind" : ""}${before ? " AND searched_at<@before" : ""}${only ? ` AND search_id IN ${listed("only")}` : ""}${skip.length ? ` AND search_id NOT IN ${listed("skip")}` : ""}${wanted.join("")} ORDER BY searched_at DESC`);
            return rows.recordset.map(row => JSON.parse(row.entry_json));
        },
        async get(owner: string, id: string): Promise<PastSearchDetails | null> {
            if (!settings) {
                const row = (await local(file(owner))).find(({ entry }) => entry.id === id);
                return row ? opened(row.entry, row.search, row.copies) : null;
            }
            const answer = await (await request(owner)).input("id", sql.UniqueIdentifier, id).query(`
                SELECT entry_json, result_gz FROM dbo.saved_searches WHERE owner_id=@owner AND search_id=@id;
                SELECT read_at, copy_json FROM dbo.saved_search_copies WHERE owner_id=@owner AND search_id=@id ORDER BY position;`);
            const [saved, copies] = answer.recordsets as unknown as [{ entry_json: string; result_gz: Buffer }[], { read_at: Date; copy_json: string }[]];
            if (!saved[0]) return null;
            const search: PastSearch = JSON.parse((await unpack(saved[0].result_gz)).toString("utf8"));
            return opened(JSON.parse(saved[0].entry_json), search, copies.map(row => ({ readAt: row.read_at.toISOString(), copy: JSON.parse(row.copy_json) as SavedCopy["copy"] })));
        },
        /** For good. `key` is the owner's key. */
        async erase(key: string, ids: readonly string[]): Promise<void> {
            if (!settings) return update(path.join(directory, key + ".json"), rows => rows.filter(({ entry }) => !ids.includes(entry.id)));
            await (await keyed(key)).input("ids", sql.NVarChar(sql.MAX), JSON.stringify(ids))
                .query(`${LOCK}
                    DELETE FROM dbo.saved_search_replaced_copies WHERE owner_id=@owner AND search_id IN (SELECT CONVERT(uniqueidentifier,value) FROM OPENJSON(@ids));
                    DELETE FROM dbo.saved_searches WHERE owner_id=@owner AND search_id IN (SELECT CONVERT(uniqueidentifier,value) FROM OPENJSON(@ids));
                    COMMIT;`);
        },
        /** Files only: the database's copies go with the rest of a seller's rows (db/observations.ts). */
        async purgeSellers(keys: readonly string[]): Promise<void> {
            if (!keys.length) return;
            const gone = new Set(keys);
            await dropCopies(({ seller }) => gone.has(seller));
        },
    };
}
export type PastSearches = ReturnType<typeof pastSearches>;

/** Saves in the background: a history that can't be written never costs anyone their result. */
export function remember(store: Pick<PastSearches, "save">, owner: string | null | undefined, record: () => SavedSearch | null): Promise<void> {
    return trackSharedWork((async () => {
        const row = owner ? record() : null;
        if (row) await store.save(owner!, row);
    })().catch(error => { console.error("A search could not be added to history:", error instanceof Error ? error.message : error); }));
}
