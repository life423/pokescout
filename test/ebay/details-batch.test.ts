import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { offlineEbayCredentials } from "../fixtures/ebay-credentials.ts";
import { ebayUsage } from "../../server/ebay/usage.ts";
import { getListingDetails } from "../../server/ebay/listings.ts";
import { browseSearchAllowance } from "../../server/ebay/search-budget.ts";
import { withProviderContext } from "../../server/lib/provider-context.ts";

const item = (id: string) => ({ itemId: id, title: `Venusaur 15/102 ${id}`, itemWebUrl: `https://www.ebay.com/itm/${id.split("|")[1]}`,
    image: { imageUrl: `https://i.ebayimg.com/images/g/${id.split("|")[1]}/s-l1600.jpg` }, price: { value: "50.00", currency: "USD" },
    buyingOptions: ["FIXED_PRICE"], estimatedAvailabilities: [{ estimatedAvailabilityStatus: "IN_STOCK" }],
    seller: { username: "fixture", feedbackPercentage: "100.0", feedbackScore: 50 }, localizedAspects: [{ name: "Set", value: "Base Set" }] });

test("listing details read together share one getItems call and a missing item is read alone", async t => {
    offlineEbayCredentials(t);
    const reset = new Date(Date.now() + 3600_000).toISOString();
    const paths: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: unknown) => {
        const address = String(url);
        if (address.includes("oauth2/token")) return Response.json({ access_token: "offline", expires_in: 3600 });
        if (address.includes("rate_limit")) return Response.json({ rateLimits: [{ apiName: "Browse", resources: [{ name: "buy.browse", rates: [
            { count: 0, limit: 5000, remaining: 5000, reset }] }] }] });
        const { pathname, searchParams } = new URL(address);
        paths.push(pathname + (searchParams.get("item_ids") ? `?${searchParams.get("item_ids")!.split(",").length}` : ""));
        if (searchParams.get("item_ids")) return Response.json({ items: searchParams.get("item_ids")!.split(",").filter(id => !id.endsWith("|9|0")).map(item) });
        const id = decodeURIComponent(pathname.split("/").pop()!);
        return id.endsWith("|9|0") ? Response.json({ errors: [{ errorId: 11001 }] }, { status: 404 }) : Response.json(item(id));
    });
    await ebayUsage({ fresh: true });
    const ids = [...Array.from({ length: 24 }, (_, index) => `v1|${100 + index}|0`), "v1|9|0"];
    const results = await withProviderContext({ searchId: "batch-fixture", browseMode: "interactive-card-search" }, () =>
        Promise.allSettled(ids.map(id => getListingDetails(id, { maxAgeHours: 0, signal: AbortSignal.timeout(5000) }))));
    assert.equal(results.filter(result => result.status === "fulfilled").length, 24);
    assert.equal(results.at(-1)!.status, "rejected", "an ended listing still fails as it did alone");
    assert.deepEqual(results.slice(0, 24).map(result => result.status === "fulfilled" && result.value.id), ids.slice(0, 24));
    // 20 in the first batch, 5 in the second (one of them missing), then the missing one alone.
    assert.deepEqual(paths.filter(path => path.includes("?")).sort(), ["/buy/browse/v1/item/?20", "/buy/browse/v1/item/?5"]);
    assert.equal(paths.filter(path => !path.includes("?")).length, 1);
    await withProviderContext({ searchId: "batch-fixture" }, async () => assert.equal((await browseSearchAllowance())?.used, 3));
});

test("a keyset without getItems access falls back to one read per listing and stops asking", async t => {
    offlineEbayCredentials(t);
    const reset = new Date(Date.now() + 3600_000).toISOString();
    let bulk = 0, single = 0;
    t.mock.method(globalThis, "fetch", async (url: unknown) => {
        const address = String(url);
        if (address.includes("oauth2/token")) return Response.json({ access_token: "offline", expires_in: 3600 });
        if (address.includes("rate_limit")) return Response.json({ rateLimits: [{ apiName: "Browse", resources: [{ name: "buy.browse", rates: [
            { count: 0, limit: 5000, remaining: 5000, reset }] }] }] });
        const { pathname, searchParams } = new URL(address);
        if (searchParams.get("item_ids")) { bulk++; return Response.json({ errors: [{ errorId: 1100, message: "Insufficient permissions" }] }, { status: 403 }); }
        single++; return Response.json(item(decodeURIComponent(pathname.split("/").pop()!)));
    });
    await ebayUsage({ fresh: true });
    const read = (from: number) => withProviderContext({ searchId: "denied-fixture", browseMode: "interactive-card-search" }, () =>
        Promise.all(Array.from({ length: 5 }, (_, index) => getListingDetails(`v1|${from + index}|0`, { maxAgeHours: 0, signal: AbortSignal.timeout(5000) }))));
    assert.equal((await read(500)).length, 5);
    assert.deepEqual([bulk, single], [1, 5]);
    assert.equal((await read(600)).length, 5);
    assert.deepEqual([bulk, single], [1, 10], "the denial is remembered");
});
