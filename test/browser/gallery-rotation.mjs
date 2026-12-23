// Run with Google Chrome installed: npm run test:gallery
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

test("a zoomed slab label stays visible through rotation and Fit restores the whole photo", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const photo = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600"><rect width="1200" height="1600" fill="gray"/><text x="280" y="230" font-size="64">BGS 8</text></svg>';
    for (const [width, height] of [[320, 568], [768, 1024]]) {
        await t.test(`portrait → landscape → portrait at ${width} × ${height}`, async () => {
            const page = await browser.newPage({ viewport: { width, height } });
            try {
                await page.route("**/*", route => {
                    const url = new URL(route.request().url());
                    if (url.hostname === "i.ebayimg.com") return route.fulfill({ contentType: "image/svg+xml", body: photo });
                    return url.origin === new URL(origin).origin ? route.continue() : route.abort();
                });
                await page.goto(new URL("test/browser/gallery.html", origin).href);
                await page.getByRole("button", { name: "Enlarge seller photo 1" }).click();
                const dialog = page.getByRole("dialog");
                const viewer = dialog.getByRole("region");
                const fit = dialog.getByRole("button", { name: "Fit photo to view" });
                await viewer.locator("img").evaluate(img => img.decode());
                for (let i = 0; i < 4; i++) await dialog.getByRole("button", { name: "Zoom in" }).click();
                // Center the printed label, away from both the center and the scroll limits.
                await viewer.evaluate(el => {
                    el.scrollTo(el.scrollWidth * 0.4 - el.clientWidth / 2, el.scrollHeight * 0.22 - el.clientHeight / 2);
                });
                await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                for (const size of [{ width: height, height: width }, { width, height }]) {
                    await page.setViewportSize(size);
                    await page.waitForFunction(() => {
                        const el = document.querySelector("dialog [role=region]");
                        const x = (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth;
                        const y = (el.scrollTop + el.clientHeight / 2) / el.scrollHeight;
                        return Math.abs(x - 0.4) < 0.005 && Math.abs(y - 0.22) < 0.005;
                    }, undefined, { timeout: 3000 });
                    assert.equal(await fit.innerText(), "300%");
                }
                await fit.click();
                await page.waitForFunction(() => {
                    const el = document.querySelector("dialog [role=region]");
                    return el.scrollWidth === el.clientWidth && el.scrollHeight === el.clientHeight;
                });
                assert.equal(await fit.innerText(), "Fit");
                // The Android Back button closes the photo and nothing behind it.
                assert.equal(await page.evaluate(() => window.__pokescoutBack()), true);
                await dialog.waitFor({ state: "hidden" });
            } finally { await page.close(); }
        });
    }
});
