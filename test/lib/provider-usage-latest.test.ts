import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createProviderUsageMonitor } from "../../server/lib/provider-usage.ts";

test("the newest reading counts until the daily reset, not just for the warning window", async () => {
    let now = Date.parse("2026-12-22T18:00:00.000Z");
    const monitor = createProviderUsageMonitor({ directory: await mkdtemp(path.join(os.tmpdir(), "pokescout-test-")), now: () => now });
    assert.equal(await monitor.latest("PKMNPRICES", "key"), null);
    await monitor.record("PKMNPRICES", "key", { limit: 20_000, remaining: 300, observedAt: new Date(now).toISOString(), resetsAt: new Date(now + 6 * 3600_000).toISOString() });
    now += 5 * 3600_000;
    assert.equal(await monitor.read("PKMNPRICES", "key"), null);
    assert.equal((await monitor.latest("PKMNPRICES", "key"))?.remaining, 300);
    now += 3600_000;
    assert.equal(await monitor.latest("PKMNPRICES", "key"), null);
});
