import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// Check value's scan button folds into the search field, stays that way after a reload, and opens the camera in either size.
test("The scan button folds, is remembered, and still scans in one tap", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(7000);
    await page.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box;margin:0}</style><main style="padding:16px"></main>' });
        if (url.pathname === "/api/value/find") return route.fulfill({ json: { input: "missing", options: [], target: null, notes: [], truncated: false } });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: {} });
        return route.continue();
    });
    const open = async () => {
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { ValueLookup } = await import("/client/src/components/value/ValueLookup.tsx");
            createRoot(document.querySelector("main")).render(React.createElement(ValueLookup));
        });
        await page.getByRole("combobox").waitFor();
    };
    const scan = page.getByRole("button", { name: /^Scan a card/ }), fold = page.getByRole("button", { name: "Minimize Scan" });
    const settled = () => page.waitForFunction(() => !("glide" in document.documentElement.dataset));
    const inside = async () => {
        const [button, field] = [await scan.boundingBox(), await page.getByRole("combobox").boundingBox()];
        return field.width > 320 && button.y >= field.y && button.y + button.height <= field.y + field.height && button.width >= 44 && button.height >= 44;
    };

    await open();
    assert.equal(await inside(), false);
    await fold.click();
    await fold.waitFor({ state: "detached" });
    await settled();
    assert.equal(await inside(), true);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Scan a card");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

    await open();
    assert.equal(await inside(), true, "remembered after a reload");
    // One button at a time in the field: Check while there are new words, Scan again once they're gone.
    const check = page.getByRole("button", { name: "Check", exact: true });
    await page.getByRole("combobox").fill("Dark Charizard 4/82 Team Rocket");
    assert.deepEqual([await check.isVisible(), await scan.isVisible()], [true, false]);
    // In the app's font that name is about 250px wide with the field's clear button beside it, on a phone with 328px to give.
    // (Chrome's clientWidth for a search field is the room for text, without the padding.)
    assert.ok(await page.getByRole("combobox").evaluate(input => input.clientWidth) >= 245, "a long name has room");
    await page.getByRole("combobox").fill("");
    assert.deepEqual([await check.isVisible(), await scan.isVisible()], [false, true]);
    const camera = page.waitForEvent("filechooser").catch(() => null);
    await scan.click();
    assert.ok(await Promise.race([camera, page.getByRole("dialog").waitFor().then(() => true)]));
    await open();
    await page.getByRole("button", { name: "Expand Scan" }).click();
    await fold.waitFor();
    await settled();
    assert.equal(await inside(), false);

    // A card on the page folds the button by itself, without changing what the person chose for the start.
    await page.getByRole("combobox").fill("missing");
    await page.keyboard.press("Enter");
    await page.getByText(/No card in the price catalog/).waitFor();
    await settled();
    assert.equal(await inside(), true);
    await open();
    assert.equal(await fold.count(), 1);
    assert.deepEqual(errors, []);
});
