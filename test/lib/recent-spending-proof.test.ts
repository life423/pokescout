import "../fixtures/isolated-data.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { requireRecentSpendingLease, requireSpendingLeaseAsync, startSpendingLease } from "../../server/lib/spending-lease.ts";

test("photo downloads share a recent proof, and every paid request still takes its own", async t => {
    assert.equal(startSpendingLease(), true);
    const reads = t.mock.method(fs.promises, "readFile");
    let clock = performance.now();
    t.mock.method(performance, "now", () => clock);
    await Promise.all(Array.from({ length: 20 }, () => requireRecentSpendingLease()));
    assert.equal(reads.mock.callCount(), 1, "twenty photos at once need one proof");
    clock += 9_000;
    await requireRecentSpendingLease();
    assert.equal(reads.mock.callCount(), 1);
    await requireSpendingLeaseAsync();
    await requireSpendingLeaseAsync();
    assert.equal(reads.mock.callCount(), 3);
    clock += 10_001;
    // Another copy of the app has taken over.
    reads.mock.mockImplementation((async () => "someone else") as never);
    await assert.rejects(requireRecentSpendingLease(), /SPENDING DISABLED/);
    await assert.rejects(requireRecentSpendingLease(), /SPENDING DISABLED/, "a lost lease is never covered by an earlier proof");
});
