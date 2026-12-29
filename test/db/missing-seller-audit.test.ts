import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import type { Observation } from "../../server/db/observations.ts";
import { createSearchAudit } from "../../server/db/search-audit.ts";

test("seller-key omissions are counted once per listing without storing unkeyed decisions or renumbering picks", async () => {
    const rows: Observation[] = [];
    const audit = createSearchAudit(async () => ({ costUsd: 0, pendingUsd: 0, ebayCalls: 0 }),
        project => rows.push(...project()));
    const first = { id: "anonymous-winner", seller: { username: null } };
    const second = { id: "known", seller: { username: "example" } };
    const recommendations = [first, second].map(({ id }) => ({ listingId: id }));
    const run = {
        searchId: "synthetic", startedAt: 1, metrics: {}, reviews: {},
        events: [{ type: "outcome", outcome: { status: "complete", evaluation: { recommendations } } }]
    };
    await audit({ ...run, data: { verified: [first], candidates: [first, second, { id: "anonymous-other" }] } } as Parameters<typeof audit>[0]);
    assert.equal(rows[0]!.data.decisionsOmittedMissingSellerKey, 2);
    assert.equal(rows[0]!.data.picks, 2);
    assert.deepEqual(rows.slice(1).map(row => [row.item, row.data.rank, row.data.reason, row.data.grade]),
        [["known", 2, "pick", undefined]]);
    assert.doesNotMatch(JSON.stringify(rows), /anonymous-/);

    rows.length = 0;
    await audit({ ...run, startedAt: 2, data: { candidates: [{ ...first, seller: second.seller }, second] } } as Parameters<typeof audit>[0]);
    assert.equal(rows[0]!.data.decisionsOmittedMissingSellerKey, 0);
    assert.deepEqual(rows.slice(1).map(row => row.data.rank), [1, 2]);
});
