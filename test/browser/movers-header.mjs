import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// The Movers header: a slim toolbar on tablets and desktops; on phones, gainers or losers on
// top and a headline that picks the period. Every control must change the query, and Nos. 1-3 must be the first, taller rows.
test("Movers header controls switch direction, period and price at every width; the top three lead the one list", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(7000);
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main style="max-width:1400px;margin:auto;padding:16px"></main>' });
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { MoversPage } = await import("/client/src/components/movers/MoversPage.tsx");
        window.queries = [];
        const row = (n, query) => ({ tcgplayerId: String(1000 + n), name: `Card ${n}`, set: "Fixture Set", number: `${n}/100`, printing: "Holofoil",
            ...(query.condition === "all" ? { allConditions: true } : { condition: query.condition }),
            price: query.minPrice + 100 - n, previousPrice: 50, changePct: (query.direction === "up" ? 1 : -1) * (60 - n), changeUsd: query.direction === "up" ? 10 : -10, sales7d: 9, sales30d: 30 });
        const load = async query => { window.queries.push(query); return { status: "ready", generatedAt: "2026-12-21T13:03:00Z", window: query.window, direction: query.direction, minPrice: query.minPrice,
            rows: Array.from({ length: 12 }, (_, i) => row(i + 1, query)) }; };
        createRoot(document.querySelector("main")).render(React.createElement(MoversPage, { onCheckValue() {}, load }));
    });
    const last = () => page.evaluate(() => window.queries.at(-1));
    const list = page.getByRole("list", { name: "Top movers" });
    await list.waitFor();

    // Desktop: one list, rows 1-3 taller and marked; no podium, no sideways scroll.
    await page.setViewportSize({ width: 1440, height: 900 });
    assert.equal(await list.getByRole("listitem").count(), 12);
    const heights = await list.locator("li > button").evaluateAll(rows => rows.slice(0, 5).map(row => [row.dataset.top ?? null, row.getBoundingClientRect().height]));
    assert.deepEqual(heights.map(([top]) => top), ["1", "2", "3", null, null]);
    assert.ok(heights[2][1] > heights[3][1] + 10, `top rows are taller: ${JSON.stringify(heights)}`);
    assert.match(await list.locator("li > button").first().getAttribute("aria-label"), /^No\. 1\. Card 1,/);
    const picker = page.getByRole("combobox", { name: "Mover condition" });
    const defaults = { window: "24h", direction: "up", minPrice: 20 };
    assert.deepEqual(await last(), { ...defaults, condition: "all" }, "open on all conditions for the last 24 hours");
    assert.equal(await picker.inputValue(), "all");
    await picker.selectOption("NM");
    await page.waitForFunction(() => window.queries.at(-1)?.condition === "NM");
    await list.waitFor();
    assert.deepEqual(await last(), { ...defaults, condition: "NM" }, "Near Mint keeps the same list filters");
    assert.equal(await picker.inputValue(), "NM");
    await page.getByRole("button", { name: "Losers" }).filter({ visible: true }).click();
    assert.equal((await last()).window, "24h", "one tap shows the day's losers");
    assert.equal(await page.getByRole("heading", { level: 1 }).filter({ visible: true }).innerText(), "Biggest losers");
    await page.getByText("That's all 12 cards at $20 and up that fell in the last 24 hours with enough sales to count.").waitFor();
    assert.equal((await last()).direction, "down");
    await page.getByRole("button", { name: "30 days" }).click();
    assert.equal((await last()).window, "30d");
    const chip = page.getByRole("button", { name: "Minimum price: $20 and up" }).filter({ visible: true });
    await chip.click();
    assert.equal(await chip.getAttribute("aria-expanded"), "true");
    await page.getByRole("menuitemradio", { name: "$100 and up" }).click();
    assert.equal((await last()).minPrice, 100);
    assert.equal(await page.getByRole("menu").count(), 0, "the menu closes after a choice");

    // Phone: gainers or losers in view; the headline's period is a control, by mouse and by keyboard.
    for (const width of [360, 390]) {
        await page.setViewportSize({ width, height: 800 });
        assert.equal(await page.getByRole("group", { name: "Direction" }).filter({ visible: true }).count(), 1);
        assert.equal(await page.getByRole("group", { name: "Time period" }).isVisible(), false);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways scroll at ${width}`);
    }
    const heading = page.getByRole("heading", { level: 1 }).filter({ visible: true });
    assert.match(await heading.innerText(), /Biggest losers\s+over\s+30 days/);
    const direction = page.getByRole("button", { name: "Gainers" }).filter({ visible: true });
    assert.ok((await direction.boundingBox()).height >= 44, "gainers and losers are 44px targets");
    await direction.click();
    assert.equal((await last()).direction, "up");
    const period = heading.getByRole("button", { name: "Time period: 30 days" });
    await period.focus();
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-checked")), "true", "focus lands on the current choice");
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    assert.equal((await last()).window, "24h");
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Time period: 24 hours", "focus returns to the button");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("menu").count(), 0);
    const floor = page.getByRole("button", { name: "Minimum price: $100 and up" }).filter({ visible: true });
    const box = await floor.boundingBox();
    assert.ok(box.height >= 44, `price control is a 44px target (${box.height})`);
    await floor.click();
    await page.getByRole("menuitemradio", { name: "$20 and up" }).click();
    assert.equal((await last()).minPrice, 20);
    assert.equal((await last()).condition, "NM");
    assert.match(await heading.innerText(), /Biggest gainers/);
    assert.deepEqual(errors, []);
});
