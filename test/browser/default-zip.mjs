import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright-core";
import { DEFAULT_SHIPPING_ZIP } from "../../shared/shipping-zip.ts";
import { fixtureServer } from "./fixture-server.mjs";

const shots = process.env.POKESCOUT_ZIP_PICTURES;
const nudge = "Shipping to Kansas City, MO.";

test("a starting ZIP never blocks a search, and one tap swaps in the buyer's own", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    await Promise.all([360, 390, 820, 1440, 2560].map(async width => {
        const page = await browser.newPage({ viewport: { width, height: width < 1000 ? 844 : 1300 }, hasTouch: width < 1000 });
        t.after(() => page.close());
        page.setDefaultTimeout(15000);
        const errors = [], saved = [];
        let zip = { zip: DEFAULT_SHIPPING_ZIP, isDefault: true }, asked = 0;
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => {
            const request = route.request(), url = new URL(request.url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
                body: '<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>' });
            if (url.pathname === "/api/shipping-destination") {
                if (request.method() === "PUT") { zip = request.postDataJSON(); saved.push(zip.zip); }
                return route.fulfill({ json: zip });
            }
            if (url.pathname.startsWith("/api/zip/")) return route.fulfill({ json: { zip: "60601", city: "Chicago", state: "IL" } });
            if (url.pathname === "/api/card-search/interpret") { asked++; return route.fulfill({ status: 503, json: { error: "Offline fixture" } }); }
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", signInRequired: true, searches: null, available: true, costUsd: 0,
                account: { email: "buyer@example.com", name: "Buyer", picture: null } } });
            if (url.pathname.startsWith("/favorites/")) return route.fulfill({ path: existsSync(`client/public${url.pathname}`) ? `client/public${url.pathname}` : "client/public/favorites/base1-4.png" });
            return route.continue();
        });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(origin);
        const load = () => page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { App } = await import("/client/src/App.tsx");
            createRoot(document.getElementById("root")).render(React.createElement(App));
        });
        await load();
        const line = page.getByText(nudge), shot = name => shots && page.screenshot({ path: `${shots}/${name}-${width}.png` });
        await line.waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways scroll at ${width}`);
        await shot("find");

        // Searching goes straight ahead on the starting ZIP.
        await page.locator("#card-name").fill("Charizard");
        const reading = page.waitForRequest("**/api/card-search/interpret");
        await page.locator("#card-name").press("Enter"); await reading;
        assert.equal(asked, 1);
        assert.equal(await page.getByRole("dialog", { name: "Where should it ship?" }).count(), 0);

        await page.reload(); await load(); await line.waitFor();
        await page.getByRole("button", { name: "Use your ZIP" }).click();
        const prompt = page.getByRole("dialog", { name: "Where should it ship?" }), input = prompt.getByLabel("ZIP code");
        assert.equal(await input.inputValue(), DEFAULT_SHIPPING_ZIP);
        await shot("prompt");
        // The starting ZIP is selected, so typing replaces it.
        await page.keyboard.type("60601");
        await prompt.waitFor({ state: "detached" });
        assert.deepEqual(saved, ["60601"]);
        assert.equal(await line.count(), 0, "the line goes once a ZIP is chosen");
        const change = page.getByRole("button", { name: "Ships to 60601. Change ZIP" }), focused = button => button.evaluate(element => element === document.activeElement);
        await change.waitFor();
        assert.ok(await focused(change), "the focus stays by the ZIP when the button that asked for it goes");
        await change.click(); await prompt.waitFor(); await page.keyboard.press("Escape");
        await prompt.waitFor({ state: "detached" });
        assert.ok(await focused(change), "Escape gives the focus back");
        await shot("saved");

        // Someone who lives at the starting ZIP can keep it, and is not asked again.
        zip = { zip: DEFAULT_SHIPPING_ZIP, isDefault: true };
        await page.reload(); await load(); await line.waitFor();
        await page.getByRole("button", { name: "Use your ZIP" }).click();
        await prompt.getByRole("button", { name: "Save" }).click();
        await prompt.waitFor({ state: "detached" });
        assert.deepEqual([saved.at(-1), await line.count()], [DEFAULT_SHIPPING_ZIP, 0]);

        // Settings, or a phone's Account page, shows the starting ZIP too, and lets it be kept.
        zip = { zip: DEFAULT_SHIPPING_ZIP, isDefault: true };
        await page.reload(); await load(); await line.waitFor();
        const phone = width <= 640, place = phone ? "Account" : "Settings";
        if (width >= 1280) await page.getByRole("navigation", { name: "Tools and account" }).getByRole("button", { name: place }).click();
        else {
            await page.getByRole("button", { name: /^(open |close )?menu$/i }).click();
            await page.getByRole("button", { name: place }).or(page.getByRole("menuitem", { name: place })).first().click();
        }
        const drawer = phone ? page.getByRole("main") : page.getByRole("dialog", { name: place });
        await drawer.getByText("This is a starting ZIP in Kansas City, MO.").waitFor();
        assert.equal(await drawer.getByRole("button", { name: "Save ZIP" }).isEnabled(), true);
        if (!phone) await drawer.evaluate(panel => Promise.all(panel.getAnimations().map(animation => animation.finished)));
        await shot("settings");
        if (width < 1280 && !phone) {
            const menu = page.getByRole("button", { name: /^(open |close )?menu$/i });
            await page.keyboard.press("Escape");
            await drawer.waitFor({ state: "hidden" });
            assert.ok(await focused(menu), "closing Settings returns to the menu that opened it");
            await menu.click(); await page.keyboard.press("Tab"); await page.keyboard.press("Escape");
            assert.deepEqual([await focused(menu), await menu.getAttribute("aria-expanded")], [true, "false"]);
            assert.ok(await menu.evaluate(element => element.offsetWidth >= 44 && element.offsetHeight >= 44), "the menu button is a full tap target");
        }
        assert.deepEqual(errors, []);
    }));
});
