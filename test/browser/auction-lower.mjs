import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

const picture = process.env.POKESCOUT_LOWER_PICTURES;

test("auctions one condition lower are listed apart, below the matches or alone", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    for (const width of [360, 390, 1440]) {
        const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: picture ? 2 : 1 });
        page.setDefaultTimeout(5000);
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            return url.pathname === "/" ? route.fulfill({ contentType: "text/html",
                body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="max-width:1100px;margin:auto;padding:16px"></main>' }) : route.continue();
        });
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { AuctionResults } = await import("/client/src/components/auctions/AuctionResults.tsx");
            const card = (n, grade, price, worth, oneLower) => ({ id: `v1|10000000000${n}|0`, url: "https://www.ebay.com/itm/1", title: `Chansey 3/102 Base Set Holo (made-up listing ${n})`, image: null,
                endTime: new Date(Date.now() + n * 3_600_000).toISOString(), currentBid: price, bids: 1, nextBid: price + 1, shipping: 4.5, seller: "made_up", sellerFeedback: 100,
                grade, worth, predicted: worth * 0.91, aboveUsual: false, range: null, ...(oneLower && { oneLower }),
                evidence: { photoCondition: grade === "LP" ? "lightly-played" : "moderately-played", sellerCondition: null, quoteAt: new Date().toISOString(), bidCountKnown: true, hasCurrentBid: true, nextSource: "listing", forecast: "supported", salesUsed: 12, windowDays: 180 } });
            const root = createRoot(document.getElementById("root"));
            window.show = matching => root.render(React.createElement(AuctionResults, { cardLabel: "Chansey 3/102, lightly played or better",
                state: { status: "done", request: null, total: 3, found: 3, checked: 3, market: null, nextEndTime: null, stopped: null, error: null,
                    auctions: [...matching ? [card(1, "LP", 9, 20.5)] : [], card(2, "MP", 4, 15, true)] },
                onWindowChange() {}, onRetry() {}, onCheckMore() {}, onBuyNow() {} }));
            window.show(true);
        });
        const lower = page.getByRole("list", { name: "Worth a closer look, one condition lower" });
        await lower.waitFor();
        assert.equal(await lower.locator("article").count(), 1);
        assert.equal(await page.locator("article").count(), 2);
        assert.equal(await page.getByRole("heading", { name: "No matching auctions to show" }).count(), 0);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll at " + width);
        if (picture) await page.screenshot({ path: `${picture}/lower-${width}.png`, fullPage: true });
        await page.evaluate(() => window.show(false));
        await page.getByRole("heading", { name: "No matching auctions to show" }).waitFor();
        assert.equal(await lower.locator("article").count(), 1);
        await page.close();
    }
});
