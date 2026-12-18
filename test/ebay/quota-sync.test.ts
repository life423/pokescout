import "../fixtures/isolated-data.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDailyBrowseBudget, dailyAccountKey } from "../../server/ebay/daily-budget.ts";
import { ebayGet } from "../../server/ebay/api.ts";
import { ebayUsage, refreshBrowseUsage } from "../../server/ebay/usage.ts";
import { withProviderContext } from "../../server/lib/provider-context.ts";
import { browseSearchAllowance } from "../../server/ebay/search-budget.ts";
import { offlineEbayCredentials } from "../fixtures/ebay-credentials.ts";

test("legacy 08:07 local timer is corrected to 02:00 while keeping all reservations and applying the approved limit", async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "quota-reset-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, "usage.json");
    let now = Date.parse("2026-12-18T16:00:00Z");
    const reserve = createDailyBrowseBudget({ file, now: () => now });
    const reset = "2026-12-19T08:00:00.000Z";
    const report = { used: 4370, limit: 5000, remaining: 630, resetsAt: reset, braking: false };
    await fs.writeFile(file, JSON.stringify({ used: 4500, limit: 5000, resetAt: Date.parse("2026-12-19T14:07:53Z") }));
    await assert.rejects(reserve(null), { code: "EBAY_BUDGET_ACCOUNTING" });
    assert.deepEqual(await reserve(report, { consume: false }), { ...report, used: 4500, remaining: 500, braking: true });
    await assert.rejects(reserve(null), { code: "EBAY_DAILY_BUDGET" });
    const granted = { ...report, limit: 20000, remaining: 15630 };
    assert.equal((await reserve(granted, { consume: false })).remaining, 15500);
    assert.equal((await reserve(null)).used, 4501);
    await reserve({ ...granted, used: 17999, remaining: 2001 }, { consume: false });
    assert.equal((await reserve(null)).remaining, 2000);
    await assert.rejects(reserve(null), { code: "EBAY_DAILY_BUDGET" });
    now = Date.parse(reset);
    await assert.rejects(reserve(granted), { code: "EBAY_BUDGET_ACCOUNTING" });
    assert.equal((await reserve({ ...granted, used: 0, remaining: 20000, resetsAt: "2026-12-20T08:00:00Z" })).used, 1);
});

test("a cold search shares Analytics, selects daily windows and charges getItems independently", async t => {
    offlineEbayCredentials(t);
    const root = path.join(os.tmpdir(), "pokemon-flipper-ebay-quota", dailyAccountKey());
    t.after(() => Promise.all([".json", ".bulk.json"].map(ext => fs.rm(root + ext, { force: true }))));
    let analytics = 0, browse = 0;
    t.mock.method(globalThis, "fetch", async (url: string) => {
        if (url.includes("/oauth2/token")) return Response.json({ access_token: "offline", expires_in: 3600 });
        if (url.includes("/analytics/")) {
            analytics++;
            const reset = new Date(Date.now() + 3600000).toISOString();
            return Response.json({ rateLimits: [{ apiName: "Browse", resources: [
                { name: "buy.browse", rates: [{ count: 99, limit: 100, remaining: 1, timeWindow: 60, reset },
                    { count: 4500, limit: 20000, remaining: 15500, timeWindow: 86400, reset }] },
                { name: "buy.browse.item.bulk", rates: [{ count: 4499, limit: 5000, remaining: 501, timeWindow: 86400, reset }] },
            ] }] });
        }
        browse++;
        return Response.json({});
    });
    await withProviderContext({ searchId: "cold-quota", browseMode: "interactive-card-search" }, async () => {
        const batch = "/buy/browse/v1/item/?item_ids=1,2";
        await Promise.all([ebayGet(batch), ebayGet("/buy/browse/v1/item/3"), ebayGet("/buy/browse/v1/item_summary/search?q=card")]);
        await assert.rejects(ebayGet(batch), { code: "EBAY_DAILY_BUDGET" });
        assert.equal((await ebayUsage())?.used, 4502);
        assert.equal((await refreshBrowseUsage("buy.browse.item.bulk"))?.used, 4500);
        assert.equal((await browseSearchAllowance())?.used, 3);
    });
    assert.deepEqual([analytics, browse], [1, 3]);
});

test("missing Analytics on a cold start cannot create an assumed rolling allowance", async t => {
    offlineEbayCredentials(t);
    let browse = 0;
    t.mock.method(globalThis, "fetch", async (url: string) => {
        if (url.includes("/oauth2/token")) return Response.json({ access_token: "offline", expires_in: 3600 });
        if (url.includes("/analytics/")) return Response.json({}, { status: 503 });
        browse++;
        return Response.json({});
    });
    await withProviderContext({ searchId: "cold-outage", browseMode: "interactive-card-search" }, async () => {
        await assert.rejects(ebayGet("/buy/browse/v1/item/1"), { code: "EBAY_BUDGET_ACCOUNTING" });
        assert.equal((await browseSearchAllowance())?.used, 0);
    });
    assert.equal(browse, 0);
});

test("bulk reserve falls back to separately reserved getItem calls without charging a blocked batch", async t => {
    const { getListingDetails } = await import("../../server/ebay/listings.ts");
    offlineEbayCredentials(t);
    const root = path.join(os.tmpdir(), "pokemon-flipper-ebay-quota", dailyAccountKey());
    t.after(() => Promise.all([".json", ".bulk.json"].map(ext => fs.rm(root + ext, { force: true }))));
    const reset = new Date(Date.now() + 3600000).toISOString();
    let details = 0;
    t.mock.method(globalThis, "fetch", async (url: string) => {
        if (url.includes("/oauth2/token")) return Response.json({ access_token: "offline", expires_in: 3600 });
        if (url.includes("/analytics/")) return Response.json({ rateLimits: [{ apiName: "Browse", resources: [
            { name: "buy.browse", rates: [{ count: 10, limit: 5000, remaining: 4990, reset }] },
            { name: "buy.browse.item.bulk", rates: [{ count: 4500, limit: 5000, remaining: 500, reset }] },
        ] }] });
        assert.doesNotMatch(url, /item_ids/);
        details++;
        return Response.json({ itemId: decodeURIComponent(url.split("/").at(-1)!), title: "Offline card", buyingOptions: ["FIXED_PRICE"],
            itemWebUrl: "https://www.ebay.com/itm/123", price: { value: "20", currency: "USD" } });
    });
    await withProviderContext({ searchId: "bulk-hold", browseMode: "interactive-card-search" }, async () => {
        await Promise.all(["v1|1|0", "v1|2|0"].map(id => getListingDetails(id, { maxAgeHours: 0 })));
        assert.equal(details, 2);
        assert.equal((await ebayUsage())?.used, 12);
        assert.equal((await browseSearchAllowance())?.used, 2);
    });
});
