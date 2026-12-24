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
    const open = async (kind, options, role = "slider") => {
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
        const chart = page.getByRole(role, { name: /Lightly Played prices/ });
        await chart.waitFor();
        return { page, chart, reading: () => chart.getAttribute("aria-valuetext"), tip: page.locator("figure [data-side]") };
    };

    await t.test("all three lines are solid and unbroken", async () => {
        const { page, chart } = await open("full");
        const days = Number(await chart.getAttribute("aria-valuemax")) + 1;
        // The estimate starts 88 days back. The dense sample for the two sources starts 83 days back.
        assert.equal(days, 89);
        for (const [line, span] of [["line", 84], ["ebayLine", 84], ["pokescoutLine", days]]) {
            const drawn = page.locator(`polyline[class*="${line}"]`);
            assert.equal(await drawn.count(), 1, line);
            assert.equal(await drawn.evaluate(element => getComputedStyle(element).strokeDasharray), "none");
            assert.equal(await drawn.evaluate(element => element.points.numberOfItems), span, line);
        }
        assert.equal(await page.locator("polyline").count(), 3);
        // Each line is named once, at its end, with its latest price. Nothing else needs a key.
        assert.equal(await page.locator("figure > p").getByText("Pokescout").count(), 0);
        for (const name of ["eBay sold", "TCGplayer", "Pokescout"]) assert.match(await page.locator("svg text").filter({ hasText: name }).textContent(), /\$[\d,.]+$/);
        assert.equal(await page.locator("svg rect").count(), 0, "how often it sells is a sentence, not bars");
        assert.match(await page.locator("figure > p").first().innerText(), /^Sells about .+\. Last sold today\.$/);
    });

    await t.test("auctions and Buy It Now are two named lines from the same sales, and the chart keeps its place", async () => {
        for (const width of [360, 390, 820, 1440, 2560]) {
            const { page, chart, reading } = await open("types", { viewport: { width, height: 900 } });
            const place = () => page.locator("figure").evaluate(element => { const box = element.getBoundingClientRect(); return [Math.round(box.top + scrollY), Math.round(box.height)]; });
            const before = await place();
            await page.getByRole("button", { name: "Auction vs Buy It Now" }).click();
            assert.equal(await page.locator("polyline").count(), 2);
            for (const [name, id] of [["Buy It Now", "ebay"], ["Auction", "auction"]]) assert.match(await page.locator(`svg text[data-line="${id}"]`).textContent(), new RegExp("^" + name + "\\$\\d+$"));
            assert.match(await page.locator("figure > p").first().innerText(), /^Auctions sell for about \$\d+ less than Buy It Now\.$/);
            await chart.press("End");
            assert.match(await reading(), /^Dec 20, Lightly Played\. Buy It Now \$[\d.]+, 27 sales so far\. Auction \$[\d.]+, 9 sales so far$/);
            assert.deepEqual(await place(), before, "nothing below the chart moves");
            await page.getByRole("button", { name: "Market price" }).click();
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "width " + width);
            // An accepted offer says Buy It Now; a sale of unknown kind says nothing.
            await page.getByRole("button", { name: /^Show all/ }).click();
            const list = page.getByRole("tabpanel", { name: "eBay sales" });
            assert.equal(await list.getByText("Auction", { exact: true }).count(), 9);
            assert.equal(await list.getByText("Buy It Now", { exact: true }).count(), 27);
            assert.equal(await list.getByText(/offer/i).count(), 0);
            await page.close();
        }
    });

    await t.test("too few auctions draw no line, and mixed conditions ask for one", async () => {
        const { page } = await open("few-auctions");
        await page.getByRole("button", { name: "Auction vs Buy It Now" }).click();
        await page.getByText("Only 3 auction sales so far. A line needs 5.").waitFor();
        assert.equal(await page.locator("polyline").count(), 1);
        await page.getByRole("button", { name: "Any condition", exact: true }).click();
        await page.getByText(/^Choose a condition or grade above to compare/).waitFor();
        assert.equal(await page.locator("polyline").count(), 0);
        await page.close();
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
        const hint = page.getByText("Touch the chart to read a day."), hintBox = await hint.boundingBox();
        assert.ok(hintBox.height < 32, "the hint is one line: " + hintBox.height);
        const sources = page.getByRole("heading", { name: "Sources" }), place = () => sources.evaluate(element => element.getBoundingClientRect().top + scrollY), before = await place();
        await chart.tap({ position: { x: 60, y: 80 } });
        const first = await reading();
        await chart.tap({ position: { x: 200, y: 80 } });
        assert.notEqual(await reading(), first);
        assert.ok(await tip.isVisible());
        assert.equal((await figure.boundingBox()).height, height);
        const [box, tipBox] = [await chart.boundingBox(), await tip.boundingBox()];
        assert.ok(tipBox.y >= box.y + box.height, "the tooltip sits below the chart, clear of the finger");
        assert.ok(tipBox.x >= 0 && tipBox.x + tipBox.width <= 390, "the tooltip stays on the screen");
        assert.equal(await place(), before, "a reading moves nothing below the chart");
        // The reading lies over what is below the chart on a phone, so scrolling on puts it away.
        await tip.waitFor();
        await page.evaluate(() => window.scrollBy(0, 60));
        await tip.waitFor({ state: "detached" });
        await chart.tap({ position: { x: 200, y: 80 } });
        await tip.waitFor();
        await page.locator("figcaption").tap();
        assert.equal(await tip.count(), 0, "a tap anywhere else puts the reading away");
        await hint.waitFor({ state: "visible" });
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
    await t.test("the Value response supplies the LP estimate across ranges and source tabs, isolated from Any and PSA", async () => {
        const { page, chart, reading } = await open("response");
        const points = page.locator('polyline[class*="pokescoutLine"]');
        const figure = page.locator("figure");
        const choose = name => page.getByRole("button", { name, exact: true }).click();
        await chart.focus();
        await chart.press("End");
        assert.match(await reading(), /^Dec 20, Lightly Played\. Pokescout estimate \$409\.15, 2 sales · Last sold Dec 16/);
        await chart.press("ArrowRight");
        assert.equal(await chart.getAttribute("aria-valuenow"), await chart.getAttribute("aria-valuemax"));
        assert.doesNotMatch(await reading(), /Dec 21|9,500/);
        await chart.press("ArrowLeft");
        assert.match(await reading(), /Dec 19, .*\$381\.25, No new estimate, kept from Oct 31/);
        for (const [label, days] of [["30D", 31], ["180D", 51], ["1Y", 51], ["90D", 51]]) {
            await choose(label);
            await chart.waitFor();
            assert.equal(await page.getByRole("button", { name: label, exact: true }).getAttribute("aria-pressed"), "true");
            assert.equal(await points.evaluate(el => el.points.numberOfItems), days, label);
        }
        const source = page.getByRole("tab", { name: "TCGplayer" });
        await source.click();
        await page.getByRole("tabpanel", { name: "TCGplayer" }).waitFor();
        await source.press("Home");
        await page.getByRole("tabpanel", { name: "eBay sales" }).waitFor();
        assert.equal(await points.count(), 1);
        for (const [name, title] of [["Any condition", "Any condition"], ["PSA", "PSA 9"]]) {
            await choose(name);
            await figure.getByText("Price over time · " + title, { exact: true }).waitFor();
            await figure.locator("svg").waitFor();
            assert.equal(await points.count(), 0);
            assert.doesNotMatch(await figure.innerText(), /Pokescout/);
        }
        await choose("Lightly Played");
        await chart.waitFor();
        await chart.press("End");
        assert.match(await reading(), /Dec 20, Lightly Played\. Pokescout estimate \$409\.15/);
        await page.close();
    });

    await t.test("a short sample's pace is counted over the days it reaches back, not the whole price window", async () => {
        const { page } = await open("short-sample");
        assert.equal(await page.locator("figure > p").first().innerText(), "Sells about 4 times a week. Last sold yesterday.");
        await page.close();
    });

    await t.test("the page leaves Pokescout's line off until it is switched on", async () => {
        const { page } = await open("response-off", undefined, "img");
        assert.equal(await page.locator('[class*="pokescoutLine"], [class*="pokescoutPoint"]').count(), 0);
        assert.equal(await page.locator("polyline").count(), 2);
        assert.doesNotMatch(await page.locator("figure").innerText(), /Pokescout/);
        await page.close();
    });

    await t.test("an earlier estimate extends the axis without inventing older eBay or TCGplayer prices", async () => {
        const { page, chart, reading } = await open("response-late-sources");
        const purple = chart.locator('polyline[class*="pokescoutLine"]');
        assert.equal(await chart.getAttribute("aria-valuemax"), "50");
        assert.equal(await purple.evaluate(el => el.points.numberOfItems), 51);
        const firstX = await purple.evaluate(el => el.points.getItem(0).x);
        for (const source of ["ebayLine", "line"]) {
            const drawn = chart.locator(`polyline[class*="${source}"]`);
            assert.equal(await drawn.evaluate(el => el.points.numberOfItems), 24);
            assert.ok(await drawn.evaluate(el => el.points.getItem(0).x) > firstX);
        }
        await chart.press("Home");
        assert.match(await reading(), /^Oct 31, Lightly Played\. Pokescout estimate \$381\.25/);
        assert.doesNotMatch(await reading(), /eBay \$|TCGplayer|0 sold/);
        await chart.press("End");
        assert.match(await reading(), /eBay \$.*TCGplayer/);
        await page.getByRole("button", { name: "Moderately Played", exact: true }).click();
        const noEstimate = page.getByRole("slider", { name: /Moderately Played prices by day/ });
        await noEstimate.waitFor();
        assert.equal(await noEstimate.getAttribute("aria-valuemax"), "23");
        assert.equal(await noEstimate.locator('polyline[class*="pokescoutLine"]').count(), 0);
        await page.close();
    });

    await t.test("one received sales estimate draws one purple point with its date and price", async () => {
        const { page, chart, reading } = await open("response-single", { viewport: { width: 390, height: 844 } });
        const point = chart.locator('circle[class*="pokescoutPoint"]');
        assert.equal(await point.count(), 1);
        assert.ok(await point.isVisible());
        assert.equal(await chart.locator('polyline[class*="pokescoutLine"]').count(), 0);
        const key = page.locator('figure > p [class*="keyPokescout"]');
        assert.equal(await point.evaluate(el => getComputedStyle(el).fill), await key.evaluate(el => getComputedStyle(el).backgroundColor));
        const legend = await page.locator("figure").innerText();
        assert.match(legend, /Pokescout estimate · Dec 20 · \$125\.25/);
        assert.doesNotMatch(legend, /No Pokescout estimate/);
        await chart.press("End");
        assert.match(await reading(), /Dec 20, Lightly Played\. Pokescout estimate \$125\.25, Recent sales only/);
        await page.close();
    });

    await t.test("an unavailable volume feed cannot turn Any into zero sales or revive the LP estimate", async () => {
        const { page } = await open("response-no-volume");
        await page.getByRole("button", { name: "Any condition", exact: true }).click();
        const figure = page.locator("figure");
        await figure.getByText("Sales volume unavailable", { exact: true }).waitFor();
        await figure.locator("svg").press("End");
        assert.match(await figure.getByRole("status").innerText(), /Sales volume unavailable/);
        assert.doesNotMatch(await figure.innerText(), /Pokescout|0 sold|Sells about/);
        await page.close();
    });

    assert.deepEqual(errors, []);
    assert.deepEqual(calls, [], "the fixture never reaches a server");
});
