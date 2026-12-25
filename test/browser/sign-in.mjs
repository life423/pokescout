import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// Set POKESCOUT_SHOTS to a folder to keep a picture of each state.
const shots = process.env.POKESCOUT_SHOTS;

test("the Google button is a plain link that never stays stuck on Opening Google", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = new URL(server.resolvedUrls.local[0]).origin;
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(8000);
    // How the server's sign-in address behaves: opens nothing (as in a browser pane inside another app), or answers.
    let opens = false, started = 0;
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
        if (url.pathname === "/account/google/start") {
            started++;
            assert.ok(route.request().isNavigationRequest(), "the page itself goes there");
            return opens ? route.fulfill({ contentType: "text/html", body: "<h1>Google</h1>" }) : route.fulfill({ status: 204 });
        }
        if (url.pathname === "/api/account") return route.fulfill({ json: { signInRequired: true, isAdmin: false, available: true, account: null, searches: null } });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 401, json: { error: "Sign in to continue.", code: "SIGN_IN_REQUIRED" } });
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { App } = await import("/client/src/App.tsx");
        await import("/client/src/styles/tokens.css"); await import("/client/src/styles/base.css");
        createRoot(document.getElementById("root")).render(React.createElement(App));
    });
    const button = page.getByRole("link", { name: "Continue with Google" }), opening = page.getByRole("link", { name: "Opening Google…" });
    await button.waitFor();
    for (const width of [360, 390, 820, 1440, 2560]) {
        await page.setViewportSize({ width, height: width < 700 ? 844 : 1300 });
        assert.ok((await button.boundingBox()).height >= 44);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (shots) { await fs.mkdir(shots, { recursive: true }); await page.screenshot({ path: `${shots}/sign-in-${width}.png` }); }
    }
    await page.setViewportSize({ width: 390, height: 844 });

    await button.click();
    await opening.waitFor();
    await opening.click({ force: true });
    assert.equal(started, 1, "a second tap while it opens starts nothing new");
    await button.waitFor();
    assert.match(await page.getByRole("status").textContent(), /Try again/);
    if (shots) await page.screenshot({ path: `${shots}/sign-in-slow-390.png` });

    await button.click();
    await opening.waitFor();
    assert.equal(await page.getByRole("status").count(), 0);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await button.waitFor({ timeout: 1000 });

    opens = true;
    await button.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Google" }).waitFor();
    assert.equal(new URL(page.url()).pathname, "/account/google/start");
});
