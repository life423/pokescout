import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// Pokescout's line on the Value graph, over made-up data (value-estimate-fixture.jsx answers every request itself).
test("the Value graph draws Pokescout's estimate as one unbroken line and reads each day by keyboard and touch", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0], errors = [], calls = [];
    const open = async (kind, options) => {
        const page = await browser.newPage({ reducedMotion: "reduce", ...options });
        page.setDefaultTimeout(7000);
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin === new URL(origin).origin && !url.pathname.startsWith("/api/")) return route.continue();
            calls.push(url.href);
            return route.abort();
        });
        await page.goto(new URL("/test/browser/value-estimate.html?case=" + kind, origin).href);
        const chart = page.getByRole("slider", { name: /Lightly Played prices by day/ });
        await chart.waitFor();
        return { page, chart, reading: () => chart.getAttribute("aria-valuetext"), tip: page.locator("figure [data-side]") };
    };

    await t.test("all three lines are solid and unbroken", async () => {
        const { page, chart } = await open("full");
        const days = Number(await chart.getAttribute("aria-valuemax")) + 1;
        // One polyline each, with a point for every day of the chart, and one entry each in the legend.
        for (const line of ["line", "ebayLine", "pokescoutLine"]) {
            const drawn = page.locator(`polyline[class*="${line}"]`);
            assert.equal(await drawn.count(), 1, line);
            assert.equal(await drawn.evaluate(element => getComputedStyle(element).strokeDasharray), "none");
            assert.equal(await drawn.evaluate(element => element.points.numberOfItems), days, line);
        }
        assert.equal(await page.locator("polyline").count(), 3);
        assert.equal(await page.locator("figure > p").getByText("Pokescout").count(), 1);
        for (const name of ["eBay", "TCGplayer", "Pokescout"]) assert.equal(await page.locator("svg text").getByText(name, { exact: true }).count(), 1);
    });

    await t.test("the arrow keys, Home, End and Escape move the tooltip", async () => {
        const { page, chart, reading, tip } = await open("full");
        await chart.focus();
        assert.match(await reading(), /^Dec 20, Lightly Played\. Pokescout estimate \$[\d.]+, Backed by 3 checked live offers\./);
        assert.match(await tip.innerText(), /^Dec 20 · Lightly Played\s+Pokescout estimate \$[\d.]+\s+Backed by 3 checked live offers/);
        for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowLeft");
        assert.match(await reading(), /^Dec 10, .*Recent sales only/);
        for (let i = 0; i < 14; i++) await page.keyboard.press("ArrowLeft");
        assert.match(await reading(), /^Nov 26, Lightly Played\. Pokescout estimate \$[\d.]+, No new estimate, kept from Nov 16\. eBay \$/);
        assert.match(await tip.innerText(), /No new estimate, kept from Nov 16/);
        await page.keyboard.press("Home");
        assert.equal(await chart.getAttribute("aria-valuenow"), "0");
        await page.keyboard.press("End");
        assert.equal(await chart.getAttribute("aria-valuenow"), await chart.getAttribute("aria-valuemax"));
        await page.keyboard.press("Escape");
        assert.equal(await tip.count(), 0);
    });

    await t.test("a tap reads a day, stays after the finger lifts and moves nothing", async () => {
        const { page, chart, reading, tip } = await open("full", { hasTouch: true, viewport: { width: 390, height: 844 } });
        await chart.scrollIntoViewIfNeeded();
        const figure = page.locator("figure"), height = (await figure.boundingBox()).height;
        await chart.tap({ position: { x: 60, y: 80 } });
        const first = await reading();
        await chart.tap({ position: { x: 200, y: 80 } });
        assert.notEqual(await reading(), first);
        assert.ok(await tip.isVisible());
        assert.equal((await figure.boundingBox()).height, height);
        const [box, tipBox] = [await chart.boundingBox(), await tip.boundingBox()];
        assert.ok(tipBox.y >= box.y + box.height, "the tooltip sits below the chart, clear of the finger");
    });

    await t.test("sparse and ended histories still give one whole line, and no estimates give none, at every width", async () => {
        for (const kind of ["sparse", "ended", "none"]) {
            const { page, chart } = await open(kind);
            const line = page.locator('polyline[class*="pokescoutLine"]');
            assert.equal(await line.count(), kind === "none" ? 0 : 1);
            if (kind !== "none") assert.equal(await line.evaluate(element => element.points.numberOfItems), Number(await chart.getAttribute("aria-valuemax")) + 1);
            assert.equal(await page.getByText("No Pokescout estimate in this range").count(), kind === "none" ? 1 : 0);
            for (const width of [360, 390, 820, 1440, 2560]) {
                await page.setViewportSize({ width, height: 900 });
                assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), kind + " " + width);
            }
        }
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(calls, [], "the fixture never reaches a server");
});
