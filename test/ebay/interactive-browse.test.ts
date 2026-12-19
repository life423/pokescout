import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { offlineEbayCredentials } from "../fixtures/ebay-credentials.ts";
import { ebayGet } from "../../server/ebay/api.ts";
import { ebayUsage } from "../../server/ebay/usage.ts";
import { browseSearchAllowance } from "../../server/ebay/search-budget.ts";
import { browsePressure, recordProviderUsage } from "../../server/lib/provider-usage.ts";
import { withProviderContext, getProviderContext } from "../../server/lib/provider-context.ts";

test("interactive Browse bypasses only soft pacing while preserving inherited scope and every reservation", async t => {
    offlineEbayCredentials(t);
    const reset = new Date(Date.now() + 3600_000).toISOString();
    let browse = 0;
    t.mock.method(globalThis, "fetch", async (url: unknown) => {
        if (String(url).includes("oauth2/token")) return Response.json({ access_token: "offline", expires_in: 3600 });
        if (String(url).includes("rate_limit")) return Response.json({ rateLimits: [{ apiName: "Browse", resources: [{ name: "buy.browse", rates: [
            { count: 600, limit: 5000, remaining: 4400, reset },
        ] }] }] });
        browse++; return Response.json({ ok: true });
    });
    await recordProviderUsage("EBAY", process.env.EBAY_CLIENT_ID!, { limit: 5000, remaining: 4500,
        observedAt: new Date(Date.now() - 60_000).toISOString(), resetsAt: reset });
    await ebayUsage({ fresh: true });
    assert.equal((await browsePressure())?.usedInWindow, 100, "A real soft-pacing condition must exist for the test");
    const account = createHash("sha256").update(process.env.EBAY_CLIENT_ID!).digest("hex");
    const pace = path.join(os.tmpdir(), "pokemon-flipper-ebay-quota", account + ".pace");
    await fs.mkdir(path.dirname(pace), { recursive: true });
    const reservation = JSON.stringify({ reset: Date.parse(reset), last: Date.now() });
    await fs.writeFile(pace, reservation);
    t.after(async () => { await fs.unlink(pace).catch(() => {}); await fs.unlink(pace.replace(/\.pace$/, ".json")).catch(() => {}); });

    await withProviderContext({ searchId: "interactive-fixture", browseMode: "interactive-card-search" }, async () => {
        await Promise.all([1, 2, 3].map(index => withProviderContext({ listingId: String(index) }, () =>
            ebayGet(`/buy/browse/v1/item/offline-${index}`, { signal: AbortSignal.timeout(2000) }))));
        assert.equal((await browseSearchAllowance())?.used, 3);
        assert.equal(getProviderContext().browseMode, "interactive-card-search");
    });
    assert.equal(browse, 3);
    assert.equal(await fs.readFile(pace, "utf8"), reservation, "Interactive work must not reset automation's pacing clock");
    assert.equal(getProviderContext().browseMode, undefined, "Interactive scope must not leak into another caller");
    const current = await ebayUsage({ cachedOnly: true });
    assert.equal(current?.used, 603); assert.equal(current?.remaining, 4397);

    await withProviderContext({ searchId: "automation-fixture" }, async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 100);
        try {
            await assert.rejects(ebayGet("/buy/browse/v1/item/automation", { signal: controller.signal }), { name: "AbortError" });
        } finally { clearTimeout(timer); }
        assert.equal((await browseSearchAllowance())?.used, 0, "Cancelled pacing must not reserve a provider request");
    });
    assert.equal(browse, 3, "Automation still waits at the account pacing boundary");
});

test("interactive transport cannot cross the hard daily reserve or dispatch after cancellation", async t => {
    offlineEbayCredentials(t);
    let browse = 0;
    t.mock.method(globalThis, "fetch", async (url: unknown) => {
        if (String(url).includes("oauth2/token")) return Response.json({ access_token: "offline", expires_in: 3600 });
        if (String(url).includes("rate_limit")) return Response.json({ rateLimits: [{ apiName: "Browse", resources: [{ name: "buy.browse", rates: [
            { count: 4500, limit: 5000, remaining: 500, reset: new Date(Date.now() + 3600_000).toISOString() },
        ] }] }] });
        browse++; return Response.json({});
    });
    await ebayUsage({ fresh: true });
    await withProviderContext({ searchId: "interactive-reserve", browseMode: "interactive-card-search" }, async () => {
        await assert.rejects(ebayGet("/buy/browse/v1/item/no-quota"), { code: "EBAY_DAILY_BUDGET" });
        await assert.rejects(ebayGet("/buy/browse/v1/item/cancelled", { signal: AbortSignal.abort() }), { name: "AbortError" });
        assert.equal((await browseSearchAllowance())?.used, 0);
    });
    assert.equal(browse, 0);
});
