import assert from "node:assert/strict";
import test from "node:test";
import { localPool } from "../../scripts/local-database.ts";

test("the copy on this computer needs its own password and never leaves this computer", () => {
    assert.throws(() => localPool({}), /POKESCOUT_LOCAL_SQL_PASSWORD/);
    assert.equal((localPool({ POKESCOUT_LOCAL_SQL_PASSWORD: "x", POKESCOUT_SQL_SERVER: "live" }) as any).config.server, "127.0.0.1");
});
