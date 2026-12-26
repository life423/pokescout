import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

const ROWS = ["Flip", "Recent cards", "Movers", "Account", "Admin", "Sign out"];

async function openApp(t, { reducedMotion = "reduce", admin = true, ...viewport } = {}) {
    const server = await fixtureServer(t, { flip: true });
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0].replace("127.0.0.1", "localhost");
    const page = await browser.newPage({ viewport: { width: 390, height: 844, ...viewport }, reducedMotion, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>' });
        if (url.pathname === "/api/account") return route.fulfill({ json: { signInRequired: true, isAdmin: admin, flips: true, available: true, searches: { unlimited: true, freeToday: false, paid: 0, nextFreeAt: "" },
            account: { email: "tester@example.com", name: "Tester", picture: null } } });
        if (url.pathname === "/api/shipping-destination") return route.fulfill({ json: { zip: "12345" } });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: { error: "Not in this test." } });
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { App } = await import("/client/src/App.tsx");
        await import("/client/src/styles/tokens.css"); await import("/client/src/styles/base.css");
        createRoot(document.getElementById("root")).render(React.createElement(App));
    });
    const dock = page.locator("[data-dock-shell]"), menu = page.getByRole("navigation", { name: "Menu", exact: true }), tabs = page.getByRole("navigation", { name: "Workspace" });
    const toggle = page.getByRole("button", { name: /^(open|close) menu$/i });
    await toggle.waitFor();
    const settled = () => page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== "running" || animation.effect.getComputedTiming().iterations === Infinity));
    const show = async () => { await toggle.tap(); await menu.waitFor(); await settled(); };
    const closed = async () => { await page.waitForFunction(() => document.querySelector("[data-dock-shell] nav").inert); await settled(); assert.equal(await toggle.getAttribute("aria-label"), "Open menu"); assert.equal(await menu.count(), 0); };
    // What a finger would meet at a point.
    const hit = (x, y, selector) => page.evaluate(([x, y, selector]) => !!document.elementFromPoint(x, y)?.closest(selector), [x, y, selector]);
    return { page, errors, dock, menu, tabs, toggle, show, closed, settled, hit };
}

test("the dock grows into the menu over a waiting page, and every way of closing it gives the page back", async t => {
    const { page, errors, menu, tabs, toggle, show, closed, hit } = await openApp(t);
    assert.equal(await page.locator("header:has(h1) > button, header:has(h1) > div:not([data-dock-shell]) button").count(), 0, "the top right corner is empty");
    assert.equal(await menu.count(), 0);
    assert.equal(await page.getByRole("button", { name: "Sign out" }).count(), 0);
    // Where each sits, apart from the small press every button makes.
    const spot = () => page.locator("[data-dock-shell] > :last-child button").evaluateAll(all => all.map(({ offsetLeft, offsetTop, offsetWidth }) => [offsetLeft, offsetTop, offsetWidth])), before = await spot();
    assert.equal(await hit(195, 600, "[data-dock-shell]"), false, "closed, the hidden part takes no taps");
    const closings = [
        ["the button", () => toggle.tap()], ["Escape", () => page.keyboard.press("Escape")],
        ["Android's Back", async () => assert.equal(await page.evaluate(() => window.__pokescoutBack()), true)],
        ["the dimmed page", () => page.touchscreen.tap(195, 60)],
    ];
    for (const [way, close] of closings) {
        await show();
        assert.deepEqual(await menu.getByRole("button").allInnerTexts(), ROWS);
        assert.deepEqual(await spot(), before, "the tabs and the button never move");
        assert.equal(await page.locator("main").evaluate(main => main.inert), true, "the page behind waits");
        await close();
        await closed();
        assert.equal(await page.locator("main").evaluate(main => main.inert), false, `${way} gives the page back`);
        assert.equal(await page.evaluate(() => document.body.style.overflow), "");
        assert.equal(await page.title(), "Pokescout · Find a card");
    }
    // Flip lives in the menu, and Menu is lit while it's open.
    assert.equal(await toggle.getAttribute("data-here"), null);
    await show();
    await menu.getByRole("button", { name: "Flip" }).tap();
    await closed();
    assert.equal(await page.title(), "Pokescout · Flip a card");
    assert.equal(await toggle.getAttribute("data-here"), "true");
    // One tap on a tab puts the menu away and goes there; a row does the same.
    await show();
    await tabs.getByRole("button", { name: "Grade" }).tap();
    await closed();
    assert.equal(await page.title(), "Pokescout · Grade a card");
    await show();
    await menu.getByRole("button", { name: "Movers" }).tap();
    await closed();
    assert.equal(await page.title(), "Pokescout · Movers");
    await show();
    assert.equal(await menu.locator('[aria-current="page"]').innerText(), "Movers");
    await menu.getByRole("button", { name: "Account" }).tap();
    await closed();
    assert.equal(await page.title(), "Pokescout · Account");
    const main = page.getByRole("main");
    for (const text of ["tester@example.com", "Unlimited searches", "Ship to ZIP code"]) await main.getByText(text).waitFor();
    assert.equal(await tabs.locator("[aria-current]").count(), 0, "Account is in the menu, not one of the tabs");
    await show();
    assert.equal(await menu.locator('[aria-current="page"]').innerText(), "Account");
    assert.equal(await page.evaluate(() => window.__pokescoutBack()), true);
    await closed();
    assert.equal(await page.title(), "Pokescout · Account", "Back closes the menu first");
    assert.equal(await page.evaluate(() => window.__pokescoutBack()), true);
    await page.waitForFunction(() => document.title === "Pokescout · Movers");
    assert.deepEqual(errors, []);
});

test("a keyboard goes into the menu, moves with the arrows, stays in the dock and gets its place back", async t => {
    const { page, menu, toggle, closed } = await openApp(t);
    const focused = () => page.evaluate(() => document.activeElement.innerText || document.activeElement.getAttribute("aria-label"));
    await toggle.focus(); await page.keyboard.press("Enter"); await menu.waitFor();
    assert.equal(await focused(), "Flip");
    for (const [key, name] of [["ArrowDown", "Recent cards"], ["ArrowUp", "Flip"], ["ArrowUp", "Sign out"], ["ArrowDown", "Flip"], ["Shift+Tab", "Close"], ["Tab", "Flip"]]) {
        await page.keyboard.press(key);
        assert.equal(await focused(), name, key);
    }
    await page.keyboard.press("Escape");
    await closed();
    assert.equal(await toggle.evaluate(element => element === document.activeElement), true);
});

test("the menu fits small phones and large text, its tabs are easy to tap, and nothing is hidden behind the dock", async t => {
    const { page, dock, menu, tabs, toggle, show, closed } = await openApp(t);
    for (const [width, height, text] of [[320, 568, 16], [360, 640, 16], [360, 740, 24], [360, 780, 32], [375, 812, 16], [390, 844, 16], [430, 932, 16], [640, 360, 16]]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(size => { document.documentElement.style.fontSize = `${size}px`; }, text);
        await page.waitForFunction(() => { const shell = document.querySelector("[data-dock-shell]"); return shell.style.getPropertyValue("--bar") === `${shell.lastElementChild.offsetHeight}px`; });
        const at = `${width}x${height} at ${text}px: `;
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${at}sideways scroll`);
        for (const button of await tabs.getByRole("button").or(toggle).all()) {
            const { small, spill } = await button.evaluate(tab => ({ small: Math.min(tab.offsetWidth, tab.offsetHeight), spill: tab.scrollWidth - tab.clientWidth }));
            assert.ok(small >= 44 && spill <= 0, `${at}${await button.innerText()} is ${small}px, and ${spill}px too narrow`);
        }
        // The end of the page scrolls clear of the dock. The page can still be growing to its new
        // size, so this scrolls and measures together until it does.
        const ends = () => page.evaluate(() => { scrollTo(0, document.documentElement.scrollHeight); return [document.querySelector("main footer").getBoundingClientRect().bottom, document.querySelector("[data-dock-shell]").lastElementChild.getBoundingClientRect().top]; });
        let [end, bar] = await ends();
        for (const until = Date.now() + 2000; end > bar && Date.now() < until; [end, bar] = await ends()) await page.waitForTimeout(50);
        assert.ok(end <= bar, `${at}the page ends behind the dock (${end} past ${bar})`);
        await show();
        const card = await dock.boundingBox();
        assert.ok(card.x === 0 && card.width === width && card.y >= 40, `${at}the open dock fits (${JSON.stringify(card)})`);
        assert.ok(await menu.evaluate(element => element.scrollWidth <= element.clientWidth), `${at}a row is too wide`);
        for (const name of ROWS) {
            const row = menu.getByRole("button", { name, exact: true });
            await row.scrollIntoViewIfNeeded();
            const box = await row.boundingBox();
            assert.ok(box.height >= 54 && box.y >= card.y - 1 && box.y + box.height <= bar + 1, `${at}${name} can be reached`);
        }
        if (text === 16 && height > 600) assert.ok(await menu.evaluate(element => element.scrollHeight <= element.clientHeight), `${at}the menu needs no scrolling`);
        await toggle.tap();
        await closed();
    }
});

test("only the owner sees Admin, and the dock is just as tall as its rows", async t => {
    const { menu, dock, show } = await openApp(t, { admin: false });
    await show();
    assert.deepEqual(await menu.getByRole("button").allInnerTexts(), ROWS.filter(name => name !== "Admin"));
    const [card, first] = [await dock.boundingBox(), await menu.getByRole("button").first().boundingBox()];
    assert.ok(first.y - card.y < 32);
});

test("with its motion on, two quick taps leave the dock closed and the page in use", async t => {
    const { page, errors, toggle, closed } = await openApp(t, { reducedMotion: "no-preference" });
    const box = await toggle.boundingBox(), tap = () => page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await tap(); await tap();
    await closed();
    assert.equal(await page.locator("main").evaluate(main => main.inert), false);
    assert.deepEqual(errors, []);
});
