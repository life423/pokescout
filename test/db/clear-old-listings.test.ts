import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import sql from "mssql";
import { clearOldListings, sync, track } from "../../scripts/local-database.ts";
import { applySchema } from "../../server/db/migrate.ts";

// Needs a practice SQL Server on this computer, never a real one: see erase-deleted.test.ts.
const password = process.env.POKESCOUT_PRACTICE_SQL;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const me = hash("me"), id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, files = { get: async () => null } as never;
const open = (database: string, max = 4) => new sql.ConnectionPool({ server: "127.0.0.1", port: 11433, user: "sa", password, database, pool: { min: 1, max }, options: { trustServerCertificate: true } }).connect();

test("old eBay copies of past searches leave the live database only when this computer has the exact row", { skip: !password && "needs a practice SQL Server" }, async () => {
    const master = await open("master");
    for (const name of ["listings_live", "listings_copy"]) await master.request().batch(`IF DB_ID('${name}') IS NOT NULL BEGIN ALTER DATABASE ${name} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${name}; END; CREATE DATABASE ${name}`);
    const live = await open("listings_live"), copy = await open("listings_copy", 1);
    try {
        await applySchema(live); await applySchema(copy);
        const run = async (pool: sql.ConnectionPool, text: string) => (await pool.request().query(text)).recordset;
        const count = async (pool: sql.ConnectionPool, table: string) => (await run(pool, `SELECT COUNT(*) n FROM ${table}`))[0].n as number;
        const listing = (n: number, position: number, hours: number, title: string) => `INSERT dbo.saved_search_copies VALUES('${me}','${id(n)}',${position},'${hash("alice")}',DATEADD(hour,-${hours},SYSUTCDATETIME()),N'{"t":"${title}"}');`;
        for (const n of [1, 2]) await run(live, `INSERT dbo.saved_searches VALUES('${me}','${id(n)}','find',SYSUTCDATETIME(),'eevee','{}',0x1F8B)`);
        await run(live, listing(1, 0, 30, "Pokémon") + listing(1, 1, 30, "B") + listing(1, 2, 23, "Fresh") + listing(2, 0, 700, "C"));
        await run(live, `INSERT dbo.saved_search_replaced_copies(owner_id,search_id,position,seller_key,read_at,copy_json) SELECT owner_id,search_id,position,seller_key,read_at,copy_json FROM dbo.saved_search_copies`);
        const totals = async () => (await clearOldListings(live, copy, true)).map(({ old, here, removed }) => [old, here, removed]);

        assert.deepEqual(await totals(), [[3, 0, 0], [3, 0, 0]], "nothing is here yet");
        await track(live, copy); await sync(live, copy, files);
        const counted = await clearOldListings(live, copy);
        assert.deepEqual(counted.map(({ old, here, removed }) => [old, here, removed]), [[3, 3, 0], [3, 3, 0]]);
        assert.equal(counted[0]!.bytes, 2 * '{"t":"Pokémon"}{"t":"B"}{"t":"C"}'.length);
        assert.equal(await count(live, "dbo.saved_search_copies"), 4, "counting removes nothing");

        // A capital letter here, and a change there that hasn't been copied.
        await run(copy, `UPDATE dbo.saved_search_copies SET copy_json=N'{"t":"pokémon"}' WHERE search_id='${id(1)}' AND position=0`);
        await run(live, `UPDATE dbo.saved_search_copies SET copy_json='{"t":"C2"}' WHERE search_id='${id(2)}'`);
        assert.deepEqual(await totals(), [[3, 1, 1], [3, 3, 3]]);
        assert.deepEqual((await run(live, "SELECT position, search_id FROM dbo.saved_search_copies ORDER BY search_id, position")).map(row => [row.search_id.slice(-1), row.position]), [["1", 0], ["1", 2], ["2", 0]]);

        // Copied: only the fresh one stays there, with both past searches, and everything stays here through later copies.
        await run(copy, `UPDATE dbo.saved_search_copies SET copy_json=N'{"t":"Pokémon"}' WHERE search_id='${id(1)}' AND position=0`);
        await sync(live, copy, files);
        assert.deepEqual(await totals(), [[2, 2, 2], [0, 0, 0]]);
        await sync(live, copy, files);
        assert.deepEqual([await count(live, "dbo.saved_search_copies"), await count(live, "dbo.saved_search_replaced_copies"), await count(live, "dbo.saved_searches")], [1, 1, 2]);
        assert.deepEqual([await count(copy, "dbo.saved_search_copies"), await count(copy, "dbo.saved_search_replaced_copies"), await count(copy, "refresh.replaced_listings")], [4, 4, 1]);

        // Searching again after the old copies left: the ones here move aside, none is lost.
        await run(live, `DELETE dbo.saved_searches WHERE search_id='${id(1)}'; INSERT dbo.saved_searches VALUES('${me}','${id(1)}','find',SYSUTCDATETIME(),'eevee','{}',0x1F8B);` + listing(1, 0, 0, "New"));
        await sync(live, copy, files);
        assert.deepEqual([await count(copy, "dbo.saved_search_copies"), await count(copy, "refresh.replaced_listings")], [4, 2]);
    } finally { await live.close(); await copy.close(); await master.close(); }
});
