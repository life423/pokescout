import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

for (const width of [390, 768, 1280]) test("Seller gallery Fit and pan at " + width, async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu"] });
    t.after(() => browser.close());
    const origin = new URL(server.resolvedUrls.local[0]).origin;
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width < 1000,
        reducedMotion: width === 390 ? "reduce" : "no-preference" });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => {
        const u = new URL(route.request().url());
        if (u.hostname === "i.ebayimg.com") return route.fulfill({ contentType: "image/svg+xml",
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600"><rect width="1200" height="1600" fill="gray"/></svg>' });
        return u.origin === origin ? route.continue() : route.abort();
    });
    await page.goto(origin + "/test/browser/gallery.html?swipe");
    const opener = page.getByRole("button", { name: "Enlarge seller photo 1" });
    await opener.click();
    const dialog = page.getByRole("dialog"), view = dialog.getByRole("region");
    const button = name => dialog.getByRole("button", { name });
    const zoomGroup = dialog.getByRole("group", { name: "Photo zoom" });
    async function checkZoom(text) {
        const name = text === "Fit" ? "Fit photo to view" : text + " zoom. Fit photo to view";
        assert.equal(await zoomGroup.getByRole("button", { name, exact: true }).innerText(), text);
        assert.equal(await zoomGroup.getByRole("status").textContent(), text === "Fit" ? "Photo fits the view" : "Zoom " + text);
    }
    async function check(index) {
        await dialog.getByText(index + " / 3", { exact: true }).waitFor();
        await view.locator("img").evaluate(img => img.decode());
        assert.match(await view.locator("img").getAttribute("src"), new RegExp("/" + ["front","back","detail"][index-1] + "/"));
    }
    await check(1);
    await checkZoom("Fit");
    await view.focus();
    if (width < 1000) {
        const session = await page.context().newCDPSession(page);
        const box = await view.boundingBox();
        const point = (dx, dy = 0, id = 1) => ({ id, x: box.x + box.width / 2 + dx, y: box.y + box.height / 2 + dy });
        const send = (type, ...touchPoints) => session.send("Input.dispatchTouchEvent", { type: "touch" + type, touchPoints });
        async function swipe(x, y = 0, end = "End") {
            await send("Start", point(0));
            await send("Move", point(x, y));
            await send(end);
        }
        await swipe(-110); await check(2);
        await swipe(110); await check(1);
        await swipe(110); await check(3);
        await swipe(-110); await check(1);
        await swipe(12); await swipe(-70, 110); await swipe(-110, 0, "Cancel");
        await send("Start", point(0));
        await send("Start", point(0), point(60, 0, 2));
        await send("Move", point(-100), point(-40, 0, 2));
        await send("End");
        await check(1);
        for (let i = 0; i < 3; i++) await button("Zoom in").click();
        await checkZoom("250%");
        const left = await view.evaluate(el => el.scrollLeft);
        await swipe(-80);
        await check(1);
        const panned = await view.evaluate(el => el.scrollLeft);
        assert.ok(panned > left);
        // Finish a second pan at rest before tapping Fit. Chrome can suppress
        // the click after an instantaneous simulated fling, even on the toolbar.
        await send("Start", point(0));
        await send("Move", point(60));
        await page.waitForTimeout(180);
        await send("End");
        await check(1);
        assert.ok(await view.evaluate(el => el.scrollLeft) < panned);
        await button("Fit photo to view").tap();
        await checkZoom("Fit");
        await send("Start", point(0));
        await send("Move", point(-100));
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await send("End");
        await opener.click(); await check(1);
    }
    await page.keyboard.press("ArrowRight"); await check(2);
    await button("Zoom in").press("Enter");
    await checkZoom("150%");
    if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: path.join(process.env.POKESCOUT_SHOTS, "gallery-zoom-" + width + ".png") });
    await button("Next seller photo").click(); await check(3);
    await checkZoom("Fit");
    await button("Previous seller photo").click(); await check(2);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.locator('[data-enlarge="1"]:focus').waitFor();
    assert.deepEqual(errors, []);
});
