import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// Tapping a mover opens its details (no search, no provider call). Arrows step through the list;
// Escape, the close button and Back close it; only the two buttons leave the page.
test("Movers card details: a tap opens the panel, arrows step, Esc and Back close, the buttons route, on phone and desktop", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
    const errors = [], apiCalls = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(7000);
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname.startsWith("/api/")) { apiCalls.push(url.pathname); return route.abort(); }
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main style="max-width:1400px;margin:auto;padding:16px"></main>' });
        return route.continue();
    });
    await page.goto(origin + "?view=movers");
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { MoversPage } = await import("/client/src/components/movers/MoversPage.tsx");
        window.loads = 0; window.opened = []; window.found = [];
        const prices = n => Array.from({ length: 31 }, (_, i) => i % 3 === 0 || i === 30 ? 40 + i + n : null);
        const row = n => ({ tcgplayerId: String(1000 + n), name: `Card ${n}`, set: "Fixture Set", number: `${n}/100`, printing: "Holofoil",
            price: 70 + n, previousPrice: 50, changePct: 60 - n, changeUsd: 20 + n, sales7d: 9, sales30d: 30,
            moves: { "24h": 2.5, "7d": 60 - n, "30d": -12 }, range30: { low: 41, high: 80, avg: 55.5 }, history: { start: "2026-11-21", prices: prices(n) } });
        const load = async query => { window.loads++; return { status: "ready", generatedAt: "2026-12-21T13:03:00Z", window: query.window, direction: query.direction, minPrice: query.minPrice,
            rows: Array.from({ length: 12 }, (_, i) => row(i + 1)) }; };
        createRoot(document.querySelector("main")).render(React.createElement(MoversPage, {
            load, onOpenCard: (id, r) => window.opened.push(id), onFindCard: r => window.found.push(r.tcgplayerId) }));
    });
    const list = page.getByRole("list", { name: "Top movers" });
    await list.waitFor();
    const rows = list.locator("li > button");
    const dialog = page.getByRole("dialog");
    const search = () => new URL(page.url()).searchParams;
    // The stats grid is always filled: its tiles cover it with no blank cell.
    const statsFilled = () => page.evaluate(() => {
        const grid = document.querySelector("dialog dl"), box = grid.getBoundingClientRect();
        const tiles = [...grid.children].map(tile => tile.getBoundingClientRect());
        const area = tiles.reduce((sum, r) => sum + r.width * r.height, 0);
        return { count: tiles.length, filled: area / (box.width * box.height) > 0.97 };
    });

    // A tap opens the details: no Check value, no Find search, no request.
    await rows.nth(0).click();
    await dialog.waitFor();
    assert.equal(await dialog.getByRole("heading", { level: 2 }).innerText(), "Card 1");
    assert.equal(search().get("card"), "1001-holofoil");
    assert.match(await dialog.innerText(), /No\. 1 rising this week/);
    assert.match(await dialog.innerText(), /1 of 12/);
    assert.match(await dialog.innerText(), /\+59%\s*\+\$\d+\.\d\d\s*in 7 days/);
    assert.match(await dialog.innerText(), /30-day low\s*\$41\.00/);
    assert.deepEqual(await statsFilled(), { count: 6, filled: true });
    assert.match(await dialog.getByRole("img").getAttribute("aria-label"), /^Near Mint price from \$41\.00 on Nov 21 to \$71\.00 today/);
    assert.equal(await rows.nth(0).getAttribute("data-selected"), "true");
    // Desktop: a 640px panel on the right.
    const wide = await dialog.boundingBox();
    assert.deepEqual([wide.x, wide.width], [800, 640]);

    // The change switch, then the arrows and the arrow keys step through the list without closing.
    await dialog.getByRole("button", { name: "30 days" }).click();
    assert.match(await dialog.innerText(), /−12%[\s\S]*in 30 days/);
    assert.match(await dialog.innerText(), /Shaded: last 30 days/);
    await dialog.getByRole("button", { name: "Next card" }).click();
    assert.match(await dialog.innerText(), /2 of 12/);
    assert.equal(search().get("card"), "1002-holofoil");
    assert.match(await dialog.innerText(), /in 7 days/, "a new card starts on the list's window");
    await page.keyboard.press("ArrowRight");
    assert.equal(await dialog.getByRole("heading", { level: 2 }).innerText(), "Card 3");
    await page.keyboard.press("ArrowLeft");
    assert.equal(await dialog.getByRole("heading", { level: 2 }).innerText(), "Card 2");
    assert.equal(await dialog.getByRole("button", { name: "Previous card" }).isDisabled(), false);

    // Escape closes; focus returns to the card's row; the address loses the card.
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(search().get("card"), null);
    await page.waitForFunction(() => document.activeElement?.dataset.card === "1002-holofoil");

    // Back closes it too.
    await rows.nth(4).click();
    await dialog.waitFor();
    await page.goBack();
    await dialog.waitFor({ state: "detached" });
    assert.equal(search().get("view"), "movers");

    // Phone: a bottom sheet under the top 64px; the buttons route and close it.
    await page.setViewportSize({ width: 390, height: 844 });
    await rows.nth(1).click();
    await dialog.waitFor();
    const sheet = await dialog.boundingBox();
    assert.deepEqual([sheet.x, sheet.y, sheet.width], [0, 64, 390]);
    assert.ok(await page.evaluate(() => document.querySelector("dialog").scrollWidth <= 390), "no sideways scroll in the sheet");
    await dialog.getByRole("button", { name: "Check full value" }).click();
    await dialog.waitFor({ state: "detached" });
    await rows.nth(2).click();
    await dialog.getByRole("button", { name: "Close" }).click();
    await dialog.waitFor({ state: "detached" });
    await rows.nth(3).click();
    await dialog.getByRole("button", { name: "Find a copy to buy" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(() => [window.opened, window.found]), [["1002"], ["1004"]]);

    // Opening a link with a card in it shows that card.
    await page.evaluate(() => history.replaceState(null, "", "/?view=movers&card=1006-holofoil"));
    await page.reload();
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { MoversPage } = await import("/client/src/components/movers/MoversPage.tsx");
        const row = n => ({ tcgplayerId: String(1000 + n), name: `Card ${n}`, set: "Fixture Set", number: `${n}/100`, printing: "Holofoil", price: 70, previousPrice: 50, changePct: 40, changeUsd: 20, sales7d: 9, sales30d: 30,
            ...n === 7 ? { moves: { "24h": 3.5 } } : {} });
        const load = async query => ({ status: "ready", generatedAt: "2026-12-21T13:03:00Z", window: query.window, direction: query.direction, minPrice: query.minPrice, rows: Array.from({ length: 8 }, (_, i) => row(i + 1)) });
        createRoot(document.querySelector("main")).render(React.createElement(MoversPage, { load, onOpenCard() {} }));
    });
    await dialog.waitFor();
    assert.equal(await dialog.getByRole("heading", { level: 2 }).innerText(), "Card 6");
    // An older snapshot without the new fields still opens: no chart, no switch, no Find button.
    assert.equal(await dialog.getByRole("img").count(), 0);
    assert.equal(await dialog.getByRole("group", { name: "Change over" }).count(), 0);
    assert.equal(await dialog.getByRole("button", { name: "Find a copy to buy" }).count(), 0);
    assert.match(await dialog.innerText(), /Sales, 7 days\s*9/);
    assert.deepEqual(await statsFilled(), { count: 2, filled: true }, "only the two sales tiles, side by side");
    // Sales plus the 24-hour change: three tiles, still no blank cell.
    await dialog.getByRole("button", { name: "Next card" }).click();
    assert.equal(await dialog.getByRole("heading", { level: 2 }).innerText(), "Card 7");
    assert.match(await dialog.innerText(), /24-hour change\s*\+3\.5%/);
    assert.deepEqual(await statsFilled(), { count: 3, filled: true });

    assert.deepEqual(apiCalls, [], "opening details makes no requests");
    assert.deepEqual(errors, []);
});
