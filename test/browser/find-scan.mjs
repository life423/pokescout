import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

test("Find keeps the search explicit when the scanner expands, fails or offers multiple printings", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });
    page.setDefaultTimeout(6500);
    const asked = [], errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const card = { name: "Charizard", number: "4/102", set: "Base Set", finish: "holo", edition: "unlimited", firstEdition: false, catalogId: "base1-4", image: null };
    let options = [];
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (/^\/favorites\/[\w-]+\.png$/.test(url.pathname)) return route.fulfill({ path: "client/public" + url.pathname });
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<main id="root"></main>' });
        if (url.pathname === "/api/value/scan") return route.fulfill({ json: { id: "scan", reading: card, options } });
        if (url.pathname === "/api/card-search/interpret") {
            asked.push(route.request().postDataJSON());
            return route.fulfill({ status: 503, json: { error: "Offline fixture" } });
        }
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: true, isAdmin: false, searches: null, available: true,
            account: { email: "tester@example.com", name: "Tester", picture: null } } });
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { App } = await import("/client/src/App.tsx");
        createRoot(document.getElementById("root")).render(React.createElement(App));
    });
    const scan = page.getByRole("button", { name: /^Scan a card/ });
    const find = page.locator("form:has(#card-name) button[type=submit]");
    const expand = page.getByRole("button", { name: "Expand Scan" });
    await scan.waitFor();
    for (const width of [320, 768, 1366, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const box = await scan.boundingBox(), submit = await find.boundingBox();
        assert.ok(box.height >= 44 && box.y >= submit.y + submit.height);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: process.env.POKESCOUT_SHOTS + "/find-" + width + ".png" });
    }
    assert.equal(await expand.innerText(), "");
    await expand.tap();
    const minimize = page.getByRole("button", { name: "Minimize Scan" });
    await minimize.waitFor();
    for (const width of [320, 768, 1366, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const left = await scan.boundingBox(), right = await minimize.boundingBox();
        const frame = await page.locator("form:has(#card-name) > div").first().boundingBox();
        assert.ok(Math.abs(left.x - frame.x - (frame.x + frame.width - right.x - right.width)) <= 1, "equal scanner insets at " + width);
    }
    if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: process.env.POKESCOUT_SHOTS + "/expanded.png" });
    await minimize.tap();
    await expand.waitFor();
    await expand.press("Enter");
    await minimize.press("Enter");
    await scan.tap();
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    const photo = { name: "card.png", mimeType: "image/png", buffer: await readFile("client/public/favorites/base1-4.png") };
    const input = page.locator("form:has(#card-name) input[capture]");
    await input.setInputFiles(photo);
    await page.getByText(/No match found/).waitFor();
    options = [card];
    await input.setInputFiles(photo);
    await page.waitForFunction(() => document.querySelector("#card-name").value.includes("Charizard"));
    assert.equal(asked.length, 0);
    await page.getByRole("button", { name: "New search" }).tap();
    options = [card, { ...card, firstEdition: true, edition: "first-edition" }];
    await input.setInputFiles(photo);
    await page.getByRole("button", { name: /Charizard.*1st Edition/ }).tap();
    assert.match(await page.locator("#card-name").inputValue(), /Charizard/);
    assert.equal(asked.length, 0);
    await Promise.all([page.waitForResponse("**/api/card-search/interpret"), find.tap()]);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].overrides.edition, "first-edition");
    assert.equal(asked[0].overrides.number, "4/102");
    assert.deepEqual(errors, []);
});
