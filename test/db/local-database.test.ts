import assert from "node:assert/strict";
import test from "node:test";
import { behindLine } from "../../scripts/local-database.ts";
import { localPool } from "../../server/db/local-pool.ts";

test("the copy on this computer needs its own password and never leaves this computer", () => {
    assert.throws(() => localPool({}), /POKESCOUT_LOCAL_SQL_PASSWORD/);
    assert.equal((localPool({ POKESCOUT_LOCAL_SQL_PASSWORD: "x", POKESCOUT_SQL_SERVER: "live" }) as any).config.server, "127.0.0.1");
});

test("the copy is called behind only for rows or pictures it is missing", () => {
    assert.equal(behindLine({ newTables: false, counts: [] }), null);
    assert.equal(behindLine({ newTables: false, counts: [{ table: "dbo.ai_daily_budget", rows: 1 }] }), null);
    assert.equal(behindLine({ newTables: false, counts: [{ table: "dbo.search_runs", rows: 1200 }, { table: "catalog.reference_images", rows: 1 }] }),
        "Azure has 1,200 new or changed rows and 1 new or changed card picture that this copy doesn't.");
    assert.equal(behindLine({ newTables: true, counts: [] }), "Azure has a newer table layout that this copy doesn't.");
});
