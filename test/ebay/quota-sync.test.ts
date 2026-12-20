import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDailyBrowseBudget, dailyAccountKey, nextEbayReset } from "../../server/ebay/daily-budget.ts";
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
    // Without Analytics the legacy count is kept against the assumed 08:00 UTC reset.
    await assert.rejects(reserve(null), { code: "EBAY_DAILY_BUDGET" });
    assert.deepEqual(await reserve(report, { consume: false }), { ...report, used: 4500, remaining: 500, braking: true });
    await assert.rejects(reserve(null), { code: "EBAY_DAILY_BUDGET" });
    const granted = { ...report, limit: 20000, remaining: 15630 };
    assert.equal((await reserve(granted, { consume: false })).remaining, 15500);
    assert.equal((await reserve(null)).used, 4501);
    await reserve({ ...granted, used: 17999, remaining: 2001 }, { consume: false });
    assert.equal((await reserve(null)).remaining, 2000);
    await assert.rejects(reserve(null), { code: "EBAY_DAILY_BUDGET" });
    now = Date.parse(reset);
    // An expired report is never applied, but the known daily reset still refills
    // with the last known limit until Analytics answers again.
    assert.deepEqual(await reserve(granted), { limit: 20000, used: 1, remaining: 19999,
        resetsAt: "2026-12-20T08:00:00.000Z", braking: false });
    assert.equal((await reserve({ ...granted, used: 40, remaining: 19960, resetsAt: "2026-12-20T08:00:00Z" })).used, 41);
    assert.equal(JSON.parse(await fs.readFile(file, "utf8")).verified, true);
    assert.equal((await reserve(null)).used, 42);
});

test("a cold search shares Analytics, selects daily windows and charges getItems independently", async t => {
    offlineEbayCredentials(t);
    const root = path.join(isolatedDataDir, "ebay-daily-budget", dailyAccountKey());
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

test("an Analytics outage on a cold start assumes the next 08:00 UTC reset and keeps searching", async t => {
    offlineEbayCredentials(t);
    const root = path.join(isolatedDataDir, "ebay-daily-budget", dailyAccountKey());
    await Promise.all([".json", ".bulk.json"].map(ext => fs.rm(root + ext, { force: true })));
    t.after(() => Promise.all([".json", ".bulk.json"].map(ext => fs.rm(root + ext, { force: true }))));
    let browse = 0;
    t.mock.method(globalThis, "fetch", async (url: string) => {
        if (url.includes("/oauth2/token")) return Response.json({ access_token: "offline", expires_in: 3600 });
        if (url.includes("/analytics/")) return Response.json({}, { status: 503 });
        browse++;
        return Response.json({});
    });
    await withProviderContext({ searchId: "cold-outage", browseMode: "interactive-card-search" }, async () => {
        await ebayGet("/buy/browse/v1/item/1");
        assert.equal((await browseSearchAllowance())?.used, 1);
    });
    assert.equal(browse, 1);
    const ledger = JSON.parse(await fs.readFile(root + ".json", "utf8"));
    assert.deepEqual(ledger, { limit: 5000, used: 1, resetAt: nextEbayReset(Date.now()), verified: false });
    assert.equal(new Date(ledger.resetAt).getUTCHours(), 8);
});

test("next eBay reset is the coming 08:00 UTC", () => {
    assert.equal(new Date(nextEbayReset(Date.parse("2026-12-18T16:00:00Z"))).toISOString(), "2026-12-19T08:00:00.000Z");
    assert.equal(new Date(nextEbayReset(Date.parse("2026-12-19T07:59:59Z"))).toISOString(), "2026-12-19T08:00:00.000Z");
    assert.equal(new Date(nextEbayReset(Date.parse("2026-12-19T08:00:00Z"))).toISOString(), "2026-12-20T08:00:00.000Z");
});

test("a getItems allowance missing from Analytics reads details one listing at a time", async t => {
    const { getListingDetails } = await import("../../server/ebay/listings.ts");
    offlineEbayCredentials(t);
    const root = path.join(isolatedDataDir, "ebay-daily-budget", dailyAccountKey());
    t.after(() => Promise.all([".json", ".bulk.json"].map(ext => fs.rm(root + ext, { force: true }))));
    const reset = new Date(Date.now() + 3600000).toISOString();
    let details = 0;
    t.mock.method(globalThis, "fetch", async (url: string) => {
        if (url.includes("/oauth2/token")) return Response.json({ access_token: "offline", expires_in: 3600 });
        if (url.includes("/analytics/")) return Response.json({ rateLimits: [{ apiName: "Browse", resources: [
            { name: "buy.browse", rates: [{ count: 10, limit: 5000, remaining: 4990, reset, timeWindow: 86400 }] },
        ] }] });
        assert.doesNotMatch(url, /item_ids/);
        details++;
        return Response.json({ itemId: decodeURIComponent(url.split("/").at(-1)!), title: "Offline card", buyingOptions: ["FIXED_PRICE"],
            itemWebUrl: "https://www.ebay.com/itm/123", price: { value: "20", currency: "USD" } });
    });
    await withProviderContext({ searchId: "bulk-unreported", browseMode: "interactive-card-search" }, async () => {
        await Promise.all(["v1|7|0", "v1|8|0"].map(id => getListingDetails(id, { maxAgeHours: 0 })));
        assert.equal(details, 2);
        assert.equal((await browseSearchAllowance())?.used, 2);
    });
});

test("bulk reserve falls back to separately reserved getItem calls without charging a blocked batch", async t => {
    const { getListingDetails } = await import("../../server/ebay/listings.ts");
    offlineEbayCredentials(t);
    const root = path.join(isolatedDataDir, "ebay-daily-budget", dailyAccountKey());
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

test("container restart keeps the daily Browse reserve when Analytics is down", async t => {
    offlineEbayCredentials(t);
    const { DATA_DIR } = await import("../../server/lib/paths.ts");
    const { reserveDailyBrowseCall } = await import("../../server/ebay/daily-budget.ts");
    const prior = process.env.POKESCOUT_DURABLE_BROWSE;
    process.env.POKESCOUT_DURABLE_BROWSE = "1";
    t.after(() => {
        if (prior === undefined) delete process.env.POKESCOUT_DURABLE_BROWSE;
        else process.env.POKESCOUT_DURABLE_BROWSE = prior;
    });
    const file = path.join(DATA_DIR, "ebay-daily-budget", dailyAccountKey() + ".json");
    await assert.rejects(reserveDailyBrowseCall(null), /initial quota/i);
    const resetsAt = new Date(Date.now() + 3600000).toISOString();
    await reserveDailyBrowseCall({ limit: 5000, used: 4499, remaining: 501, resetsAt, braking: false });
    const restarted = createDailyBrowseBudget({ file });
    await assert.rejects(restarted(null), /limit is used up/);
    assert.equal((await restarted(null, { consume: false })).used, 4500);
});

test("a local upgrade carries the prior daily count forward exactly once", async () => {
    const legacyFile = path.join(isolatedDataDir, "legacy.json");
    const file = path.join(isolatedDataDir, "durable.json");
    const resetAt = Date.now() + 3_600_000;
    await fs.writeFile(legacyFile, JSON.stringify({ used: 4498, limit: 5000, resetAt, verified: true }));
    assert.equal((await createDailyBrowseBudget({ file, legacyFile })(null)).used, 4499);
    assert.equal(JSON.parse(await fs.readFile(legacyFile, "utf8")).used, 4498);
    assert.equal((await createDailyBrowseBudget({ file, legacyFile })(null)).used, 4500);
    await assert.rejects(createDailyBrowseBudget({ file })(null), { code: "EBAY_DAILY_BUDGET" });
});
