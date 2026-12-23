import path from "node:path";
import { once } from "node:events";
import assert from "node:assert/strict";
import { startSpendingLease, requireSpendingLease, spendingLeaseSettled } from "../../server/lib/spending-lease.ts";
import { DATA_DIR } from "../../server/lib/paths.ts";
import { createSearchBrowseBudget, EbaySearchCapError } from "../../server/ebay/search-budget.ts";
import { reserveDailyBrowseCall } from "../../server/ebay/daily-budget.ts";
import { createPriceResearchBudget, PriceResearchBudgetError } from "../../server/pricing/research-budget.ts";
import { createAiSpendingGuard, SearchCostLimitError, reserveRawRequestUsd } from "../../server/ai/spending.ts";
import { requireLiveProvider, requireLiveAi } from "../../server/lib/saved-provider-evidence.ts";
import { loadListingImages } from "../../server/search/listing-images.ts";

globalThis.fetch = async () => { throw new Error("Network forbidden in offline budget tests"); };
const mode = process.argv[2];
const searchId = "a1e2c341-0f3b-4a7e-8c6d-2b1a0e9f8d7c";
const browse = createSearchBrowseBudget({ directory: path.join(DATA_DIR, "ebay-search-budgets") });
const prices = createPriceResearchBudget({ directory: path.join(DATA_DIR, "price-research-budgets") });
const ai = createAiSpendingGuard({ directory: DATA_DIR, holdWaitMs: 0 });
const body = { model: "gpt-6-luna", max_output_tokens: 16_000 };
const price = () => prices.reserve("/cards/1", { searchId, creditCap: 121 });
const openai = () => ai.reserve(body, { searchId, rawSearch: true }, "compare");
const ebay = () => browse.reserve(searchId, async () => { await reserveDailyBrowseCall(null); });

if (mode === "ephemeral") {
    assert.equal(startSpendingLease(), false);
    await assert.rejects(requireLiveAi(), /SPENDING DISABLED/);
    assert.throws(() => requireLiveProvider("OPENAI"), /SPENDING DISABLED/);
} else if (mode === "race") {
    const totals = { ebay: 0, price: 0, ai: 0, usd: reserveRawRequestUsd(body) };
    for (let i = 0; i < 32; i++) {
        try { await ebay(); totals.ebay++; }
        catch (e) { if (!(e instanceof EbaySearchCapError)) throw e; break; }
    }
    for (let i = 0; i < 122; i++) {
        try { await price(); totals.price++; }
        catch (e) { if (!(e instanceof PriceResearchBudgetError && e.reason === "LIMIT")) throw e; break; }
    }
    for (let i = 0; i < 40; i++) {
        try { await openai(); totals.ai++; }
        catch (e) { if (!(e instanceof SearchCostLimitError)) throw e; break; }
    }
    console.log(JSON.stringify(totals));
} else if (mode === "restart") {
    assert.equal((await reserveDailyBrowseCall(null, { consume: false })).used, 30);
    assert.equal((await browse.status(searchId))?.used, 30);
    await assert.rejects(ebay(), EbaySearchCapError);
    await assert.rejects(price(), { reason: "LIMIT" });
    await assert.rejects(openai(), SearchCostLimitError);
    assert.ok((await ai.summary(searchId)).committedUsd <= 0.25);
} else {
    if (mode === "standby") {
        const start = once(process, "message");
        process.send!("ready");
        assert.equal((await start)[0], "start");
    }
    const acquired = startSpendingLease();
    if (mode === "standby") {
        assert.equal(acquired, false);
        let calls = 0;
        for (const provider of ["EBAY", "OPENAI", "PKMNPRICES"] as const)
            assert.throws(() => requireLiveProvider(provider), /SPENDING DISABLED/);
        await assert.rejects(loadListingImages(["https://i.ebayimg.com/images/g/fixture/s-l225.jpg"], undefined, {
            tolerateFailures: true, fetch: async () => { calls++; throw new Error("unowned photo fetch"); },
        }), /SPENDING DISABLED/);
        for (const reserve of [ebay, price, openai]) {
            await assert.rejects(async () => { await reserve(); calls++; }, /SPENDING DISABLED/);
        }
        process.send!({ calls });
        // A bounded or abandoned wait ends without authorizing anything.
        await spendingLeaseSettled({ timeoutMs: 300 });
        await spendingLeaseSettled({ signal: AbortSignal.timeout(300) });
        assert.throws(requireSpendingLease, /SPENDING DISABLED/);
        void spendingLeaseSettled().then(() => { requireSpendingLease(); process.send!("acquired"); });
    } else {
        assert.equal(acquired, true);
        requireSpendingLease();
        process.send!("acquired");
    }
    process.on("message", async message => {
        if (message !== "check-loss") return process.exit(0);
        let requests = 0;
        await Promise.all(Array.from({ length: 22 }, (_, i) => assert.rejects(i % 2 ? requireLiveAi()
            : loadListingImages(["https://i.ebayimg.com/images/g/fixture/s-l225.jpg"], undefined, {
                tolerateFailures: true, fetch: async () => { requests++; throw new Error("lost lease"); },
            }), /SPENDING DISABLED/)));
        assert.equal(requests, 0);
        assert.throws(requireSpendingLease, /SPENDING DISABLED/);
        assert.equal(startSpendingLease(), false);
        // A lost lease never comes back, so nothing waits for it.
        const asked = Date.now();
        await spendingLeaseSettled();
        assert.ok(Date.now() - asked < 1000);
        process.send!("disabled");
    });
}
