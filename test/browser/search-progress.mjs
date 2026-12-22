import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

test("Find keeps a collector's condition and moves only newly kept photos to their own price", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    for (const width of [360, 390, 820, 1440, 2560]) {
        const page = await browser.newPage({ viewport: { width, height: 960 }, hasTouch: width < 1000 });
        const errors = [];
        page.setDefaultTimeout(4000);
        page.on("pageerror", error => { errors.push(error.message); t.diagnostic(error.message); });
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
                body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="max-width:1440px;margin:auto"></main>' });
            if (url.pathname === "/api/card-search/interpret") return route.fulfill({ status: 400, json: { error: "End of fixture" } });
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: false, searches: null, account: null, available: true } });
            if (url.pathname.startsWith("/favorites/")) return route.fulfill({ path: "client/public/favorites/base1-4.png" });
            return route.continue();
        });
        await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 15000 });
        await page.evaluate(async () => {
            const { React, createRoot, PriceRail } = await import("/test/browser/raw-fixture.jsx");
            const { App } = await import("/client/src/App.tsx");
            const { SearchProgress } = await import("/client/src/components/SearchProgress.tsx");
            const root = createRoot(document.getElementById("root"));
            root.render(React.createElement(App));
            const listings = [55, 35, 55, 55, 54.99, 12, 90].map((price, i) => ({
                id: "v1|" + i + "|0", image: "/favorites/base1-4.png", price, delivered: true
            }));
            window.progress = (states, hasPicks = false) => {
                const photos = listings.map((row, i) => ({ ...row, verdict: states[i] === "recheck" ? "busy" : states[i] ?? "busy",
                    kept: states[i] === "recheck", look: "condition" }));
                // A refreshed price snapshot can omit the thumbnail that the inspection row already loaded.
                const currentListings = listings.map((row, i) => states[i] === "recheck" ? { ...row, image: null } : row);
                root.render(React.createElement(SearchProgress, { stage: "assessing", graded: false, found: listings.length,
                    planned: listings.length, identified: 3, assessed: 2, matched: 3, photos, listings: currentListings, hasPicks, onStop() {} }));
            };
            window.finishRail = () => {
                const finalListings = listings.map((row, i) => ({ ...row, price: i === 6 ? 500 : row.price, delivered: i !== 5 }));
                root.render(React.createElement(PriceRail, { listings: finalListings, bestId: finalListings[6].id, finished: true, remaining: 0,
                    photos: finalListings.map(row => ({ ...row, verdict: "pass", look: "condition" })) }));
            };
        });
        const brand = page.getByRole("heading", { name: "Pokescout", exact: true });
        await brand.waitFor();
        assert.equal(await brand.evaluate(el => getComputedStyle(el).animationName), "none");
        const condition = page.getByRole("button", { name: /^Condition/ }).first();
        await condition.click();
        const group = page.locator('[data-option="condition"]');
        for (const label of ["Near mint", "Lightly played", "Moderately played", "Heavily played", "Damaged", "Exclude damaged", "Mint"]) {
            const pick = group.getByRole("button", { name: label, exact: true });
            if (width < 1000) await pick.tap();
            else await pick.press("Enter");
            assert.equal(await pick.getAttribute("aria-pressed"), "true");
            assert.ok((await pick.boundingBox()).height >= 44);
        }
        const capture = async name => {
            if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: "output/" + name + "-" + width + ".png" });
        };
        await capture("collector");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.locator("#card-name").fill("Poliwrath");
        await page.getByRole("button", { name: "New search", exact: true }).click();
        assert.match(await condition.innerText(), /Mint/);
        await page.locator("#card-name").fill("Ivysaur");
        const request = page.waitForRequest("**/api/card-search/interpret");
        await page.getByRole("button", { name: "Find deals" }).click();
        assert.equal((await request).postDataJSON().defaults.condition, "mint");

        const update = states => page.evaluate(states => window.progress(states), states);
        await page.mouse.move(width - 1, 959);
        await update([]);
        const row = page.locator("[data-photo-id]").first();
        await row.waitFor();
        await row.locator("img").evaluate(img => img.decode());
        await page.evaluate(() => Promise.all(document.getAnimations().filter(a =>
            Number.isFinite(a.effect.getTiming().iterations)).map(a => a.finished.catch(() => {}))));
        const flights = () => page.evaluate(() => document.getAnimations().filter(a => a.id === "price-rail-transfer").length);
        const axis = page.getByRole("region", { name: "Price rail" }).getByRole("img").locator(":scope > span").first();
        const baseline = await axis.boundingBox();
        // Capture the pickup before the source thumbnail starts settling back into its row.
        const from = await row.locator("img").boundingBox();
        // The first pass and the start of its condition check can arrive together.
        await update([width === 820 ? "recheck" : "pass", "unchecked", "fail"]);
        await page.waitForFunction(() => {
            const flight = document.getAnimations().find(a => a.id === "price-rail-transfer");
            if (!flight) return false;
            flight.pause();
            flight.currentTime = 0;
            window.flight = flight;
            return true;
        });
        const landing = page.locator('[data-kept-id="v1|0|0"] img');
        const start = await landing.boundingBox();
        assert.ok(Math.abs(start.x - from.x) < 3 && Math.abs(start.y - from.y) < 6,
            `starts on the checked photo at ${width}px: ${JSON.stringify({ from, start })}`);
        await page.evaluate(() => { window.flight.currentTime = 245; });
        const mid = await landing.boundingBox();
        await capture("transfer");
        await page.evaluate(() => window.flight.finish());
        const end = await landing.boundingBox();
        assert.ok(start.y < mid.y && mid.y < end.y && start.width > mid.width && mid.width > end.width);
        assert.deepEqual(await axis.boundingBox(), baseline, "the first card lands on a stationary axis");
        assert.equal(await page.locator("[data-kept-id]").count(), 1);
        await update(["recheck", "unchecked", "fail"]);
        await page.locator('[data-photo-id="v1|0|0"][data-verdict="busy"]').waitFor();
        assert.deepEqual(await landing.boundingBox(), end);
        await update(["pass", "unchecked", "fail"]);
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        assert.equal(await flights(), 0);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await update(["pass", "pass", "fail"]);
        await page.locator('[data-kept-id="v1|1|0"]').waitFor();
        assert.equal(await flights(), 0);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await capture("landed");
        // Even a cheaper copy at a crowded price leaves the landed photo and axis in place.
        if (width === 1440) {
            await update(["pass", "pass", "fail", "pass", "busy", "busy", "busy"]);
            await page.locator('[data-kept-id="v1|3|0"]').waitFor();
            await page.emulateMedia({ reducedMotion: "no-preference" });
            await update(["pass", "pass", "fail", "pass", "pass"]);
            const dot = page.locator('[data-kept-id="v1|4|0"]');
            await dot.waitFor();
            assert.equal(await flights(), 0);
            assert.equal((await dot.boundingBox()).width, 10);
            assert.deepEqual(await landing.boundingBox(), end);
            assert.deepEqual(await axis.boundingBox(), baseline);
        }
        await page.evaluate(() => window.finishRail());
        const crown = page.getByText("✓ Best deal $500", { exact: true });
        await crown.waitFor();
        assert.ok(await crown.evaluate(el => el.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth),
            "crowning the rightmost photo keeps the page inside the viewport");
        assert.deepEqual(errors, []);
        await page.close();
    }
});
