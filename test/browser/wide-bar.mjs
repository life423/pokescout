import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

test("Large screens show every page in the bar with no menu; smaller ones keep the menu", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    // The Sniper page sends 127.0.0.1 to localhost, for eBay's sign-in return.
    const origin = server.resolvedUrls.local[0].replace("127.0.0.1", "localhost");
    const page = await browser.newPage({ viewport: { width: 2560, height: 1300 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    let isAdmin = true, signedOut = false;
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
        if (url.pathname === "/api/account") return route.fulfill({ json: { signInRequired: true, isAdmin, flips: true, available: true, searches: { unlimited: true, freeToday: false, paid: 0, nextFreeAt: "" },
            account: signedOut ? null : { email: "tester@example.com", name: "Tester", picture: null } } });
        if (url.pathname === "/api/account/sign-out") { signedOut = true; return route.fulfill({ json: { signInRequired: true, available: true, account: null, searches: null } }); }
        if (url.pathname === "/api/shipping-destination") return route.fulfill({ json: { zip: "12345" } });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: { error: "Not in this test." } });
        return route.continue();
    });
    const start = async () => {
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { App } = await import("/client/src/App.tsx");
            await import("/client/src/styles/tokens.css"); await import("/client/src/styles/base.css");
            createRoot(document.getElementById("root")).render(React.createElement(App));
        });
        await pages.waitFor();
    };
    const pages = page.getByRole("navigation", { name: "Workspace" }), tools = page.getByRole("navigation", { name: "Tools and account" });
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    await start();

    // Every page opens in one click, is marked as the current one, and never moves the bar.
    const place = () => page.locator("header nav").evaluateAll(navs => navs.map(nav => Math.round(nav.getBoundingClientRect().x)));
    const before = await place();
    assert.equal(await menu.count(), 0);
    for (const [bar, name] of [[pages, "Check value"], [pages, "Flip a card"], [pages, "Movers"], [pages, "Grade a card"], [pages, "Sniper"], [tools, "Recent cards"], [tools, "Admin"], [pages, "Find a card"]]) {
        await bar.getByRole("button", { name, exact: true }).click();
        await bar.locator('[aria-current="page"]', { hasText: name }).waitFor();
        assert.equal(await page.locator('header [aria-current="page"]').count(), 1, name);
        assert.deepEqual(await place(), before, `${name} moved the bar`);
    }
    // The lit stretch of the header's bottom line sits on that line, and pointing at a tab shows that page's own color, not the open page's.
    assert.ok(await pages.evaluate(nav => Math.abs(nav.getBoundingClientRect().bottom - parseFloat(getComputedStyle(nav, "::after").bottom) - nav.closest("header").getBoundingClientRect().bottom)) <= 0.5, "the lit line is on the header's edge");
    const iconColor = name => pages.getByRole("button", { name, exact: true }).locator("svg").evaluate(svg => getComputedStyle(svg).color);
    const open = await iconColor("Find a card"), hovered = new Set([open]);
    for (const name of ["Check value", "Flip a card", "Movers", "Grade a card", "Sniper"]) {
        const quiet = await iconColor(name);
        await pages.getByRole("button", { name, exact: true }).hover();
        const lit = await iconColor(name);
        assert.notEqual(lit, quiet, `${name} lights up`);
        hovered.add(lit);
    }
    assert.equal(hovered.size, 6, "every page has its own color");
    await tools.getByRole("button", { name: "Settings" }).click();
    const drawer = page.getByRole("dialog", { name: "Settings" });
    await drawer.getByText("tester@example.com").waitFor();
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });

    await page.mouse.move(400, 700);
    await page.evaluate(() => document.activeElement.blur());

    // The bar stays on one line and inside the window at every width, and the menu takes over below it.
    for (const width of [2560, 1920, 1900, 1899, 1440, 1366, 1280, 1279, 1180, 1153, 1152, 1024, 961, 960, 820, 810, 800, 799, 768, 641, 390, 360]) {
        await page.setViewportSize({ width, height: 900 });
        const wide = width >= 1280;
        await (wide ? tools : menu).waitFor();
        assert.equal(await menu.count(), wide ? 0 : 1, `menu at ${width}`);
        assert.equal(await pages.getByRole("button", { name: "Sniper" }).count(), wide ? 1 : 0, `Sniper at ${width}`);
        const { overflow, height } = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - innerWidth, height: document.querySelector("header").offsetHeight }));
        assert.ok(overflow <= 0, `sideways scroll at ${width}`);
        // The words are in the bar wherever they fit; narrower, the menu has them.
        const recent = page.locator("header").getByRole("button", { name: "Recent cards", exact: true });
        assert.equal(await recent.count(), width >= 800 ? 1 : 0, `Recent cards at ${width}`);
        if (width < 800) { await menu.click(); assert.equal(await recent.count(), 1, `Recent cards in the menu at ${width}`); await page.keyboard.press("Escape"); }
        assert.ok(height <= 100, `the header wraps at ${width} (${height}px)`);
        if (wide) {
            await page.waitForFunction(shown => [...document.querySelectorAll('nav[aria-label="Tools and account"] span')].every(span => getComputedStyle(span).opacity === shown), width >= 1900 ? "1" : "0");
            const boxes = await page.locator("header > *").evaluateAll(items => items.map(item => item.getBoundingClientRect()).map(({ left, right }) => ({ left, right })));
            for (let i = 1; i < boxes.length; i++) assert.ok(boxes[i].left >= boxes[i - 1].right, `the bar overlaps at ${width}`);
        }
    }

    // Resizing from phone width back across breakpoints keeps the active pill centered on its tab.
    await page.setViewportSize({ width: 390, height: 900 });
    await pages.getByRole("button", { name: "Value" }).click();
    for (const width of [820, 1280, 1440, 900, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForFunction(() => {
            const nav = document.querySelector('nav[aria-label="Workspace"]');
            const pill = nav?.firstElementChild, active = nav?.querySelector('[aria-current="page"]');
            if (!pill || !active) return false;
            const a = pill.getBoundingClientRect(), b = active.getBoundingClientRect();
            return Math.abs(a.left - b.left) <= 1.5 && Math.abs(a.width - b.width) <= 1.5;
        });
    }

    // Laptops: hovering or tabbing to an icon shows its name.
    await page.setViewportSize({ width: 1440, height: 900 });
    const admin = tools.getByRole("button", { name: "Admin", exact: true }), name = admin.locator("span");
    await admin.hover();
    await page.waitForFunction(span => getComputedStyle(span).opacity === "1", await name.elementHandle());
    await page.mouse.move(400, 600);
    await tools.getByRole("button", { name: "Recent cards" }).focus();
    await page.keyboard.press("Tab");
    await page.waitForFunction(span => getComputedStyle(span).opacity === "1", await name.elementHandle());

    await tools.getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("heading", { name: "Sign in to Pokescout" }).waitFor();
    assert.equal(await tools.count(), 0);

    // Someone who isn't the owner never sees the owner's tools.
    isAdmin = false; signedOut = false;
    await start();
    assert.deepEqual(await tools.getByRole("button").allTextContents(), ["Recent cards", "Settings", "Sign out"]);
    assert.deepEqual(errors, []);
});

test("On a phone both bars are see-through, taps between the tabs reach the page, and only the open tab's icon is lit", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0].replace("127.0.0.1", "localhost");
    const page = await browser.newPage({ viewport: { width: 360, height: 780 }, reducedMotion: "reduce", hasTouch: true, isMobile: true });
    page.setDefaultTimeout(5000);
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
        if (url.pathname === "/api/account") return route.fulfill({ json: { signInRequired: true, isAdmin: true, flips: true, available: true, searches: { unlimited: true, freeToday: false, paid: 0, nextFreeAt: "" },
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
    const tabs = page.getByRole("navigation", { name: "Workspace" });
    for (const name of ["Value", "Flip", "Grade", "Find"]) {
        await tabs.getByRole("button", { name, exact: true }).click();
        await tabs.locator('[aria-current="page"]', { hasText: name }).waitFor();
        await page.waitForTimeout(400);
        const look = await tabs.evaluate(nav => {
            const paint = color => { const probe = document.createElement("i"); probe.style.color = `var(${color})`; nav.append(probe); const value = getComputedStyle(probe).color; probe.remove(); return value; };
            const open = nav.querySelector("[aria-current]"), bar = nav.getBoundingClientRect();
            const icons = [...nav.querySelectorAll("button svg")].map(svg => getComputedStyle(svg).color === paint("--primary"));
            const corner = [...document.querySelector("header [aria-label=Menu]").parentElement.parentElement.querySelectorAll("button")];
            return { edges: [bar.left, innerWidth - bar.right, innerHeight - bar.bottom].map(Math.round), solid: getComputedStyle(nav).backgroundColor,
                fadeTaps: nav.contains(document.elementFromPoint(innerWidth / 2, bar.top + 10)),
                lit: icons.filter(Boolean).length, openLit: getComputedStyle(open.querySelector("svg")).color === paint("--primary"),
                small: Math.min(...[...nav.querySelectorAll("button"), ...corner].map(button => Math.min(button.offsetWidth, button.offsetHeight))),
                corner: corner.length === 1 && corner.every(button => getComputedStyle(button).backgroundColor === paint("--bar-button")) };
        });
        assert.deepEqual(look.edges, [0, 0, 0], `${name}: the bar fades into the bottom of the screen`);
        assert.equal(look.solid, "rgba(0, 0, 0, 0)", `${name}: the bar has no box`);
        assert.ok(!look.fadeTaps, `${name}: the fade above the tabs doesn't swallow taps`);
        assert.ok(look.lit === 1 && look.openLit, `${name}: only the open tab's icon is lit`);
        assert.ok(look.small >= 44, `${name}: every button is big enough to tap (${look.small})`);
        assert.ok(look.corner, `${name}: the header's one button is see-through too`);
    }
    // The header's menu opens over the page, not under it.
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    assert.ok(await page.getByRole("button", { name: "Settings", exact: true }).evaluate(item => { const box = item.getBoundingClientRect(); return item.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)); }), "the menu is on top");
    // On a short screen the open menu covers the tabs, and once closed the corner drops back under drawers and prompts.
    const above = over => page.waitForFunction(over => {
        const layer = at => +getComputedStyle(at).zIndex, corner = document.querySelector("header [aria-label=Menu]").parentElement.parentElement;
        return layer(corner) > layer(document.querySelector("nav[aria-label=Workspace]")) === over;
    }, over, { timeout: 5_000 });
    await above(true);
    await page.keyboard.press("Escape");
    await above(false);
});
