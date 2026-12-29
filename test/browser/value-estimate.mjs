import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// Pokescout's price and its line on the Value page, over made-up data (value-estimate-fixture.jsx answers every request itself).
test("Check value leads with Pokescout's price, draws it as one unbroken line and reads each day by keyboard and touch", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0], errors = [], calls = [];
    const open = async (kind, options, role = "slider", name = /Lightly Played prices/) => {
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
        const chart = page.getByRole(role, { name });
        await chart.waitFor();
        return { page, chart, reading: () => chart.getAttribute("aria-valuetext"), tip: page.locator("figure [data-side]") };
    };

    // Sale format belongs to the list. The source chart stays on all sales.
    const onChart = (page, name) => page.getByRole("group", { name: "Sales to show" })
        .getByRole("button", { name: new RegExp("^" + name + " [0-9,]+$") });
    // On a phone the condition is a lit word of the sentence, which opens the search box's choices.
    const pickCondition = async (page, name) => {
        const word = page.locator("[data-now] [data-kind=condition]");
        if (!await word.count()) return page.getByRole("group", { name: "Condition" }).getByRole("button", { name, exact: true }).click();
        await word.click();
        await page.locator("#search-option-panel").getByRole("button", { name: new RegExp(`^${name}$`, "i") }).click();
    };

    await t.test("all three lines are solid and unbroken", async () => {
        const { page, chart } = await open("full");
        const days = Number(await chart.getAttribute("aria-valuemax")) + 1;
        for (const line of ["line", "ebayLine", "pokescoutLine"]) {
            const drawn = page.locator(`polyline[class*="${line}"]`);
            assert.equal(await drawn.count(), 1, line);
            assert.equal(await drawn.evaluate(element => getComputedStyle(element).strokeDasharray), "none");
            // Each series covers the selected range.
            const points = await drawn.evaluate(element => element.points.numberOfItems);
            assert.equal(points, days, line);
        }
        assert.equal(await page.locator("polyline").count(), 3);
        // Each line is named once, at its end, with its latest price. Nothing else needs a key.
        assert.equal(await page.locator("figure > p").getByText("Pokescout").count(), 0);
        for (const name of ["eBay sold", "TCGplayer", "Pokescout"]) assert.match(await page.locator("svg text").filter({ hasText: name }).textContent(), /\$[\d,.]+$/);
        assert.equal(await page.locator("svg rect").count(), 0, "how often it sells is a sentence, not bars");
        assert.match(await page.locator("figure > p").first().innerText(), /^Sells about .+\. Last sold today\.$/);
    });

    await t.test("the 30D source chart stays unchanged when filtering sales", async () => {
        for (const width of [360, 390, 820, 1440, 2560]) {
            const { page, chart, reading } = await open("types", { viewport: { width, height: 900 } });
            assert.equal(await page.getByRole("group", { name: "Sales on the chart" }).count(), 0);
            assert.equal(await page.getByRole("button", { name: "30D", exact: true }).getAttribute("aria-pressed"), "true");
            const lines = () => page.locator("figure polyline").evaluateAll(items => items.map(item => item.getAttribute("points")));
            const before = await lines();
            assert.equal(before.length, 3);
            for (const format of ["Auction", "Buy It Now", "All"]) {
                await onChart(page, format).click();
                assert.deepEqual(await lines(), before);
                await chart.press("End");
                assert.match(await reading(), /Pokescout .*eBay .*Weighted median.*TCGplayer/);
            }
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "width " + width);
            // An accepted offer says Buy It Now; a sale of unknown kind says nothing.
            await page.getByRole("button", { name: /^Show \d+ more$/ }).click();
            const list = page.getByRole("tabpanel", { name: "eBay sales" });
            assert.equal(await list.getByText("Auction", { exact: true }).count(), 9);
            assert.equal(await list.getByText("Buy It Now", { exact: true }).count(), 27);
            assert.equal(await list.getByText(/offer/i).count(), 0);
            await page.close();
        }
    });

    await t.test("the eBay list filters sales and links to the source chart", async () => {
        for (const width of [320, 360, 390, 820, 1440, 2560]) {
            const { page } = await open("types", { viewport: { width, height: 900 } });
            const list = page.getByRole("tabpanel", { name: "eBay sales" }), filter = list.getByRole("group", { name: "Sales to show" });
            const button = name => filter.getByRole("button", { name });
            const rows = list.locator("li");
            assert.deepEqual(await filter.getByRole("button").allInnerTexts(), ["All 45", "Buy It Now 27", "Auction 9"]);
            const tops = await filter.getByRole("button").evaluateAll(buttons => buttons.map(item => item.getBoundingClientRect()).map(box => [box.top, box.height]));
            assert.ok(tops.every(([top, height]) => top === tops[0][0] && height >= 44), "one row of full-size buttons at " + width);
            await button(/^Auction/).click();
            await list.getByText(/^9 auction sales of this card · back to /).waitFor();
            assert.equal(await rows.count(), 9);
            assert.equal(await list.getByText("Auction", { exact: true }).count(), 9);
            await onChart(page, "Buy It Now").click();
            await list.getByText(/^27 Buy It Now sales of this card · back to /).waitFor();
            assert.equal(await list.getByText("Buy It Now", { exact: true }).count(), await rows.count());
            // The choice stays through a change of condition.
            for (const condition of ["Damaged", "Near Mint"]) {
                await pickCondition(page, condition);
                await page.getByRole("slider", { name: new RegExp("^" + condition + " prices", "i") }).waitFor();
                await list.getByText(/^27 Buy It Now sales of this card · back to /).waitFor();
                assert.equal(await button(/^Buy It Now/).getAttribute("aria-pressed"), "true");
            }
            await button(/^All/).click();
            await list.getByText(/^45 sales of this card · back to /).waitFor();
            assert.equal(await page.locator("polyline[data-quiet]").count(), 0);
            await list.getByRole("button", { name: "See on the chart" }).press("Enter");
            assert.equal(await onChart(page, "All").getAttribute("aria-pressed"), "true");
            const view = page.locator("figure svg[tabindex]");
            assert.ok(await view.evaluate(element => { const box = element.getBoundingClientRect(); return element === document.activeElement && box.top >= 0 && box.bottom <= innerHeight; }), "the chart is in view at " + width);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "width " + width);
            await page.close();
        }
        // A kind with no sales can't be chosen, and there is nothing to compare.
        const { page } = await open("full");
        assert.ok(await page.getByRole("button", { name: "Auction 0", exact: true }).isDisabled());
        assert.equal(await page.getByRole("button", { name: "See on the chart" }).count(), 0);
        await page.close();
    });

    await t.test("a busy card lists every real sale, says which set the price, and loads older ones when asked", async () => {
        for (const width of [320, 390, 820, 1440, 2560]) {
            const { page } = await open("busy", { viewport: { width, height: 900 } }, "slider", /Near Mint prices/);
            const list = page.getByRole("tabpanel", { name: "eBay sales" }), part = name => list.getByRole("region", { name });
            const set = part(/^Sales behind these prices 19$/), more = part(/^More sales of this card 380$/);
            assert.equal(await set.locator("li").count(), 19);
            assert.equal(await more.locator("li").count(), 20);
            await more.getByRole("button", { name: "Show 40 more" }).click();
            assert.equal(await more.locator("li").count(), 60);
            assert.equal(await list.getByText(/reject|unsure|unknown/i).count(), 0);
            // Failing says so and can be tried again; the prices and the list stay.
            const older = list.getByRole("button", { name: "Load older sales" });
            await older.click();
            await list.getByText("No older sales came in. Try again later.").waitFor();
            await older.click();
            await list.getByRole("button", { name: "Loading older sales…" }).waitFor();
            await part(/^More sales of this card 480$/).waitFor();
            assert.equal(await list.getByText("No older sales came in. Try again later.").count(), 0);
            assert.equal(await part(/^More sales of this card 480$/).locator("li").count(), 60, "what was open stays open");
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "width " + width);
            await page.close();
        }
    });

    await t.test("Back after comparing on the chart returns to the sales, then leaves the page alone", async () => {
        const { page } = await open("types", { viewport: { width: 390, height: 560 } });
        // What MainActivity.java asks on the phone's Back button.
        const back = () => page.evaluate(() => window.__pokescoutBack());
        const compare = page.getByRole("button", { name: "See on the chart" }), view = name => onChart(page, name);
        const inView = locator => locator.evaluate(element => { const box = element.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; });
        assert.equal(await back(), false);
        await compare.click();
        assert.equal(await inView(compare), false);
        assert.equal(await back(), true);
        await page.waitForFunction(() => document.activeElement?.hasAttribute("data-to-chart"));
        assert.ok(await inView(compare), "the sales are in view again");
        assert.equal(await view("All").getAttribute("aria-pressed"), "true", "the chart is as it was");
        assert.equal(await back(), false, "one Back is enough");
        // Choosing a view or a condition, or scrolling back by hand, moves on from the comparison.
        await compare.click(); await view("All").click();
        assert.equal(await back(), false);
        await compare.click(); await pickCondition(page, "Near Mint");
        assert.equal(await back(), false);
        await compare.click(); await page.waitForTimeout(100);
        await compare.scrollIntoViewIfNeeded(); await page.waitForTimeout(100);
        assert.equal(await back(), false);
        await page.close();
    });

    await t.test("history keeps the condition looked up, not the ones looked at afterwards", async () => {
        const choose = async (page, name) => { await page.getByRole("button", { name, exact: true }).first().click(); await page.waitForTimeout(150); };
        const saved = page => page.evaluate(() => window.saved);
        const { page } = await open("full");
        for (const name of ["Heavily Played", "Any condition", "Mint", "Lightly Played"]) await choose(page, name);
        assert.deepEqual(await saved(page), ["LP"]);
        await page.close();
        // A scan names no condition, so the first one chosen is the one kept.
        const { page: scan } = await open("scan", {}, "slider", /prices/);
        assert.equal(await scan.locator("figure polyline").count(), 3);
        assert.ok(await scan.locator("figure polyline").evaluateAll(lines => lines.every(line =>
            getComputedStyle(line).strokeDasharray === "none" && line.points.numberOfItems === lines[0].points.numberOfItems)));
        for (const name of ["Moderately Played", "Damaged"]) await choose(scan, name);
        assert.deepEqual(await saved(scan), ["any", "MP"]);
        await scan.close();
    });

    await t.test("a sparse auction filter keeps the source chart even for mixed conditions", async () => {
        const { page } = await open("few-auctions");
        await onChart(page, "Auction").click();
        await page.getByText(/^3 auction sales of this card/).waitFor();
        assert.equal(await page.locator("figure polyline").count(), 3);
        await pickCondition(page, "Any condition");
        await page.locator("figure [class*=ebayLine]").waitFor();
        assert.equal(await page.locator("figure [class*=views], figure [class*=pickCondition]").count(), 0);
        await onChart(page, "All").press("Enter");
        await page.close();
    });

    await t.test("the arrow keys, Home, End and Escape move the tooltip", async () => {
        const { page, chart, reading, tip } = await open("full");
        await chart.focus();
        const shown = await page.locator("[class*=ours] [class*=big]").innerText();
        assert.ok((await reading()).startsWith(`Dec 20, Lightly Played. Pokescout ${shown}, 51 Buy It Now sales · newest Dec 20. eBay $`), await reading());
        assert.match(await tip.innerText(), /^Dec 20 · Lightly Played\s+Pokescout \$[\d.]+\s+51 Buy It Now sales/);
        for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowLeft");
        assert.match(await reading(), /^Dec 10, Lightly Played\. Pokescout \$[\d.]+, \d+ Buy It Now sales · newest Dec 10/);
        await page.keyboard.press("Home");
        assert.equal(await chart.getAttribute("aria-valuenow"), "0");
        await page.keyboard.press("End");
        assert.equal(await chart.getAttribute("aria-valuenow"), await chart.getAttribute("aria-valuemax"));
        await page.keyboard.press("Escape");
        assert.equal(await tip.count(), 0);
    });

    await t.test("a four-digit market price keeps its cents in the accessible chart reading", async () => {
        const { page, chart, tip } = await open("four-digit", { hasTouch: true, viewport: { width: 390, height: 844 } });
        await chart.press("End");
        await tip.locator('[data-line="tcgplayer"] b').waitFor();
        const result = await tip.evaluate(el => ({
            price: el.querySelector('[data-line="tcgplayer"] b').innerText,
            reading: el.closest("figure").querySelector('[role=slider]').getAttribute("aria-valuetext"),
        }));
        assert.equal(result.price, "$1,234.56");
        assert.ok(result.reading.includes("TCGplayer Lightly Played " + result.price), result.reading);
        await page.close();
    });

    await t.test("touch follows the selected day without blocking vertical scrolling", async () => {
        for (const width of [320, 390, 820]) {
            const { page, chart, tip, reading } = await open("busy-recent", { hasTouch: true, viewport: { width, height: 844 } });
            await chart.evaluate(el => el.scrollIntoView({ block: "center" }));
            const box = await chart.boundingBox();
            const session = await page.context().newCDPSession(page);
            const send = (type, x, y = 90) => session.send("Input.dispatchTouchEvent", { type: "touch" + type,
                touchPoints: x == null ? [] : [{ x: box.x + x, y: box.y + y }] });
            await send("Start", 42);
            await tip.waitFor();
            const first = await reading();
            assert.match(first, /No eBay price yet/);
            assert.equal(await tip.getByText("eBay").count(), 0);
            assert.equal(await page.locator("[data-day-point]").count(), 2);
            let previous = first;
            for (const x of [box.width / 2, box.width - 4]) {
                await send("Move", x);
                // Both positions have three points. Wait for the day to change, then sample one render.
                await page.waitForFunction(last => {
                    const plot = document.querySelector("figure svg[role=slider]");
                    return plot?.querySelectorAll("[data-day-point]").length === 3 && plot.getAttribute("aria-valuetext") !== last;
                }, previous);
                const { day, prices, spoken } = await tip.evaluate(el => ({
                    day: el.querySelector("strong").innerText,
                    prices: Object.fromEntries([...el.querySelectorAll("[data-line]")].map(row => [row.dataset.line, row.querySelector("b").innerText])),
                    spoken: el.closest("figure").querySelector("[role=slider]").getAttribute("aria-valuetext"),
                }));
                assert.ok(spoken.startsWith(day + ","), spoken);
                assert.notEqual(spoken, previous);
                previous = spoken;
                if (x === box.width - 4) assert.equal(day, "Dec 20");
                else if (width === 390) {
                    assert.equal(day, "Dec 3");
                    assert.equal(prices.tcgplayer, "$436.42");
                }
                const rect = await tip.boundingBox();
                assert.ok(rect.x >= -0.5 && rect.x + rect.width <= width + 0.5 && rect.y >= 0 && rect.y + rect.height < box.y + 90);
                for (const [id, label] of [["pokescout", "Pokescout"], ["ebay", "eBay"], ["tcgplayer", "TCGplayer Lightly Played"]]) {
                    const price = prices[id];
                    assert.match(price, /^\$[\d,]+\.\d{2}$/);
                    assert.ok(spoken.includes(label + " " + price), `${day} ${label} ${price} vs ${spoken}`);
                }
            }
            await send("End");
            assert.match(await reading(), /^Dec 20/);
            assert.notEqual(await reading(), first);
            assert.ok(await chart.evaluate(el => {
                const x = el.querySelector("line[class*=guide]").getAttribute("x1");
                return [...el.querySelectorAll("[data-day-point]")].every(dot => dot.getAttribute("cx") === x);
            }), "all source dots align with the day guide");
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/scrub-" + width + ".png" });
            await send("Start", 80);
            await send("Cancel");
            await tip.waitFor({ state: "detached" });
            const top = await page.evaluate(() => scrollY);
            await send("Start", 120, 130);
            await send("Move", 120, 95);
            await send("Move", 120, 20);
            await send("End");
            await page.waitForFunction(y => scrollY > y, top, { timeout: 2000 });
            await tip.waitFor({ state: "detached" });
            await page.close();
        }
    });

    await t.test("a current estimate alone has cents today and no prices on earlier days", async () => {
        const { page, chart, tip } = await open("current-only", { hasTouch: true, viewport: { width: 390, height: 844 } }, "img");
        const { width } = await chart.boundingBox();
        await chart.tap({ position: { x: 50, y: 70 } });
        await tip.getByText("No price recorded").waitFor();
        assert.equal(await chart.locator("polyline, [data-day-point]").count(), 0);
        assert.doesNotMatch(await tip.innerText(), /\$/);
        await chart.tap({ position: { x: width - 4, y: 70 } });
        await tip.getByText("$19.50", { exact: true }).waitFor();
        assert.equal(await tip.locator("[data-line]").count(), 1);
        assert.equal(await chart.locator('[data-day-point][data-line="ebay"]').count(), 1);
        await page.close();
    });

    await t.test("a tap reads a day, stays after the finger lifts and moves nothing", async () => {
        const { page, chart, reading, tip } = await open("full", { hasTouch: true, viewport: { width: 820, height: 1100 } });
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
        assert.ok(tipBox.y >= 0 && tipBox.y + tipBox.height < box.y + 80, "the popup stays above the touch");
        assert.ok(tipBox.x >= 0 && tipBox.x + tipBox.width <= 820, "the tooltip stays on the screen");
        assert.equal(await place(), before, "a reading moves nothing below the chart");
        // Scrolling on puts the reading away.
        await tip.waitFor();
        await page.evaluate(() => window.scrollBy(0, 60));
        await tip.waitFor({ state: "detached" });
        await chart.tap({ position: { x: 200, y: 80 } });
        await tip.waitFor();
        await page.locator("figcaption").tap();
        assert.equal(await tip.count(), 0, "a tap anywhere else puts the reading away");
        await hint.waitFor({ state: "visible" });
    });

    await t.test("our price leads and fits at every width, with the chart beside it once there is room", async () => {
        const { page } = await open("types");
        await page.getByText("Newest first. Shipping isn't included. 9 don't say how they sold.").waitFor();
        const ours = page.locator("[class*=ours]").first();
        assert.match(await ours.innerText(), /^Pokescout price\s+Lightly Played\s+\$[\d.]+\s+Buy It Now, today\s+\$[\d.]+\s+At auction\s+From 27 Buy It Now sales · newest Dec 20\s+In a store\?$/);
        for (const width of [360, 390, 820, 1440, 2560]) {
            await page.setViewportSize({ width, height: 900 });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "width " + width);
            // The chart can be drawn again at a new width, so this waits for it.
            await page.waitForFunction(beside => {
                const [price, chart] = ["[class*=ours]", "figure"].map(part => document.querySelector(part)?.getBoundingClientRect());
                return price?.width > 0 && chart?.width > 0 && chart.x > price.right === beside;
            }, width >= 1440, { timeout: 5000 }).catch(() => assert.fail(`the chart is ${width >= 1440 ? "" : "not "}beside the price at ${width}`));
            const history = page.getByRole("group", { name: "Price history" });
            const table = page.getByRole("region", { name: "TCGplayer prices by condition" });
            // The chart redraws across the phone breakpoint. Compare both edges in one layout frame.
            const [plot, prices] = await history.or(table).evaluateAll(elements => {
                const box = label => elements.find(el => el.getAttribute("aria-label") === label).getBoundingClientRect().toJSON();
                return [box("Price history"), box("TCGplayer prices by condition")];
            });
            assert.ok(plot.height > 0 && prices.height > 0 && prices.top >= plot.bottom - 1, "chart precedes condition prices at " + width);
            await table.getByRole("button", { name: /^Lightly Played/, pressed: true }).waitFor();
            // Both in one look: the page can still be moving to its new width.
            const [ebay, tcg] = await page.evaluate(() => ["ebay", "tcgplayer"].map(source => document.querySelector(`div[data-source=${source}]`).getBoundingClientRect().y));
            assert.equal(ebay, tcg, "the two sources share a row at " + width);
        }
        const table = page.getByRole("region", { name: "TCGplayer prices by condition" });
        await table.getByRole("button", { name: /^Near Mint/ }).click();
        await table.getByRole("button", { name: /^Near Mint/, pressed: true }).waitFor();
        await page.getByRole("group", { name: "Price history" }).locator("figure").waitFor();
        await page.close();
    });

    await t.test("few sales say Estimated, and none at all leave the market price", async () => {
        const few = await open("sparse"), line = few.page.locator('polyline[class*="pokescoutLine"]');
        assert.match(await few.page.locator("[class*=ours]").first().innerText(), /Estimated[^]*From 4 Buy It Now sales and TCGplayer's price · newest Dec 16/);
        assert.equal(await line.evaluate(element => element.points.numberOfItems), Number(await few.chart.getAttribute("aria-valuemax")) + 1);
        const { page } = await open("unsold");
        assert.match(await page.locator("[class*=ours]").first().innerText(), /Estimated[^]*Market price, today\s+TCGplayer market price, no sales yet/);
    });

    await t.test("a condition nothing can price offers the two that sell most", async () => {
        const { page } = await open("other-conditions", undefined, "img");
        const ours = page.locator("[class*=ours]").first();
        await ours.getByText("Not enough Lightly Played sales to price it").waitFor();
        assert.deepEqual(await ours.getByRole("button").allInnerTexts(), ["See Moderately Played · 12 sales", "See Damaged · 8 sales"]);
        await ours.getByRole("button", { name: /Moderately Played/ }).click();
        await ours.getByText(/^From 51 Buy It Now sales · newest Dec 20$/).waitFor();
        await page.close();
    });

    await t.test("a condition with no sales is priced from the ones beside it, and says so", async () => {
        const { page, chart } = await open("nearby"), ours = page.locator("[class*=ours]").first();
        assert.match(await ours.innerText(), /Lightly Played\s+Estimated\s+\$412\.50\s+From nearby conditions, today\s+No recent Lightly Played sales\. Worked out from 15 Moderately Played and 9 Near Mint sales, newest Dec\s2\d\./);
        const line = page.locator('polyline[class*="pokescoutLine"]');
        assert.equal(await line.evaluate(element => element.points.numberOfItems), Number(await chart.getAttribute("aria-valuemax")) + 1);
        await page.close();
    });

    await t.test("Mint shows no price and offers Near Mint; Any shows its own price; a slab has its own price", async () => {
        const { page } = await open("full");
        const ours = page.locator("[class*=ours]").first(), choose = name => page.getByRole("button", { name, exact: true }).click();
        await choose("Mint");
        await page.getByText("No Mint price yet").waitFor();
        assert.equal(await page.getByRole("button", { name: "Mint", exact: true }).getAttribute("aria-pressed"), "true");
        assert.equal(await page.getByRole("button", { name: "Near Mint", exact: true }).getAttribute("aria-pressed"), "false");
        assert.equal(await page.locator("[data-source], figure").count(), 0, "no other condition's prices or chart under Mint");
        await page.getByRole("button", { name: /^See Near Mint · \$/ }).click();
        await page.getByText("Price over time · Near Mint").waitFor();
        await choose("Any condition");
        await ours.getByText("Across all conditions").waitFor();
        await page.getByText("Price over time · Any condition").waitFor();
        assert.equal(await page.locator('polyline[class*="pokescoutLine"]').count(), 1);
        await choose("PSA");
        await page.getByText("Price over time · PSA 9").waitFor();
        assert.match(await ours.innerText(), /PSA 9\s+\$[\d,.]+\s+Buy It Now, today/);
        await page.close();
    });

    await t.test("TCGplayer prices that agree with each other but not with eBay's sales are marked too", async () => {
        const { page } = await open("over-sales");
        await page.locator("div[data-source=tcgplayer]").getByText("This price looks wrong").waitFor();
        await page.getByRole("tab", { name: "TCGplayer" }).click();
        assert.equal(await page.getByRole("tabpanel").getByText("Looks wrong").count(), 5);
        await page.close();
    });

    await t.test("a TCGplayer price that looks wrong is marked wherever it shows, and the chart says when it runs off the scale", async () => {
        const { page } = await open("wrong-price");
        const tile = page.locator("div[data-source=tcgplayer]"), choose = name => page.getByRole("button", { name, exact: true }).click();
        const end = page.locator("text[data-line=tcgplayer]");
        assert.match(await tile.innerText(), /This price looks wrong/);
        assert.match(await end.textContent(), /^TCGplayer↑ \$/);
        assert.doesNotMatch(await page.locator("text[data-line=pokescout]").textContent(), /[↑↓]/);
        await page.getByRole("tab", { name: "TCGplayer" }).click();
        assert.equal(await page.getByRole("tabpanel").getByText("Looks wrong").count(), 2);
        await choose("Any condition");
        await tile.getByText("One of TCGplayer's prices for this card looks wrong").waitFor();
        await choose("Moderately Played");
        await page.getByText("Price over time · Moderately Played").waitFor();
        await end.waitFor();
        assert.doesNotMatch(await tile.innerText(), /looks wrong/);
        assert.doesNotMatch(await end.textContent(), /[↑↓]/);
        await page.close();
    });

    await t.test("changing the condition never shrinks the page or scrolls it while the new prices load", async () => {
        await Promise.all([390, 1440].map(async width => {
            const { page } = await open("slow", { viewport: { width, height: 844 } });
            await page.locator("polyline").first().waitFor();
            if (width === 390) await page.locator("[data-now] [data-kind=condition]").click();
            const chip = page.getByRole("button", { name: width === 390 ? "Near mint" : "Near Mint", exact: true });
            await chip.evaluate(element => element.scrollIntoView({ block: "center" }));
            const place = () => page.evaluate(() => ({ height: document.documentElement.scrollHeight, scroll: Math.round(scrollY) }));
            const before = await place();
            await page.evaluate(() => {
                window.seen = [];
                // The note can be gone again before anything outside the page looks for it.
                const look = () => { window.waited ||= document.body.innerText.includes("Loading the price history…"); window.seen.push({ height: document.documentElement.scrollHeight, scroll: Math.round(scrollY) }); requestAnimationFrame(look); };
                look();
            });
            await chip.click();
            await page.waitForFunction(() => window.waited);
            await page.locator('polyline[class*="pokescoutLine"]').waitFor();
            const seen = await page.evaluate(() => window.seen), after = await place();
            for (const now of [...seen, after]) assert.deepEqual(now, before, "width " + width);
            await page.close();
        }));
    });

    await t.test("our price waits for the market price that counts with it, so it never changes in view", async () => {
        const { page } = await open("stream");
        const ours = page.locator("[class*=ours]").first();
        await ours.getByText(/^eBay sales so far: \$[\d.,]+$/).waitFor();
        assert.equal((await ours.innerText()).match(/\$/g).length, 1, "only what eBay's sales say so far");
        await page.locator('polyline[class*="ebayLine"]').waitFor();
        assert.equal(await page.locator('polyline[class*="pokescoutLine"]').count(), 0, "the line waits with the price");
        await page.evaluate(() => window.finish());
        await ours.getByText(/^From 4 Buy It Now sales/).waitFor();
        await page.locator('polyline[class*="pokescoutLine"]').waitFor();
        assert.doesNotMatch(await ours.innerText(), /\$1\.23/);
        await page.close();
    });

    await t.test("TCGplayer's price waits for the newer report, then the tile, the tab and the end of the line all show it", async () => {
        const { page } = await open("stream");
        const tile = page.locator("div[data-source=tcgplayer]"), row = page.getByRole("tabpanel").locator("li[data-current]");
        await page.locator('polyline[class*="ebayLine"]').waitFor();
        await page.getByRole("tab", { name: "TCGplayer" }).click();
        await tile.getByRole("img", { name: "Loading TCGplayer's prices" }).waitFor();
        for (const place of [tile, row]) assert.doesNotMatch(await place.innerText(), /\$/);
        await page.evaluate(() => window.finish());
        await tile.getByText("$").waitFor();
        const [price] = (await tile.innerText()).match(/\$[\d.]+/);
        assert.ok((await row.innerText()).includes(price), await row.innerText());
        const chart = page.getByRole("slider", { name: /Lightly Played prices/ });
        await chart.press("End");
        assert.ok((await chart.getAttribute("aria-valuetext")).includes("TCGplayer Lightly Played " + price), await chart.getAttribute("aria-valuetext"));
        // Another condition's prices came in the same answer, so its tile doesn't wait again.
        await page.getByRole("button", { name: "Near Mint", exact: true }).click();
        await tile.getByText("$").waitFor();
        await page.close();
    });

    await t.test("a short sample's pace is counted over the days it reaches back, not the whole price window", async () => {
        const { page } = await open("short-sample");
        assert.equal(await page.locator("figure > p").first().innerText(), "Sells about 4 times a week. Last sold yesterday. eBay history starts Dec 10.");
        await page.close();
    });

    await t.test("eBay starts on the first supported date and keeps pre-sale dates empty", async () => {
        const { page, chart, reading } = await open("busy-recent"), days = () => chart.getAttribute("aria-valuemax").then(Number);
        const points = name => page.locator(`polyline[class*="${name}"]`).evaluate(line => line.points.numberOfItems);
        assert.equal(await days(), 30);
        assert.equal(await points("line"), 31);
        assert.equal(await points("ebayLine"), 22);
        assert.equal(await points("pokescoutLine"), 31, "ours covers the whole chart");
        assert.match(await page.locator("figure > p").first().innerText(), /Last sold today\. eBay history starts Nov 29\.$/);
        await chart.press("Home");
        assert.match(await reading(), /No eBay price yet\. History starts Nov 29/);
        assert.doesNotMatch(await reading(), /eBay \$/);
        // Every range draws a longer chart than the one before.
        for (const [name, length] of [["90D", 90], ["180D", 180], ["1Y", 365]]) {
            await page.getByRole("button", { name, exact: true }).click();
            await page.waitForFunction(length => document.querySelector('[role="slider"]')?.getAttribute("aria-valuemax") === String(length), length);
        }
        // Before a slab's first sales, its line follows the Near Mint card's price, which isn't drawn as the slab's own.
        await page.getByRole("button", { name: "PSA", exact: true }).click();
        await page.locator("figcaption").getByText("PSA 9").waitFor();
        await page.getByRole("button", { name: "1Y", exact: true }).click();
        await page.waitForFunction(() => document.querySelector('[role="slider"]')?.getAttribute("aria-valuemax") === "365");
        assert.equal(await points("pokescoutLine"), 366);
        assert.equal(await page.locator("figure svg").getByText("TCGplayer").count(), 0);
        const slab = page.locator("figure").getByRole("slider");
        await slab.press("Home");
        assert.match(await slab.getAttribute("aria-valuetext"), /PSA 9\. Pokescout \$[\d.,]+, from the ungraded card's price, before our eBay sales start\. The eBay line starts /);
    });

    await t.test("an unavailable volume feed cannot turn Any into zero sales", async () => {
        const { page } = await open("no-volume");
        await pickCondition(page, "Any condition");
        const figure = page.locator("figure");
        await figure.getByText("Sales volume unavailable", { exact: true }).waitFor();
        await figure.locator("svg").press("End");
        assert.match(await figure.getByRole("slider").getAttribute("aria-valuetext"), /Sales volume unavailable/);
        assert.doesNotMatch(await figure.innerText(), /0 sold|Sells about/);
        await page.close();
    });

    assert.deepEqual(errors, []);
    assert.deepEqual(calls, [], "the fixture never reaches a server");
});
