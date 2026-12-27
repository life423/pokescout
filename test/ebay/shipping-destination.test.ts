import "../fixtures/isolated-data.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getProviderContext } from "../../server/lib/provider-context.ts";
import { test } from "../fixtures/search-context.ts";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BenchmarkEvidence } from "../../server/search/benchmark-evidence.ts";
import { getListingDetails } from "../../server/ebay/listings.ts";
import { offlineEbayCredentials, offlineBrowseLimits } from "../fixtures/ebay-credentials.ts";

test("Browse quotes shipping by destination and separates unknown shipping from free shipping across caches", async t => {
    offlineEbayCredentials(t);
    const original = process.env.EBAY_SHIP_TO_ZIP;
    t.after(() => {
        if (original === undefined) delete process.env.EBAY_SHIP_TO_ZIP;
        else process.env.EBAY_SHIP_TO_ZIP = original;
    });
    const id = "v1|shipping-quote-fixture|0";
    const item = { itemId: id, title: "Venusaur Base Set 15/102 Holo", itemWebUrl: "https://www.ebay.com/itm/123456789012",
        buyingOptions: ["FIXED_PRICE"], price: { value: "25", currency: "USD" } };
    const firstLocation = `contextualLocation=${encodeURIComponent("country=US,zip=10001")}`;
    const secondLocation = `contextualLocation=${encodeURIComponent("country=US,zip=90001")}`;
    const extendedLocation = `contextualLocation=${encodeURIComponent("country=US,zip=10002")}`;
    const startingLocation = `contextualLocation=${encodeURIComponent("country=US,zip=64106")}`;
    const calls: ["search" | "details", string | null][] = [];
    t.mock.method(globalThis, "fetch", async (input: unknown, request?: RequestInit) => {
        const address = String(input);
        if (address.includes("oauth2/token")) return Response.json({ access_token: "offline", expires_in: 3600 });
        if (address.includes("rate_limit")) return offlineBrowseLimits();
        assert.match(new URL(address).pathname, /\/buy\/browse\/v1\/(?:item_summary\/search|item\/)/);
        const location = new Headers(request?.headers).get("X-EBAY-C-ENDUSERCTX");
        const route = address.includes("item_summary/search") ? "search" : "details";
        calls.push([route, location]);
        const quote = (value: string, currency = "USD") => ({ value, currency });
        const options = [{ shippingCost: quote("0", "CAD") }, { shippingCost: quote("0"), shippingCostType: "CALCULATED",
            shipToLocationUsedForEstimate: { country: "US", postalCode: "70001" } }];
        if (location === firstLocation) options.push({ shippingCost: quote("8.50"), shippingCostType: "CALCULATED",
            shipToLocationUsedForEstimate: { country: "US", postalCode: "1***1" } });
        if (location === secondLocation) options.push({ shippingCost: quote("0"), shippingCostType: "FIXED",
            shipToLocationUsedForEstimate: { country: "US" } });
        if (location === extendedLocation) options.push({ shippingCost: quote("9.25"), shippingCostType: "CALCULATED",
            shipToLocationUsedForEstimate: { country: "US", postalCode: "1***2" } });
        const response = { ...item, shippingOptions: options };
        return Response.json(route === "search" ? { total: 1, itemSummaries: [response] } : response);
    });
    const readShipping = async () => [(await getListingDetails(id)).shipping];

    process.env.EBAY_SHIP_TO_ZIP = " 10001-invalid ";
    assert.deepEqual(await readShipping(), [null]);
    delete process.env.EBAY_SHIP_TO_ZIP;
    assert.deepEqual(await readShipping(), [null]);
    process.env.EBAY_SHIP_TO_ZIP = " 10001 ";
    assert.deepEqual(await readShipping(), [8.5]);
    process.env.EBAY_SHIP_TO_ZIP = "90001";
    assert.deepEqual(await readShipping(), [0]);
    process.env.EBAY_SHIP_TO_ZIP = "10002-1234";
    assert.deepEqual(await readShipping(), [9.25]);
    process.env.EBAY_SHIP_TO_ZIP = "10001";
    assert.deepEqual(await readShipping(), [8.5]);
    delete process.env.EBAY_SHIP_TO_ZIP;
    assert.deepEqual(await readShipping(), [null]);
    assert.deepEqual(calls, [startingLocation, firstLocation, secondLocation, extendedLocation].map(location => ["details", location]));
});

import { readSellerPage, sellerWords, SELLER_PAGE_CAP, shippingQuote, getFinalistDetails, rememberSearchSummaries, recoverFinalistQuote, searchSummaryDetails } from "../../server/ebay/listings.ts";
import { listingSourceFingerprint } from "../../server/search/listing-source.ts";
import { pageQuoteStats } from "../../server/search/card-search.ts";

async function checkRecovery(t: import("node:test").TestContext, shipping: number) {
    offlineEbayCredentials(t);
    const original = process.env.EBAY_SHIP_TO_ZIP;
    t.after(() => { if (original == null) delete process.env.EBAY_SHIP_TO_ZIP; else process.env.EBAY_SHIP_TO_ZIP = original; });
    process.env.EBAY_SHIP_TO_ZIP = "10001";
    const photo = (key: string) => ({ imageUrl: "https://i.ebayimg.com/images/g/" + key + "/s-l1600.jpg" });
    const usd = (value: string) => ({ value, currency: "USD" });
    const base = { title: "Fossil Moltres", itemWebUrl: "https://www.ebay.com/itm/123456789012", buyingOptions: ["FIXED_PRICE"],
        price: usd("12"), image: photo("front"), additionalImages: [photo("back")] };
    let calls = 0;
    let live: unknown;
    t.mock.method(globalThis, "fetch", async (input: unknown) => {
        if (String(input).includes("oauth2/token")) return Response.json({ access_token: "offline", expires_in: 3600 });
        if (String(input).includes("rate_limit")) return offlineBrowseLimits();
        assert.match(String(input), /browse\/v1\/item\//);
        calls++;
        return Response.json(live);
    });
    const signal = new AbortController().signal;
    const cases = [{}, { price: usd("13") }, { additionalImages: [photo("back"), photo("extra")] },
        { shippingOptions: [] }, { estimatedAvailabilities: [{ estimatedAvailabilityStatus: "OUT_OF_STOCK" }] }];
    for (const [index, change] of cases.entries()) {
        const id = "v1|12345678901" + index + "|0";
        const item = { ...base, itemId: id };
        live = { ...item, shippingOptions: [{ shippingCost: usd(String(shipping)) }], estimatedAvailabilities: [{ estimatedAvailabilityStatus: "IN_STOCK", estimatedAvailableQuantity: index === 0 ? 4 : 1 }], description: "<p>Stock photo.</p><p>Card is near mint</p>", ...change };
        await rememberSearchSummaries([item]);
        const held = (await searchSummaryDetails(id))!;
        assert.equal(held.shipping, null);
        const recovered = await recoverFinalistQuote(id, listingSourceFingerprint(held), signal);
        await rememberSearchSummaries([item]);
        if (!index) {
            assert.equal(recovered?.shipping, shipping);
            assert.equal(recovered?.copies, 4, "how many are for sale");
            assert.equal(recovered?.otherCopy, true, "the seller's own words");
            assert.equal((await searchSummaryDetails(id))?.shipping, shipping);
            assert.equal((await recoverFinalistQuote(id, listingSourceFingerprint(held), signal, true))?.shipping, shipping, "a listing already read isn't read again");
            assert.equal((await getFinalistDetails(id, signal)).shipping, shipping);
            const script = `
                import { withProviderContext } from "./server/lib/provider-context.ts";
                import { searchSummaryDetails } from "./server/ebay/listings.ts";
                globalThis.fetch = () => { throw Error("restoring a quote cannot contact eBay"); };
                const row = await withProviderContext({ searchId: process.argv[1] }, () => searchSummaryDetails(process.argv[2]));
                console.log(JSON.stringify([row?.shipping, row?.price, row?.availability]));
            `;
            const restored = await promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "--eval",
                script, getProviderContext().searchId!, id], { env: { ...process.env, POKEMON_FLIPPER_STORAGE: "file" } });
            assert.deepEqual(JSON.parse(restored.stdout.trim()), [shipping, 12, "ACTIVE"]);
            await rememberSearchSummaries([{ ...item, price: usd("15") }]);
            assert.equal((await searchSummaryDetails(id))?.shipping, null);
        } else {
            assert.equal(recovered, null);
            assert.equal((await searchSummaryDetails(id))?.shipping, null);
        }
        assert.equal(calls, index + 1);
    }
}

test("unknown totals recover once across duplicate pages and final validation, but changed evidence fails closed", t => checkRecovery(t, 3));
test("a copy with a known delivery cost is opened only when its condition box is wanted", async t => {
    offlineEbayCredentials(t);
    const original = process.env.EBAY_SHIP_TO_ZIP;
    t.after(() => { if (original == null) delete process.env.EBAY_SHIP_TO_ZIP; else process.env.EBAY_SHIP_TO_ZIP = original; });
    process.env.EBAY_SHIP_TO_ZIP = "10001";
    const id = "v1|123456789098|0", usd = (value: string) => ({ value, currency: "USD" }), photo = (key: string) => ({ imageUrl: `https://i.ebayimg.com/images/g/${key}/s-l1600.jpg` });
    const item = { itemId: id, title: "Fossil Moltres", itemWebUrl: "https://www.ebay.com/itm/123456789098", buyingOptions: ["FIXED_PRICE"], price: usd("12"), image: photo("front"), additionalImages: [photo("back")],
        shippingOptions: [{ shippingCost: usd("3") }], condition: "Ungraded", conditionId: "4000" };
    let calls = 0;
    t.mock.method(globalThis, "fetch", async (input: unknown) => {
        if (String(input).includes("oauth2/token")) return Response.json({ access_token: "offline", expires_in: 3600 });
        if (String(input).includes("rate_limit")) return offlineBrowseLimits();
        calls++;
        return Response.json({ ...item, estimatedAvailabilities: [{ estimatedAvailabilityStatus: "IN_STOCK", estimatedAvailableQuantity: 1 }],
            conditionDescriptors: [{ name: "Card Condition", values: [{ content: "Lightly played (Excellent)" }] }] });
    });
    await rememberSearchSummaries([item]);
    const held = (await searchSummaryDetails(id))!, signal = new AbortController().signal;
    assert.equal((await recoverFinalistQuote(id, listingSourceFingerprint(held), signal))?.shipping, 3);
    assert.equal(calls, 0);
    assert.match((await recoverFinalistQuote(id, listingSourceFingerprint(held), signal, true))!.cardCondition!, /Lightly played/);
    assert.match((await searchSummaryDetails(id))!.cardCondition!, /Lightly played/);
    assert.equal(calls, 1);
});
test("confirmed free shipping replaces unknown delivery and survives duplicate pages, final validation and restart", t => checkRecovery(t, 0));

test("the observed finalist reuses the genuine recovery receipt and its original time", async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "recovery-evidence-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const capture = new BenchmarkEvidence(getProviderContext().searchId!, "new", root);
    await capture.run(() => checkRecovery(t, 0));
    await capture.finish();
    const folder = path.join(root, capture.segment);
    const manifest = JSON.parse(await fs.readFile(path.join(folder, "manifest.json"), "utf8"));
    const first = async (kind: string) => {
        const entry = manifest.records.find((row: {kind: string}) => row.kind === kind);
        return JSON.parse(await fs.readFile(path.join(folder, entry.sequence + ".json"), "utf8"));
    };
    const recovery = await first("quote-recovery"), finalist = await first("finalist");
    assert.equal(recovery.source, "getItem");
    assert.equal(finalist.source, "reused-getItem");
    assert.equal(finalist.shipping, 0);
    assert.equal(finalist.listingId, recovery.returnedId);
    assert.ok(Number.isFinite(Date.parse(finalist.retrievedAt)));
    assert.equal(finalist.retrievedAt, recovery.retrievedAt);
});

test("shipping counters distinguish masked, mismatched and unconfirmed calculated estimates without destination data", () => {
    const items = ["1****", "90001", undefined, "*****", "10001-1234"].map(postalCode => ({
        itemId: "private", title: "private", price: { value: "10", currency: "USD" },
        shippingOptions: [{ shippingCostType: "CALCULATED", shippingCost: { value: "0", currency: "USD" },
            shipToLocationUsedForEstimate: { country: "US", postalCode } }],
    }));
    assert.deepEqual(pageQuoteStats(items, "10001"), { summaries: 5, priced: 2, unpriced: 3,
        dropped: { "postal-mismatch-different-first": 1, "calculated-no-echo": 2 } });
});

test("a flat rate stands whatever ZIP eBay names, while a calculated quote must be for ours", () => {
    const quote = (shippingCostType: string, postalCode?: string, country = "US") => shippingQuote({ shippingOptions: [{ shippingCostType,
        shippingCost: { value: "4.50", currency: "USD" }, shipToLocationUsedForEstimate: { country, postalCode } }] }, "10001");
    assert.equal(quote("FIXED", "90001"), 4.5);
    assert.equal(quote("FIXED"), 4.5);
    assert.equal(quote("FIXED", "90001", "CA"), null);
    assert.equal(quote("CALCULATED", "90001"), null);
    assert.equal(shippingQuote({ buyingOptions: ["AUCTION"], shippingOptions: [{ shippingCostType: "FIXED", shippingCost: { value: "4.50", currency: "USD" },
        shipToLocationUsedForEstimate: { country: "US", postalCode: "90001" } }] }, "10001"), null, "bids need a quote for our own ZIP");
    assert.equal(quote("CALCULATED", "10001"), 4.5);
});

test("a search opens a few seller pages at most, keeps their delivery cost and leaves out condition words", async t => {
    offlineEbayCredentials(t);
    const original = process.env.EBAY_SHIP_TO_ZIP;
    t.after(() => { if (original == null) delete process.env.EBAY_SHIP_TO_ZIP; else process.env.EBAY_SHIP_TO_ZIP = original; });
    process.env.EBAY_SHIP_TO_ZIP = "10001";
    const photo = (key: string) => ({ imageUrl: "https://i.ebayimg.com/images/g/" + key + "/s-l1600.jpg" });
    const item = (index: number) => ({ itemId: "v1|22345678901" + index + "|0", title: "Chansey", itemWebUrl: "https://www.ebay.com/itm/223456789012", buyingOptions: ["FIXED_PRICE"],
        price: { value: "12", currency: "USD" }, image: photo("front" + index), additionalImages: [photo("back" + index)] });
    let calls = 0;
    t.mock.method(globalThis, "fetch", async (input: unknown) => {
        if (String(input).includes("oauth2/token")) return Response.json({ access_token: "offline", expires_in: 3600 });
        if (String(input).includes("rate_limit")) return offlineBrowseLimits();
        const id = decodeURIComponent(String(input).split("/item/")[1]!);
        return Response.json({ ...item(calls++), itemId: id, shippingOptions: [{ shippingCostType: "FIXED", shippingCost: { value: "4", currency: "USD" } }],
            estimatedAvailabilities: [{ estimatedAvailabilityStatus: "IN_STOCK" }], localizedAspects: [{ name: "Set", value: "Base Set" }],
            description: "<style>p{}</style><p>Near mint Chansey &amp; sleeve</p>" });
    });
    const items = Array.from({ length: SELLER_PAGE_CAP + 1 }, (_, index) => item(index));
    await rememberSearchSummaries(items);
    const read = async (index: number) => readSellerPage(items[index]!.itemId, listingSourceFingerprint((await searchSummaryDetails(items[index]!.itemId))!));
    const first = await read(0);
    assert.equal(first?.details.aspects.Set, "Base Set");
    assert.equal(first?.words, "Chansey sleeve");
    assert.equal((await searchSummaryDetails(items[0]!.itemId))?.shipping, 4);
    assert.ok(await read(0), "an opened page is read again without a call");
    assert.equal(calls, 1);
    for (let index = 1; index < SELLER_PAGE_CAP; index++) assert.ok(await read(index));
    assert.equal(await read(SELLER_PAGE_CAP), null);
    assert.equal(calls, SELLER_PAGE_CAP);
    assert.equal(sellerWords(undefined), "");
});
