import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// Check value on a phone, over made-up data (value-estimate-fixture.jsx answers every request itself): the sentence,
// then the chart, our price and the source prices. A wider screen keeps its two columns.
test("a phone says its condition and price in a sentence that changes them, with the chart right after", async t => {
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
    const word = (page, kind = "condition") => page.locator(`[data-now] [data-kind=${kind}]`), choices = page => page.locator("#search-option-panel");
    const parts = page => ({ sentence: word(page), price: page.locator("[class*=ours]").first(), chart: page.locator("figure svg[role]"),
        views: page.getByRole("group", { name: "Sales to show" }), ebay: page.locator("[class*=estimate][data-source=ebay]"), list: page.getByRole("tablist", { name: "Source" }) });
    const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

    for (const width of [320, 360, 390, 430]) {
        const page = await open(width), { sentence, price, chart, views, ebay, list } = parts(page);
        const order = await Promise.all([sentence, chart, price, ebay, list, views].map(top));
        assert.deepEqual(order, [...order].sort((a, b) => a - b), "order at " + width);
        assert.match(await page.locator("p[data-now]").textContent(), /^A Lightly Played copy sells for \$[\d.]+$/);
        const switched = await views.getByRole("button").evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect()).map(box => [box.top, box.height]));
        assert.ok(switched.every(([at, height]) => at === switched[0][0] && height >= 44), "three short names on one line at " + width);
        // The choices open over the page, inside the screen, and move nothing.
        const before = await top(list);
        await sentence.click();
        const panel = await choices(page).boundingBox();
        assert.ok(panel.x >= 0 && panel.x + panel.width <= width);
        assert.equal(await top(list), before);
        assert.ok(await fits(page), "no sideways scroll at " + width);
        await page.close();
    }

    // A busy card's chart opens on 30 days of TCGplayer prices, with the touch hint below.
    for (const width of [360, 390]) {
        const page = await open(width, "busy-recent"), note = page.locator("figure").getByText(/Touch the chart to read a day\.$/);
        assert.equal(await page.getByRole("slider").getAttribute("aria-valuemax"), "30");
        assert.ok(await top(note) > await top(page.locator("figure svg[role]")), "under the chart at " + width);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll at " + width);
        await page.close();
    }

    const page = await open(390), focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    const choose = name => choices(page).getByRole("button", { name, exact: true }).click();
    await word(page).click();
    assert.equal(await choices(page).getByRole("button", { name: "Lightly played", exact: true }).getAttribute("aria-pressed"), "true");
    assert.equal(await choices(page).getByRole("button", { name: "Any but damaged" }).count(), 0, "only what has a price here");
    // Choosing puts them away, and the focus stays with the word.
    await choose("Moderately played");
    assert.equal(await choices(page).count(), 0);
    assert.equal(await focused(), "Condition: Moderately Played");
    // So do Escape, a tap elsewhere and the phone's Back.
    await word(page).press("Enter");
    await page.keyboard.press("Escape");
    assert.equal(await choices(page).count(), 0);
    assert.equal(await focused(), "Condition: Moderately Played");
    await word(page).click();
    await page.mouse.click(5, 700);
    assert.equal(await choices(page).count(), 0);
    await word(page).click();
    assert.equal(await page.evaluate(() => window.__pokescoutBack()), true);
    await choices(page).waitFor({ state: "detached" });
    // A company still needs its grade, so they stay open until that is chosen. Each kind keeps what was chosen in it.
    await word(page).click();
    await choose("SGC");
    await page.locator("p[data-now]").filter({ hasText: /^An SGC 9 copy/ }).waitFor();
    await choose("PSA");
    await choose("7");
    assert.equal(await choices(page).count(), 0);
    await page.getByRole("slider", { name: /PSA 7 prices/ }).waitFor();
    // TCGplayer has no price for a slab, though its line follows the Near Mint card's, so that price is never named as the slab's.
    await page.locator("[data-line=pokescout]").waitFor();
    assert.equal(await page.locator("[data-line=tcgplayer]").count(), 0);
    await word(page).click();
    await choose("Ungraded");
    assert.equal(await choices(page).getByRole("button", { name: "Moderately played", exact: true }).getAttribute("aria-pressed"), "true");
    await choose("Mint");
    await page.locator("p[data-now]").filter({ hasText: "A Mint copy has no price yet" }).waitFor();
    await word(page).click();
    await choose("Any condition");
    await page.locator("p[data-now]").filter({ hasText: "Any condition" }).waitFor();
    await page.getByRole("img", { name: /prices since/ }).or(page.getByRole("slider")).waitFor();
    assert.ok(await top(page.locator("figure")) < await top(parts(page).ebay));
    await word(page).click();
    await choose("Near mint");

    // Scrolled past, a slim line keeps the condition and price, and changes them there without moving the page.
    const list = parts(page).list, brief = page.locator("div[data-now]");
    await list.evaluate(element => element.scrollIntoView({ block: "start" }));
    await brief.waitFor();
    assert.match(await brief.innerText(), /Near Mint\s+\$[\d.]+/);
    assert.equal((await brief.boundingBox()).y, 0);
    const inView = () => list.evaluate(element => Math.round(element.getBoundingClientRect().top)), at = await inView();
    await word(page).click();
    await choose("Lightly played");
    await brief.getByText("Lightly Played").waitFor();
    await page.getByRole("slider", { name: /Lightly Played prices/ }).waitFor();
    assert.ok(Math.abs(await inView() - at) <= 1, "what is being read stays put");
    // The whole sale opens its listing.
    const sale = page.getByRole("link", { name: /^View listing/ }).first().locator("..");
    await sale.evaluate(element => element.scrollIntoView({ block: "center" }));
    assert.equal(await sale.evaluate(element => { const box = element.getBoundingClientRect(); return document.elementFromPoint(box.left + 40, box.bottom - 6)?.closest("a")?.target; }), "_blank");
    await brief.getByRole("button", { name: /^Back up to/ }).click();
    await page.locator("p[data-now]").waitFor();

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
    const popup = await busy.locator('figure [data-side="above"]').boundingBox();
    assert.ok(popup.y >= 0 && popup.y + popup.height < (await chart.boundingBox()).y + 80, "the reading stays above the pointer");
    await chart.press("Escape");
    assert.match(await title.innerText(), /^Price over time/);
    assert.deepEqual(await prices(), today);
    for (const width of [320, 360, 390]) {
        await busy.setViewportSize({ width, height: 800 });
        const wide = await line.evaluate(element => [element.scrollWidth, element.clientWidth, element.innerText]);
        assert.ok(wide[0] <= wide[1], `the line fits at ${width}: ${wide}`);
    }

    const wide = await open(1440);
    assert.equal(await word(wide).count(), 0);
    assert.equal(await wide.getByRole("group", { name: "Grading company" }).count(), 1);
    assert.deepEqual(errors, []);
});

test("the price change fits every width, keeps the longer stretches on a shorter chart, and is left out where there is none", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(7000);
    const open = kind => page.goto(new URL("/test/browser/value-estimate.html?case=" + kind, server.resolvedUrls.local[0]).href);
    const change = page.getByRole("region", { name: "Price change" }), names = () => change.locator("dt").allTextContents();
    await open("types");
    await change.locator("dt").first().waitFor();
    for (const width of [320, 360, 390, 820, 1440, 2560]) {
        await page.setViewportSize({ width, height: 844 });
        assert.deepEqual(await change.locator("dd > *").evaluateAll(parts => parts.filter(part => part.scrollWidth > part.clientWidth + 1).map(part => part.textContent)), [], "cut off at " + width);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll at " + width);
        if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/value-${width}.png` });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const range = name => page.getByRole("group", { name: "Range" }).getByRole("button", { name, exact: true }).click();
    assert.deepEqual(await names(), ["7 days", "30 days"]);
    await range("90D");
    await change.getByText("90 days").waitFor();
    await range("1Y");
    await change.getByText("1 year").waitFor();
    await range("30D");
    await page.locator("figure polyline").first().waitFor();
    assert.deepEqual(await names(), ["7 days", "30 days", "90 days", "1 year"]);
    // A slab has no TCGplayer price, and a price that looks wrong says nothing about the card.
    await page.locator("[data-now] [data-kind=condition]").click();
    await page.locator("#search-option-panel").getByRole("button", { name: "PSA", exact: true }).click();
    await page.locator("#search-option-panel").getByRole("button", { name: "7", exact: true }).click();
    await page.getByRole("slider", { name: /PSA 7 prices/ }).waitFor();
    assert.equal(await change.count(), 0);
    await open("wrong-price");
    await page.locator("figure polyline").first().waitFor();
    assert.equal(await change.count(), 0);
});
