import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

const LINKS = ["Recent cards", "Movers", "Admin", "Settings", "Sign out"];

async function openApp(t, { reducedMotion = "reduce", ...viewport } = {}) {
    const server = await fixtureServer(t);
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
    const button = page.locator("header").getByRole("button", { name: "Menu", exact: true }), panel = page.getByRole("navigation", { name: "Menu", exact: true });
    await button.waitFor();
    const client = await page.context().newCDPSession(page);
    const finger = (type, box) => client.send("Input.dispatchTouchEvent", { type, touchPoints: box ? [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] : [] });
    const place = name => panel.getByRole("button", { name, exact: true }).boundingBox();
    const settled = () => page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== "running" || animation.effect.getComputedTiming().iterations === Infinity));
    const show = async () => { await button.tap(); await panel.waitFor(); await settled(); };
    const closed = async () => { await panel.waitFor({ state: "hidden" }); assert.equal(await button.getAttribute("aria-expanded"), "false"); };
    return { page, errors, button, panel, finger, place, show, closed, settled };
}

test("the phone menu opens over everything, and closed leaves nothing to see, tap or read", async t => {
    const { page, errors, button, panel, show, closed } = await openApp(t);
    const reachable = () => page.evaluate(() => [...document.querySelectorAll("main, header nav, header a")].filter(part => !part.closest("[inert]")).length);
    const before = await reachable();
    assert.ok(before >= 3);
    assert.equal(await panel.count(), 0);
    assert.equal(await page.getByRole("button", { name: "Sign out" }).count(), 0);
    const closings = [
        ["the button", () => button.tap()], ["Escape", () => page.keyboard.press("Escape")],
        ["Android's Back", async () => assert.equal(await page.evaluate(() => window.__pokescoutBack()), true)],
        ["a tap on empty space", () => page.touchscreen.tap(195, 640)],
    ];
    for (const [way, close] of closings) {
        await show();
        assert.deepEqual(await panel.getByRole("button").evaluateAll(all => all.map(link => link.firstElementChild.textContent)), LINKS);
        assert.equal(await reachable(), 1, "the page behind waits; only the tabs stay in use");
        await panel.getByText("tester@example.com").waitFor();
        await close();
        await closed();
        assert.equal(await reachable(), before, `${way} gives the page back`);
        assert.equal(await page.evaluate(() => document.body.style.overflow), "");
    }
    // The tabs show over the menu, and going to one puts it away.
    const tabs = page.getByRole("navigation", { name: "Workspace" }), colors = () => tabs.locator("svg").evaluateAll(icons => icons.map(icon => getComputedStyle(icon).color));
    const usual = await colors();
    await show();
    const over = await colors();
    assert.equal(new Set(over).size, 4, "each tab takes the band's color at its place");
    assert.ok(over.every((color, i) => color !== usual[i]));
    await tabs.getByRole("button", { name: "Grade" }).tap();
    await closed();
    assert.equal(await page.title(), "Pokescout · Grade a card");
    // A keyboard lands on the first link and gets its place back.
    await button.focus(); await page.keyboard.press("Enter"); await panel.waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.firstElementChild.textContent), "Recent cards");
    await page.keyboard.press("Tab"); await page.keyboard.press("Enter");
    await closed();
    assert.equal(await page.title(), "Pokescout · Movers");
    await button.tap(); await panel.waitFor();
    assert.equal(await panel.locator('[aria-current="page"]').evaluate(link => link.firstElementChild.textContent), "Movers");
    assert.deepEqual(errors, []);
});

test("a finger lights the link under it, picks where it lets go, and can slide away to pick nothing", async t => {
    const { page, errors, panel, finger, place, show, closed } = await openApp(t);
    const lit = async name => {
        await page.waitForFunction(name => (document.querySelector("[data-lit]")?.firstElementChild.textContent ?? null) === name, name);
        assert.ok(await panel.locator("[data-lit]").count() <= 1);
    };
    await show();
    await finger("touchStart", await place("Recent cards"));
    await lit("Recent cards");
    await finger("touchMove", await place("Admin"));
    await lit("Admin");
    await finger("touchMove", { x: 0, y: 640, width: 390, height: 10 });
    await lit(null);
    await finger("touchEnd");
    assert.equal(await panel.isVisible(), true, "letting go beside the links picks nothing");
    await finger("touchStart", await place("Recent cards"));
    await finger("touchMove", await place("Movers"));
    await finger("touchEnd");
    await closed();
    assert.equal(await page.title(), "Pokescout · Movers");
    assert.deepEqual(errors, []);
});

test("with its motion on, a pick opens the page once and what opened gets the next tap", async t => {
    const { page, errors, button, panel, place, show, closed } = await openApp(t, { reducedMotion: "no-preference" });
    // The words never show before the circle is behind them.
    await button.tap();
    assert.equal(await panel.evaluate(element => getComputedStyle(element).opacity), "0");
    await panel.getByRole("button", { name: "Settings" }).tap();
    const drawer = page.getByRole("dialog", { name: "Settings" });
    await drawer.waitFor();
    assert.equal(await button.evaluate(element => getComputedStyle(element).pointerEvents), "none", "the folding menu's button doesn't take the drawer's taps");
    await closed();
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
    assert.ok(await button.evaluate(element => element === document.activeElement), "closing Settings returns to the menu's button");
    await show();
    const box = await place("Movers");
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await closed();
    assert.equal(await page.title(), "Pokescout · Movers");
    assert.equal(await page.evaluate(() => history.state.depth), 1, "two quick taps open it once");
    assert.deepEqual(errors, []);
});

test("every link fits small phones and large text, clear of the button", async t => {
    const { page, button, panel, show } = await openApp(t);
    for (const [width, height, text] of [[320, 568, 16], [360, 640, 16], [360, 780, 32], [390, 844, 16], [390, 844, 32], [430, 932, 16], [640, 360, 16]]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(size => { document.documentElement.style.fontSize = `${size}px`; }, text);
        await show();
        const name = `${width}x${height} at ${text}px`, corner = await button.boundingBox(), at = `${name}: `;
        const boxes = await panel.locator("li > button").evaluateAll(all => all.map(link => { const box = link.getBoundingClientRect(), words = link.querySelector("svg text").getBoundingClientRect(); return { words: { left: words.left, right: words.right + 6 }, left: box.left, right: box.right, top: box.top, bottom: box.bottom, height: box.height }; }));
        assert.equal(boxes.length, LINKS.length);
        for (const box of boxes) {
            assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height, `${at}a link runs off the screen`);
            assert.ok(box.height >= 36 && (height < 400 || box.height >= 44), `${at}a link is too small to tap (${box.height})`);
            assert.ok(box.words.left >= 12 && box.words.right <= width - 12, `${at}the words run into the screen's edge`);
            assert.ok(box.words.right < corner.x || box.top >= corner.y + corner.height || box.bottom <= corner.y, `${at}a link touches the button`);
        }
        const tabs = await page.getByRole("navigation", { name: "Workspace" }).getByRole("button").first().boundingBox();
        assert.ok(boxes.at(-1).bottom <= tabs.y, `${at}Sign out runs under the tabs`);
        if (height > 416) {
            const email = await panel.getByText("tester@example.com").boundingBox();
            assert.ok(email.y >= boxes.at(-1).bottom && email.y + email.height <= tabs.y + 4, `${at}the account fits between the links and the tabs`);
        }
        await button.tap();
        await panel.waitFor({ state: "hidden" });
    }
});

test("the band's letters are holes: the menu shows through them, exactly where the light letters were", async t => {
    const { page, button, panel, settled } = await openApp(t);
    const color = (x, y) => page.screenshot({ clip: { x, y, width: 1, height: 1 } }).then(png => page.evaluate(async data => {
        const picture = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob()), canvas = new OffscreenCanvas(1, 1).getContext("2d");
        canvas.drawImage(picture, 0, 0); return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
    }, png.toString("base64")));
    const near = (a, b) => a.every((value, i) => Math.abs(value - b[i]) <= 12);
    await button.tap(); await panel.waitFor(); await settled();
    // The upright of the i in "Admin", and the same height just outside the word.
    const row = panel.getByRole("button", { name: "Admin", exact: true });
    const stem = await row.locator("svg").first().locator("text").evaluate(text => { const at = text.getExtentOfChar(3), box = text.getBoundingClientRect(), origin = text.ownerSVGElement.getBoundingClientRect(); return { x: Math.floor(origin.x + at.x + at.width / 2), y: Math.round(box.y + box.height / 2), outside: Math.round(box.x - 14) }; });
    const [letter, behind] = [await color(stem.x, stem.y), await color(stem.outside, stem.y)];
    assert.ok(letter[0] > 200 && behind[0] < 70, `light letters on the dark menu (${letter} on ${behind})`);
    await row.evaluate(link => link.setAttribute("data-lit", "true"));
    await settled();
    const [hole, band] = [await color(stem.x, stem.y), await color(stem.outside, stem.y)];
    assert.ok(near(hole, behind), `the letter shows the menu (${hole}, not ${behind})`);
    assert.ok(Math.min(...band) > 140, `the band is there (${band})`);
});
