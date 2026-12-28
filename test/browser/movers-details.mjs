import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// Tapping a mover opens its details inside the list, under its row (no search, no provider call).
// One card is open at a time; the row, the close button, Escape and Back close it; only the two
// actions leave the page.
test("Movers card details open in place: one at a time, close by row, button, Esc and Back, actions route, link opens it, phone and desktop", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
    const errors = [], apiCalls = [], gapBatches = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(7000);
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/api/catalog/photo-gaps") {
            gapBatches.push(route.request().postDataJSON());
            return route.fulfill({ status: 204 });
        }
        if (url.pathname.startsWith("/api/")) { apiCalls.push(url.pathname); return route.abort(); }
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main style="max-width:1400px;margin:auto;padding:16px"></main>' });
        return route.continue();
    });
    const mount = async full => page.evaluate(async full => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { MoversPage } = await import("/client/src/components/movers/MoversPage.tsx");
        window.opened = []; window.found = [];
        const prices = n => Array.from({ length: 31 }, (_, i) => i % 3 === 0 || i === 30 ? 40 + i + n : null);
        const row = n => ({ tcgplayerId: String(1000 + n), name: `Card ${n}`, set: "Fixture Set", number: `${n}/100`, printing: "Holofoil",
            price: 70 + n, previousPrice: 50, changePct: 60 - n, changeUsd: 20 + n, sales7d: 9, sales30d: 30,
            ...full ? { moves: { "24h": 2.5, "7d": 60 - n, "30d": -12 }, range30: { low: 41, high: 80, avg: 55.5 }, history: { start: "2026-11-21", prices: prices(n) } }
                : n === 7 ? { moves: { "24h": 3.5 } } : {} });
        const load = async query => ({ status: "ready", generatedAt: "2026-12-21T13:03:00Z", window: query.window, direction: query.direction, minPrice: query.minPrice,
            rows: Array.from({ length: 60 }, (_, i) => row(i + 1)) });
        createRoot(document.querySelector("main")).render(React.createElement(MoversPage, {
            load, onCheckValue: r => window.opened.push(r.tcgplayerId), ...full ? { onFindCard: r => window.found.push(r.tcgplayerId) } : {} }));
    }, full);
    await page.addInitScript(() => localStorage.setItem("movers-list", JSON.stringify({ condition: "NM", window: "7d", direction: "up", minPrice: 20 })));
    await page.goto(origin + "?view=movers");
    await mount(true);
    const list = page.getByRole("list", { name: "Top movers" });
    await list.waitFor();
    const rows = list.locator("li > button[data-card]");
    const regions = page.getByRole("region", { name: /details$/ });
    const search = () => new URL(page.url()).searchParams;
    // The figures grid is always filled: its tiles cover it with no blank cell.
    const statsFilled = () => page.evaluate(() => {
        const grid = document.querySelector("[role=region] dl"), box = grid.getBoundingClientRect();
        const area = [...grid.children].reduce((sum, tile) => { const r = tile.getBoundingClientRect(); return sum + r.width * r.height; }, 0);
        return { count: grid.children.length, filled: area / (box.width * box.height) > 0.97 };
    });

    // A tap opens the card under its row: no Check value, no Find search, no request.
    await rows.nth(0).click();
    const region = page.getByRole("region", { name: "Card 1 details" });
    await region.waitFor();
    assert.equal(await rows.nth(0).getAttribute("aria-expanded"), "true");
    assert.equal(await rows.nth(0).getAttribute("aria-controls"), await region.getAttribute("id"));
    assert.equal(search().get("card"), "1001-holofoil");
    const rowBox = await rows.nth(0).boundingBox(), regionBox = await region.boundingBox(), nextBox = await rows.nth(1).boundingBox();
    assert.ok(regionBox.y >= rowBox.y + rowBox.height - 1 && nextBox.y >= regionBox.y + regionBox.height - 1, "the details sit between the card's row and the next row");
    assert.match(await region.innerText(), /\+59%\s*\+\$\d+\.\d\d\s*in 7 days/);
    assert.match(await region.innerText(), /30-day low\s*\$41\.00/);
    assert.deepEqual(await statsFilled(), { count: 6, filled: true });
    assert.match(await region.getByRole("img").getAttribute("aria-label"), /^Near Mint price from \$41\.00 on Nov 21 to \$71\.00 today/);
    // Desktop: picture, chart, then the move and figures, side by side.
    const chartBox = await region.locator("section").boundingBox();
    const statsBox = await region.locator("dl").boundingBox();
    assert.ok(chartBox.x < statsBox.x && Math.abs(chartBox.y - statsBox.y) < 120, "three columns on desktop");

    // Pointing at the chart, or the arrow keys, read a day; it goes back to today afterwards.
    const plot = region.getByRole("img").last(), reading = region.locator("figure p");
    assert.match(await reading.innerText(), /^\$71\.00 today$/);
    const area = await plot.boundingBox();
    await page.mouse.move(area.x + 1, area.y + 20);
    assert.match(await reading.innerText(), /^\$41\.00 on Nov 21$/);
    await page.mouse.move(area.x + 1, area.y - 200);
    assert.match(await reading.innerText(), /^\$71\.00 today$/);
    await plot.press("ArrowLeft");
    assert.match(await reading.innerText(), /^\$\d+\.\d\d on Dec \d+$/);
    await plot.press("End");
    assert.match(await reading.innerText(), /today$/);

    // The change switch moves the line and the shaded part of the chart.
    await region.getByRole("button", { name: "30 days" }).click();
    assert.match(await region.innerText(), /−12%[\s\S]*in 30 days/);
    assert.match(await region.innerText(), /Shaded: last 30 days/);

    // Opening another card closes the first: one open at a time.
    await rows.nth(2).click();
    await page.getByRole("region", { name: "Card 3 details" }).waitFor();
    assert.equal(await regions.count(), 1);
    assert.equal(await rows.nth(0).getAttribute("aria-expanded"), "false");
    assert.equal(search().get("card"), "1003-holofoil");
    assert.match(await page.getByRole("region", { name: "Card 3 details" }).innerText(), /in 7 days/, "a newly opened card starts on the list's period");

    // Tapping the open row closes it.
    await rows.nth(2).click();
    assert.equal(await regions.count(), 0);
    assert.equal(search().get("card"), null);
    // The close button and Escape close it too, and focus returns to the row.
    await rows.nth(1).click();
    await page.getByRole("button", { name: "Close details" }).click();
    assert.equal(await regions.count(), 0);
    await page.waitForFunction(() => document.activeElement?.dataset.card === "1002-holofoil");
    await rows.nth(1).click();
    await page.getByRole("region", { name: "Card 2 details" }).getByRole("button", { name: "30 days" }).focus();
    await page.keyboard.press("Escape");
    assert.equal(await regions.count(), 0);
    await page.waitForFunction(() => document.activeElement?.dataset.card === "1002-holofoil");
    // And Back.
    await rows.nth(4).click();
    await regions.first().waitFor();
    await page.goBack();
    await regions.first().waitFor({ state: "detached" });
    assert.equal(search().get("view"), "movers");

    // The dollar panel opens the card in the list.
    await page.getByRole("complementary", { name: "Biggest dollar moves" }).getByRole("button").first().click();
    // Card 60 is outside the first 50 rows. Wait for the list to expand and render that exact card.
    await page.getByRole("region", { name: "Card 60 details", exact: true }).waitFor();
    assert.equal(await regions.count(), 1);
    await page.getByRole("button", { name: "Close details" }).click();

    // Phone: the same in place, compact; the actions route.
    await page.setViewportSize({ width: 390, height: 844 });
    await rows.nth(1).click();
    const phone = page.getByRole("region", { name: "Card 2 details" });
    await phone.waitFor();
    assert.match(await phone.innerText(), /9 sales this week · 30 in 30 days/);
    assert.equal(await phone.locator("dl").isVisible(), false, "phones show the sales line, not the figures grid");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
    for (const name of ["Check value", "Find deals now", "Close details"]) {
        const box = await phone.getByRole("button", { name }).boundingBox();
        assert.ok(box.height >= 44, `${name} is a 44px target (${box.height})`);
    }
    await phone.getByRole("button", { name: "Check value" }).click();
    assert.equal(await regions.count(), 1, "the card stays open behind the page it opens, for Back");
    await rows.nth(3).click();
    await page.getByRole("region", { name: "Card 4 details" }).getByRole("button", { name: "Find deals now" }).click();
    assert.deepEqual(await page.evaluate(() => [window.opened, window.found]), [["1002"], ["1004"]]);

    // A link with a card opens the list with that card open and in view, even past No. 50.
    // An older snapshot without the new fields: no chart, no switch, and no Find deals now without a Find search.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => history.replaceState(null, "", "/?view=movers&card=1055-holofoil"));
    await page.reload();
    await mount(false);
    const linked = page.getByRole("region", { name: "Card 55 details" });
    await linked.waitFor();
    await page.waitForFunction(() => { const r = document.querySelector("[role=region]").getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; });
    assert.equal(await linked.getByRole("img").count(), 0);
    assert.equal(await linked.getByRole("group", { name: "Change over" }).count(), 0);
    assert.equal(await linked.getByRole("button", { name: "Find deals now" }).count(), 0);
    assert.deepEqual(await statsFilled(), { count: 2, filled: true }, "only the two sales tiles, side by side");
    await rows.nth(6).click();
    assert.match(await page.getByRole("region", { name: "Card 7 details" }).innerText(), /24-hour change\s*\+3\.5%/);
    assert.deepEqual(await statsFilled(), { count: 3, filled: true });

    assert.deepEqual(apiCalls, [], "opening details makes no data or provider requests");
    assert.ok(gapBatches.some(batch => batch.length > 1 && batch.every(gap => gap.where === "movers" && gap.reason === "no-source")));
    assert.deepEqual(errors, []);
});

test("Find deals now is the one filled button, first and bigger, and its light crosses once per opening", async t => {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const check = async ([width, text, reducedMotion]) => {
        const name = `${width} wide, ${text}px text${reducedMotion ? ", reduced motion" : ""}`;
        const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: reducedMotion ?? "no-preference" });
        page.setDefaultTimeout(7000);
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin || url.pathname.startsWith("/api/")) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main style="max-width:2200px;margin:auto;padding:16px"></main>' });
            return route.continue();
        });
        await page.goto(origin + "?view=movers");
        await page.evaluate(async text => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { MoversPage } = await import("/client/src/components/movers/MoversPage.tsx");
            document.documentElement.style.fontSize = `${text}px`;
            window.shines = 0;
            document.addEventListener("animationstart", event => { if (/shine/.test(event.animationName)) window.shines++; });
            const row = n => ({ tcgplayerId: String(n), name: `Card ${n}`, set: "Fixture Set", number: `${n}/100`, printing: "Holofoil", price: 70, previousPrice: 50, changePct: 40, changeUsd: 20,
                sales7d: 9, sales30d: 30, moves: { "24h": 2.5, "7d": 40, "30d": -12 } });
            const load = async query => ({ status: "ready", generatedAt: "2026-12-21T13:03:00Z", window: query.window, direction: query.direction, minPrice: 20, rows: [row(1), row(2)] });
            createRoot(document.querySelector("main")).render(React.createElement(MoversPage, { load, onCheckValue() {}, onSearch() {}, onFindCard() {} }));
        }, text);
        const rows = page.locator("button[data-card]"), shines = () => page.evaluate(() => window.shines), once = reducedMotion ? 0 : 1;
        await rows.first().click();
        const region = page.getByRole("region", { name: "Card 1 details" }), deals = region.getByRole("button", { name: "Find deals now" }), value = region.getByRole("button", { name: "Check value" });
        await deals.waitFor();
        await page.waitForTimeout(1500);
        assert.equal(await shines(), once, name);
        for (const period of ["24 hours", "30 days", "7 days"]) await region.getByRole("button", { name: period }).click();
        await page.waitForTimeout(600);
        assert.equal(await shines(), once, `${name}: changing the period doesn't play it again`);
        await rows.nth(1).click();
        await page.getByRole("region", { name: "Card 2 details" }).getByRole("button", { name: "Find deals now" }).waitFor();
        await page.waitForTimeout(600);
        assert.equal(await shines(), once * 2, `${name}: another card plays its own`);
        await rows.first().click();
        await deals.waitFor();
        const filled = await page.evaluate(() => {
            const probe = document.body.appendChild(document.createElement("i"));
            probe.style.background = "var(--primary)";
            const color = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return [...document.querySelectorAll("main button")].filter(button => button.getClientRects().length && [null, "::after"].some(part => getComputedStyle(button, part).backgroundColor === color)).map(button => button.textContent);
        });
        assert.deepEqual(filled, ["Find deals now"], name);
        const first = await deals.boundingBox(), second = await value.boundingBox();
        assert.ok(first.y < second.y || first.x < second.x, `${name}: it comes first`);
        assert.ok(first.height > second.height && second.height >= 44, `${name}: it is bigger, and both fit a finger`);
        for (const box of [first, second]) assert.ok(box.x >= 0 && box.x + box.width <= width, `${name}: no button is cut off`);
        const inside = await region.evaluate(el => { const box = el.getBoundingClientRect(); return [...el.querySelectorAll("button")].every(button => { const b = button.getBoundingClientRect(); return b.left >= box.left - 1 && b.right <= box.right + 1; }); });
        assert.ok(inside, `${name}: both stay inside the card`);
        // At 360 the stand-in font here is too wide for one row; the app's own font fits.
        if (text === 16 && width > 360) assert.ok(first.y + first.height > second.y, `${name}: they share a row`);
        const spill = await region.evaluate(el => [...el.querySelectorAll("button")].filter(button => button.scrollWidth > button.clientWidth + 1).map(button => button.textContent));
        assert.deepEqual(spill, [], `${name}: every word fits its button`);
        await page.close();
    };
    const sizes = [[360, 16], [390, 16], [390, 32], [360, 32], [820, 16], [1440, 16], [2560, 16], [1440, 32], [390, 16, "reduce"]];
    for (let at = 0; at < sizes.length; at += 4) await Promise.all(sizes.slice(at, at + 4).map(check));
});
