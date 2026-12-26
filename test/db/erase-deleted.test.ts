import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import sql from "mssql";
import { eraseDeleted, refresh, sync, track } from "../../scripts/local-database.ts";
import { applySchema } from "../../server/db/migrate.ts";

// Needs a practice SQL Server on this computer, never a real one:
//   docker run -e ACCEPT_EULA=Y -e MSSQL_SA_PASSWORD=<password> -p 127.0.0.1:11433:1433 mcr.microsoft.com/mssql/server:2022-latest
//   POKESCOUT_PRACTICE_SQL=<password> node --import tsx --test test/db/erase-deleted.test.ts
const password = process.env.POKESCOUT_PRACTICE_SQL;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const me = hash("me"), other = hash("other"), files = { get: async () => null } as never;
const open = (database: string, max = 4) => new sql.ConnectionPool({ server: "127.0.0.1", port: 11433, user: "sa", password, database, pool: { min: 1, max }, options: { trustServerCertificate: true } }).connect();

test("what a person deleted leaves the live database only once this computer has every row of it", { skip: !password && "needs a practice SQL Server" }, async () => {
    const master = await open("master");
    for (const name of ["practice_live", "practice_copy"]) await master.request().batch(`IF DB_ID('${name}') IS NOT NULL BEGIN ALTER DATABASE ${name} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${name}; END; CREATE DATABASE ${name}`);
    await master.request().batch("ALTER DATABASE practice_live SET READ_COMMITTED_SNAPSHOT ON");
    const live = await open("practice_live"), copy = await open("practice_copy", 1);
    try {
        await applySchema(live);
        const run = (pool: sql.ConnectionPool, text: string) => pool.request().query(text);
        const search = (owner: string, n: number) => run(live, `
            INSERT dbo.saved_searches VALUES('${owner}','${uuid(n)}','flip','2026-11-01T10:00:00.123','eevee','{"name":"Eevee"}',0x1F8B0${n % 10});
            INSERT dbo.saved_search_copies VALUES('${owner}','${uuid(n)}',0,'${hash("alice")}','2026-11-01T10:00:00','{"t":"Copy A"}'),('${owner}','${uuid(n)}',1,'${hash("bob")}','2026-11-01T10:00:00','{"t":"Copy B"}');
            INSERT dbo.saved_search_replaced_copies(owner_id,search_id,position,seller_key,read_at,copy_json) VALUES('${owner}','${uuid(n)}',0,'${hash("alice")}','2026-10-31T10:00:00','{"t":"Old"}');`);
        const grade = (n: number) => run(live, `INSERT dbo.photo_grades_saved VALUES('${me}','${uuid(n)}','2026-11-01T10:00:00',N'My Mew',N'a note','{"psa":8}',0xFFD8FF01);
            INSERT dbo.grade_results(row_key,payload) VALUES('${hash(uuid(n))}','{"owner":"${me}","psa":8}');`);
        const mark = (n: number, state: string, days: number) => run(live, `INSERT dbo.history_put_away VALUES('${me}','${uuid(n)}','${state}',DATEADD(day,-${days},SYSUTCDATETIME()))`);
        const TABLES = ["saved_searches", "saved_search_copies", "saved_search_replaced_copies", "photo_grades_saved", "grade_results", "history_put_away"];
        const counts = async (pool: sql.ConnectionPool) => Object.values((await run(pool, `SELECT ${TABLES.map(name => `(SELECT COUNT(*) FROM dbo.${name}) ${name}`).join(",")}`)).recordset[0]) as number[];

        for (const n of [1, 2, 3, 4]) await search(me, n);
        await search(other, 1);
        for (const n of [11, 12]) await grade(n);
        await mark(1, "deleted", 31); await mark(2, "deleted", 29); await mark(3, "archived", 90); await mark(11, "deleted", 31);

        // Nothing is on this computer yet.
        await applySchema(copy);
        const before = await counts(live);
        assert.deepEqual(await eraseDeleted(live, copy), { erased: 0, waiting: 2 });
        assert.deepEqual(await counts(live), before);

        await track(live, copy);
        assert.equal((await sync(live, copy, files)).full, true);
        const all = await counts(copy);
        assert.deepEqual(all, before);

        // Any row missing or different here keeps the whole entry there, down to a capital letter, a last byte or a thousandth of a second.
        const spoiled: [string, string][] = [
            [`DELETE dbo.saved_search_copies WHERE owner_id='${me}' AND search_id='${uuid(1)}' AND position=1`, "saved_search_copies"],
            [`UPDATE dbo.saved_search_copies SET copy_json='{"t":"copy b"}' WHERE owner_id='${me}' AND search_id='${uuid(1)}' AND position=1`, "saved_search_copies"],
            [`DELETE dbo.saved_search_replaced_copies WHERE owner_id='${me}' AND search_id='${uuid(1)}'`, "saved_search_replaced_copies"],
            [`UPDATE dbo.saved_searches SET result_gz=0x1F8B0100 WHERE owner_id='${me}' AND search_id='${uuid(1)}'`, "saved_searches"],
            [`UPDATE dbo.saved_searches SET searched_at='2026-11-01T10:00:00.124' WHERE owner_id='${me}' AND search_id='${uuid(1)}'`, "saved_searches"],
            [`DELETE dbo.history_put_away WHERE entry_id='${uuid(1)}'`, "history_put_away"],
            [`UPDATE dbo.photo_grades_saved SET thumbnail=NULL WHERE grade_id='${uuid(11)}'`, "photo_grades_saved"],
            [`UPDATE dbo.photo_grades_saved SET title=N'my mew' WHERE grade_id='${uuid(11)}'`, "photo_grades_saved"],
            [`DELETE dbo.grade_results WHERE row_key='${hash(uuid(11))}'`, "grade_results"],
        ];
        await run(live, `UPDATE dbo.history_put_away SET put_at=DATEADD(day,-1,put_at) WHERE entry_id IN ('${uuid(1)}','${uuid(11)}')`);
        await sync(live, copy, files);
        for (const [change, table] of spoiled) {
            await run(copy, `DROP TABLE IF EXISTS work.kept; SELECT * INTO work.kept FROM dbo.${table}`);
            // Hold the other entry back, so only the spoiled one is on trial.
            const held = table === "photo_grades_saved" || table === "grade_results" ? uuid(1) : uuid(11);
            await run(live, `UPDATE dbo.history_put_away SET state='archived' WHERE entry_id='${held}'`);
            await run(copy, change);
            assert.deepEqual(await eraseDeleted(live, copy), { erased: 0, waiting: 1 }, change);
            assert.deepEqual(await counts(live), before, change);
            const columns = (await run(copy, `SELECT STRING_AGG(CONCAT('[',name,']'),',') list FROM sys.columns WHERE object_id=OBJECT_ID('dbo.${table}')`)).recordset[0].list;
            const identity = table === "saved_search_replaced_copies";
            await run(copy, `DELETE dbo.${table}; ${identity ? `SET IDENTITY_INSERT dbo.${table} ON;` : ""} INSERT dbo.${table}(${columns}) SELECT ${columns} FROM work.kept; ${identity ? `SET IDENTITY_INSERT dbo.${table} OFF;` : ""}`);
            await run(live, `UPDATE dbo.history_put_away SET state='deleted' WHERE entry_id='${held}'`);
        }

        // A change on the live side that hasn't been copied yet, such as a closer look at a grade.
        await run(live, `UPDATE dbo.photo_grades_saved SET result_json='{"psa":9}' WHERE grade_id='${uuid(11)}'; UPDATE dbo.saved_searches SET entry_json='{"name":"Eevee!"}' WHERE owner_id='${me}' AND search_id='${uuid(1)}'`);
        assert.deepEqual(await eraseDeleted(live, copy), { erased: 0, waiting: 2 });
        assert.deepEqual(await counts(live), before);

        // Someone is saving: it waits for the next run and erases nothing.
        const saving = new sql.Transaction(live);
        await saving.begin();
        await saving.request().query("EXEC sys.sp_getapplock @Resource='observation_writes', @LockMode='Exclusive', @LockOwner='Transaction'");
        await assert.rejects(eraseDeleted(live, copy), /busy/);
        await saving.rollback();
        // This computer's database stops answering.
        const closed = await open("practice_copy", 1);
        await closed.close();
        await assert.rejects(eraseDeleted(live, closed));
        assert.deepEqual(await counts(live), before);

        // Copied: only the two that were deleted over 30 days ago leave, and everything stays here.
        await sync(live, copy, files);
        assert.deepEqual(await eraseDeleted(live, copy), { erased: 2, waiting: 0 });
        assert.deepEqual(await counts(live), [4, 8, 4, 1, 1, 2]);
        assert.deepEqual((await run(live, "SELECT LOWER(CONVERT(varchar(36),entry_id)) id FROM dbo.history_put_away ORDER BY id")).recordset.map(row => row.id), [uuid(2), uuid(3)]);
        assert.equal((await run(live, `SELECT COUNT(*) n FROM dbo.saved_searches WHERE owner_id='${other}'`)).recordset[0].n, 1, "another person's copy of the same search stays");
        assert.equal((await run(live, "SELECT grade_key FROM dbo.grade_erasure")).recordset[0].grade_key, hash(uuid(11)));
        assert.deepEqual(await eraseDeleted(live, copy), { erased: 0, waiting: 0 });

        // Later copies, a full one with eBay removals on included, never carry the erasing over.
        await sync(live, copy, files, { removeClosedSellers: true });
        assert.deepEqual(await counts(copy), all);
        await refresh(live, copy, files, { removeClosedSellers: true });
        assert.deepEqual(await counts(copy), all);
        assert.equal((await run(copy, `SELECT result_json FROM dbo.photo_grades_saved WHERE grade_id='${uuid(11)}'`)).recordset[0].result_json, '{"psa":9}');
    } finally { await live.close(); await copy.close(); await master.close(); }
});
