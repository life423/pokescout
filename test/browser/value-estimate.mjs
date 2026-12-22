import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// Pokescout's line on the Value graph, over made-up data (value-estimate-fixture.jsx answers every request itself).
test("the Value graph draws Pokescout's estimate with gaps and reads each day by keyboard and touch", async t => {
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
    const pieces = page => page.locator("[data-evidence]").evaluateAll(all => all.map(piece => [piece.dataset.evidence, piece.dataset.from, piece.dataset.to]));

    await t.test("both source lines stay whole and Pokescout's breaks at each gap", async () => {
        const { page } = await open("full");
        for (const line of ["line", "ebayLine"]) {
            const drawn = page.locator(`polyline[class*="${line}"]:not([data-evidence] *)`);
            assert.equal(await drawn.count(), 1);
            assert.equal(await drawn.evaluate(element => getComputedStyle(element).strokeDasharray), "none");
        }
        const drawn = (await pieces(page)).sort((a, b) => a[1].localeCompare(b[1]));
        assert.equal(drawn.at(-1)[0], "offers");
        assert.equal(drawn.at(-1)[2], "2026-12-20");
        for (const [from, to] of [["2026-10-20", "2026-10-23"], ["2026-11-17", "2026-11-26"]])
            assert.ok(drawn.every(([, start, end]) => end < from || start > to), `nothing is drawn from ${from} to ${to}`);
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
        assert.match(await reading(), /^Nov 26, Lightly Played\. No Pokescout estimate\. eBay \$/);
        assert.match(await tip.innerText(), /No Pokescout estimate/);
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

    await t.test("sparse, ended and empty histories draw only the days they have, at every width", async () => {
        for (const [kind, expected] of [["sparse", [["offers", "2026-10-31", "2026-10-31"], ["offers", "2026-12-17", "2026-12-17"], ["sales", "2026-10-03", "2026-10-03"], ["sales", "2026-11-26", "2026-11-27"], ["sales", "2026-12-15", "2026-12-16"]]], ["ended", 2], ["none", []]]) {
            const { page } = await open(kind);
            const drawn = (await pieces(page)).sort((a, b) => a.join().localeCompare(b.join()));
            if (Array.isArray(expected)) assert.deepEqual(drawn, expected); else assert.equal(drawn.length, expected);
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
