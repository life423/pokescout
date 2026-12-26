import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import sql from "mssql";
import type { HistoryEntry, PastSearch } from "../../shared/history.ts";
import { applySchema } from "../../server/db/migrate.ts";
import { pastSearches } from "../../server/history/store.ts";

// Needs a practice SQL Server on this computer, never a real one: see erase-deleted.test.ts.
const password = process.env.POKESCOUT_PRACTICE_SQL;
const open = (database: string) => new sql.ConnectionPool({ server: "127.0.0.1", port: 11433, user: "sa", password, database, options: { trustServerCertificate: true } }).connect();

test("the database's list says what each auction and unfinished search asked for, and reads no other search to do it", { skip: !password && "needs a practice SQL Server" }, async t => {
    const master = await open("master");
    await master.request().batch("IF DB_ID('practice_searches') IS NOT NULL BEGIN ALTER DATABASE practice_searches SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE practice_searches; END; CREATE DATABASE practice_searches");
    const live = await open("practice_searches");
    try {
        await applySchema(live);
        const store = pastSearches(undefined, {} as never, async () => live, undefined, { clear: async () => {} }), criteria = { name: "Mew ex", maxPrice: 20 };
        const save = (n: number, result: HistoryEntry["result"], search: PastSearch) => store.save("me", { entry: { id: `00000000-0000-4000-8000-00000000000${n}`, kind: "find", at: `2026-12-2${n}T10:00:00.000Z`, name: "Mew ex", detail: "", imageUrl: null, result }, search, copies: [] });
        await save(1, { kind: "auctions", auctions: 0, windowHours: 12 }, { kind: "auctions", criteria, catalogId: null, windowHours: 12, auctions: 0, complete: true });
        await save(2, { kind: "unfinished" }, { kind: "unfinished", criteria, reason: "" });
        await save(3, { kind: "find", bestCents: null, copies: 0 }, { kind: "find", criteria, searched: 0, complete: true, copies: [] });
        // Unreadable on purpose: the list must not open it.
        await live.request().query("UPDATE dbo.saved_searches SET result_gz=0x00 WHERE entry_json LIKE '%\"kind\":\"find\",\"bestCents\"%'");
        const rows = await store.list("me");
        assert.deepEqual(rows.map(row => [row.result.kind, row.limits, row.same !== undefined]), [["find", undefined, false], ["unfinished", "Up to $20", false], ["auctions", "Up to $20", true]]);
        // A damaged search keeps its line, a damaged line is left out, and neither is deleted.
        const logged = t.mock.method(console, "error", () => {});
        await live.request().query("UPDATE dbo.saved_searches SET result_gz=0x00 WHERE entry_json LIKE '%auctions%'; UPDATE dbo.saved_searches SET entry_json='{\"id\":1}' WHERE entry_json LIKE '%unfinished%'");
        assert.deepEqual((await store.list("me")).map(row => [row.result.kind, row.limits]), [["find", undefined], ["auctions", undefined]]);
        assert.equal(logged.mock.callCount(), 2);
        assert.equal((await live.request().query("SELECT COUNT(*) AS n FROM dbo.saved_searches")).recordset[0].n, 3);
    } finally { await live.close(); await master.close(); }
});
