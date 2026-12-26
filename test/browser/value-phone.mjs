import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// Check value on a phone, over made-up data (value-estimate-fixture.jsx answers every request itself): the condition, our price
// and the chart come first, and the source prices follow the chart. A wider screen keeps its two columns.
test("a phone puts the condition, our price and the chart first, one kind of copy at a time", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const errors = [];
    const open = async (width, kind = "types") => {
        const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
        page.setDefaultTimeout(7000);
        page.on("pageerror", error => errors.push(error.message));
        await page.goto(new URL("/test/browser/value-estimate.html?case=" + kind, server.resolvedUrls.local[0]).href);
        await page.locator("figure polyline").first().waitFor();
        return page;
    };
    const top = locator => locator.evaluate(element => element.getBoundingClientRect().top + scrollY);
    const parts = page => ({ conditions: page.getByRole("group", { name: "Condition", exact: true }), price: page.locator("[class*=ours]").first(), chart: page.locator("figure svg[role]"),
        views: page.getByRole("group", { name: "What the chart shows" }), ebay: page.locator("[class*=estimate][data-source=ebay]"), list: page.getByRole("tablist", { name: "Source" }) });

    for (const width of [320, 360, 390, 430]) {
        const page = await open(width), { conditions, price, chart, views, ebay, list } = parts(page);
        const order = await Promise.all([conditions, price, chart, views, ebay, list].map(top));
        assert.deepEqual(order, [...order].sort((a, b) => a - b), "order at " + width);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll at " + width);
        const rows = await conditions.getByRole("button").evaluateAll(buttons => new Set(buttons.map(button => button.getBoundingClientRect().top)).size);
        assert.equal(rows, 1, "seven conditions on one line at " + width);
        await page.close();
    }

    // A busy card's chart keeps its months of TCGplayer prices, and says under it where the shorter eBay line starts.
    for (const width of [360, 390]) {
        const page = await open(width, "busy-recent"), note = page.locator("figure").getByText(/The eBay line starts (?:Nov|Dec) \d+\.$/);
        assert.equal(await page.getByRole("slider").getAttribute("aria-valuemax"), "90");
        assert.ok(await top(note) > await top(page.locator("figure svg[role]")), "under the chart at " + width);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll at " + width);
        await page.close();
    }

    const page = await open(390), { conditions } = parts(page), kinds = page.getByRole("group", { name: "Kind of copy" });
    assert.equal(await page.getByRole("group", { name: "Grading company" }).count(), 0);
    await conditions.getByRole("button", { name: "Moderately Played" }).click();
    await kinds.getByRole("button", { name: "Graded", exact: true }).click();
    assert.equal(await conditions.count(), 0);
    await page.getByRole("combobox", { name: "Grade" }).selectOption("7");
    await page.getByRole("slider", { name: /PSA 7 prices/ }).waitFor();
    // Each kind keeps what was chosen in it.
    await kinds.getByRole("button", { name: "Ungraded" }).click();
    assert.equal(await conditions.getByRole("button", { name: "Moderately Played" }).getAttribute("aria-pressed"), "true");
    await kinds.getByRole("button", { name: "Graded", exact: true }).click();
    assert.equal(await page.getByRole("combobox", { name: "Grade" }).inputValue(), "7");

    // Any has no price of ours, so the source prices come before the chart.
    await kinds.getByRole("button", { name: "Ungraded" }).click();
    await conditions.getByRole("button", { name: "Any condition" }).click();
    await page.getByRole("img", { name: /prices since/ }).or(page.getByRole("slider")).waitFor();
    assert.ok(await top(parts(page).ebay) < await top(page.locator("figure")));

    // One line above the chart names the lines with today's prices, and the touched day's while one is read. Nothing moves.
    const busy = await open(390, "full"), chart = busy.getByRole("slider", { name: /prices/ }), line = busy.locator("[class*=readout]"), title = busy.locator("figcaption");
    const prices = async () => (await line.innerText()).match(/\$[\d,.]+/g), place = () => top(busy.getByRole("heading", { name: "Sources" }));
    const [today, before] = [await prices(), await place()];
    assert.equal(today.length, 3);
    assert.equal(await busy.locator("svg text[data-line]").count(), 0);
    await chart.click({ position: { x: 120, y: 80 } });
    assert.match(await title.innerText(), /^[A-Z][a-z]{2} \d+/);
    assert.notDeepEqual(await prices(), today);
    assert.equal(await place(), before);
    assert.equal(await busy.locator("figure [data-side]").count(), 0, "no reading covers what follows the chart");
    await chart.press("Escape");
    assert.match(await title.innerText(), /^Price over time/);
    assert.deepEqual(await prices(), today);
    for (const width of [320, 360, 390]) {
        await busy.setViewportSize({ width, height: 800 });
        assert.ok(await line.evaluate(element => element.scrollWidth <= element.clientWidth), "the line fits at " + width);
    }

    const wide = await open(1440);
    assert.equal(await wide.getByRole("group", { name: "Kind of copy" }).count(), 0);
    assert.equal(await wide.getByRole("group", { name: "Grading company" }).count(), 1);
    assert.deepEqual(errors, []);
});
