import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

const screens = [
    { name: "Check value", from: "/client/src/components/value/ValueLookup.tsx", part: "ValueLookup", box: "form[role=search] textarea" },
    { name: "Find a card", from: "/client/src/App.tsx", part: "App", box: "#card-name" },
    { name: "Flip a card", from: "/client/src/components/flips/FlipPage.tsx", part: "FlipPage", box: "form[role=search] textarea", newBox: true },
];

test("the search key puts a phone's keyboard away, and a mouse user keeps the box", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    for (const phone of [true, false]) for (const screen of screens) {
        // Flip opens its results as a new page with its own box, so there is no focus to keep.
        if (!phone && screen.newBox) continue;
        const page = await browser.newPage(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 1000 } });
        page.setDefaultTimeout(5000);
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
            // The answers don't matter: the keyboard goes as the search starts.
            if (/\/(find|interpret|flips)/.test(url.pathname) && url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: { error: "Not in this test." } });
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: false, searches: null, account: null, available: true, costUsd: 0 } });
            return route.continue();
        });
        await page.goto(origin);
        await page.evaluate(async ({ from, part }) => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const module = await import(from);
            createRoot(document.getElementById("root")).render(React.createElement(module[part]));
        }, screen);
        const box = page.locator(screen.box).first();
        await box.fill("1999 base set chansey");
        await page.waitForLoadState("networkidle");
        assert.equal(await box.evaluate(node => node === document.activeElement), true, `${screen.name} starts with the box in use`);
        await box.press("Enter");
        await page.waitForTimeout(300);
        // A lookup that failed can be run again without finding the button above the keyboard.
        if (screen.name === "Check value") await page.getByRole("button", { name: "Try again" }).waitFor();
        assert.equal(await page.locator(screen.box).first().evaluate(node => node === document.activeElement), !phone, `${screen.name}, ${phone ? "phone" : "mouse"}`);
        await page.close();
    }
});

// Android shrinks the page when its keyboard opens. A shorter window stands in for that here.
test("while a phone's keyboard is up the tabs step aside and Check value's suggestions get the room", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    page.setDefaultTimeout(5000);
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: true, searches: null, available: true, costUsd: 0,
            account: { email: "tester@example.com", name: "Tester", picture: null } } });
        return route.continue();
    });
    await page.goto(origin + "?view=value");
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { App } = await import("/client/src/App.tsx");
        createRoot(document.getElementById("root")).render(React.createElement(App));
    });
    const tabs = page.getByRole("navigation", { name: "Workspace" });
    await tabs.getByRole("button", { name: "Prices" }).click();
    const box = page.locator("form[role=search]:visible textarea");
    await box.tap();
    await page.setViewportSize({ width: 390, height: 440 });
    await page.waitForFunction(() => document.documentElement.hasAttribute("data-keyboard"));
    assert.equal(await tabs.isVisible(), false);
    // The first scroll does nothing on Android while the keyboard is still arriving, so a later one has to do it.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForFunction(() => [...document.querySelectorAll("form[role=search] textarea")].some(node => node.offsetParent && node.getBoundingClientRect().top < 40));
    await box.pressSequentially("char");
    const list = page.getByRole("listbox", { name: "Suggestions" });
    await list.waitFor();
    const [field, room, height] = [await box.boundingBox(), await list.boundingBox(), 440];
    assert.ok(field.y >= 0 && field.y < 40, `the box is at the top (${field.y})`);
    assert.ok(room.y + room.height <= height, "the whole list is on the screen");
    assert.ok(room.height > 250, `most of the space is suggestions (${room.height})`);
    // The keyboard can be put away with the box still in use, as Android's Back does.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => !document.documentElement.hasAttribute("data-keyboard"));
    assert.equal(await tabs.isVisible(), true);
});
