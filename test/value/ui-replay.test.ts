import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createReplay, spends } from "../../scripts/ui-replay.ts";

test("every value route the UI check serves, the card scan included, goes through the replay", () => {
    for (const route of ["/api/value", "/api/value/scan", "/api/value/find", "/api/value/prices", "/api/value/history", "/api/value/volume", "/api/value/printings"]) assert.ok(spends(route), route);
    assert.ok(!spends("/api/account"));
    assert.ok(!spends("/api/valuex"));
});

test("the live UI check cannot exceed 20 answers or bypass the limit with an invalid setting", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "ui-replay-limit-"));
    try {
        let spent = 0;
        const work = async () => ++spent;
        const live = createReplay({ dir, live: true, max: 100 });
        for (let i = 0; i < 20; i++) await live(`request-${i}`, work);
        await assert.rejects(live("request-21", work), /More than 20 live answers/);
        const invalid = createReplay({ dir, live: true, max: Number.NaN });
        await assert.rejects(invalid("invalid-setting", work), /More than 0 live answers/);
        assert.equal(spent, 20);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the UI check's replay spends nothing unless live, records what it spends, and stops at its cap", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "ui-replay-"));
    try {
        let spent = 0;
        const scan = async () => { spent++; return { name: "Charizard", set: "Base Set" }; };
        await assert.rejects(createReplay({ dir, live: false, max: 5 })("POST /api/value/scan data:image/jpeg;base64,AAAA", scan), /nothing was spent/);
        assert.equal(spent, 0);
        const live = createReplay({ dir, live: true, max: 1 });
        assert.deepEqual(await live("POST /api/value/scan data:image/jpeg;base64,AAAA", scan), { name: "Charizard", set: "Base Set" });
        await assert.rejects(live("POST /api/value/scan data:image/jpeg;base64,BBBB", scan), /More than 1 live answers/);
        // Played back on a later run that isn't live: the successful scan costs nothing again.
        assert.deepEqual(await createReplay({ dir, live: false, max: 0 })("POST /api/value/scan data:image/jpeg;base64,AAAA", scan), { name: "Charizard", set: "Base Set" });
        assert.equal(spent, 1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});
