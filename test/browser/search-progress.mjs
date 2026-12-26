import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

test("Find keeps a collector's condition and lands only newly kept photos on their own spot", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    for (const width of [360, 390, 820, 1440, 2560]) {
        const page = await browser.newPage({ viewport: { width, height: 960 }, hasTouch: width < 1000 });
        const errors = [];
        page.setDefaultTimeout(4000);
        page.on("pageerror", error => { errors.push(error.message); t.diagnostic(error.message); });
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
                body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="max-width:1440px;margin:auto"></main>' });
            if (url.pathname === "/api/card-search/interpret") return route.fulfill({ status: 400, json: { error: "End of fixture" } });
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: false, searches: null, account: null, available: true } });
            if (url.pathname.startsWith("/favorites/")) return route.fulfill({ path: "client/public/favorites/base1-4.png" });
            return route.continue();
        });
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { App } = await import("/client/src/App.tsx");
            const { SearchProgress } = await import("/client/src/components/find/SearchProgress.tsx");
            const { searchSpots } = await import("/client/src/components/find/cards-to-beat.ts");
            const spots = searchSpots("any"), conditions = ["near-mint", "near-mint", "near-mint", "near-mint", "heavily-played", "near-mint", "near-mint"];
            const root = createRoot(document.getElementById("root"));
            root.render(React.createElement(App));
            const listings = [55, 35, 55, 55, 55, 12, 90].map((price, i) => ({
                id: "v1|" + i + "|0", image: "/favorites/base1-4.png", price, delivered: true
            }));
            window.progress = (states, hasPicks = false) => {
                const photos = listings.map((row, i) => ({ ...row, verdict: states[i] ?? "busy", condition: states[i] === "pass" ? conditions[i] : undefined, look: "condition" }));
                root.render(React.createElement(SearchProgress, { stage: "assessing", graded: false, found: listings.length,
                    planned: listings.length, identified: 3, assessed: 2, matched: 3, photos, listings, spots, hasPicks, onStop() {} }));
            };
        });
        const brand = page.getByRole("heading", { name: "Pokescout", exact: true });
        await brand.waitFor();
        assert.equal(await brand.evaluate(el => getComputedStyle(el).animationName), "none");
        const condition = page.locator("form button[data-kind=condition]");
        await page.getByRole("button", { name: "Add a detail" }).click();
        await condition.click();
        const group = page.locator('[data-option="condition"]');
        // The choices slide open, and a phone scrolls to them. A tap aimed while they move can land beside the button.
        await group.evaluate(panel => new Promise(resolve => {
            let top = NaN, still = 0;
            const look = () => { const now = panel.getBoundingClientRect().top; still = now === top ? still + 1 : 0; top = now; if (still < 12) requestAnimationFrame(look); else resolve(); };
            look();
        }));
        for (const label of ["Near mint", "Lightly played", "Moderately played", "Heavily played", "Damaged", "Any but damaged", "Mint"]) {
            const pick = group.getByRole("button", { name: label, exact: true });
            if (width < 1000) await pick.tap();
            else await pick.press("Enter");
            await group.getByRole("button", { name: label, exact: true, pressed: true }).waitFor();
            assert.ok((await pick.boundingBox()).height >= 44);
        }
        const capture = async name => {
            if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: "output/" + name + "-" + width + ".png" });
        };
        await capture("collector");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.locator("#card-name").fill("Poliwrath");
        await page.getByRole("button", { name: "New search", exact: true }).click();
        assert.match(await condition.innerText(), /Mint/);
        await page.locator("#card-name").fill("Ivysaur");
        const request = page.waitForRequest("**/api/card-search/interpret");
        await page.getByRole("button", { name: "Find deals" }).click();
        assert.equal((await request).postDataJSON().defaults.condition, "mint");

        const update = states => page.evaluate(states => window.progress(states), states);
        await update([]);
        const row = page.locator('[data-photo-id="v1|0|0"]');
        await row.waitFor();
        await row.locator("img").evaluate(img => img.decode());
        await page.evaluate(() => Promise.all(document.getAnimations().filter(a =>
            Number.isFinite(a.effect.getTiming().iterations)).map(a => a.finished.catch(() => {}))));
        const flights = () => page.evaluate(() => document.getAnimations().filter(a => a.id === "card-landing").length);
        // Capture the pre-verdict position. The source itself shrinks and
        // moves as it turns green, even while the landing is paused.
        const from = await row.locator("img").boundingBox();
        await update(["pass", "unchecked", "fail"]);
        await page.waitForFunction(() => {
            const flight = document.getAnimations().find(a => a.id === "card-landing");
            if (!flight) return false;
            flight.pause();
            flight.currentTime = 0;
            window.flight = flight;
            return true;
        });
        const landing = page.locator('[data-flight="0:v1|0|0"]'), landed = page.locator('[data-copy="0:v1|0|0"]');
        assert.equal(await landed.count(), 0, "the stack waits until its card has landed");
        const start = await landing.boundingBox();
        assert.ok(Math.abs(start.x - from.x) < 3 && Math.abs(start.y - from.y) < 6, "starts on the checked photo");
        await page.evaluate(() => { window.flight.currentTime = 245; });
        const mid = await landing.boundingBox();
        await capture("transfer");
        await page.evaluate(() => window.flight.finish());
        await landed.waitFor();
        const end = await landed.boundingBox();
        assert.ok(start.y < mid.y && mid.y < end.y);
        await page.getByText("1 copy", { exact: true }).waitFor();
        await landing.waitFor({ state: "detached" });
        assert.equal(await page.locator("[data-copy]").count(), 1);
        await update(["pass", "unchecked", "fail"]);
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        assert.equal(await flights(), 0);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await update(["pass", "pass", "fail"]);
        await page.locator('[data-copy="0:v1|1|0"][data-lead]').waitFor();
        await page.getByText("$35", { exact: true }).first().waitFor();
        assert.equal(await flights(), 0);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await capture("landed");
        // Many verdicts in one frame: only the new leader flies, and the rest take their places as it lands.
        if (width === 1440) {
            await page.emulateMedia({ reducedMotion: "no-preference" });
            await update(["pass", "pass", "fail", "pass", "pass", "pass", "pass"]);
            await page.locator('[data-copy^="0:"]').nth(4).waitFor();
            assert.equal(await flights(), 1);
            await page.getByText("$12", { exact: true }).waitFor();
            assert.equal(await page.locator('[data-copy^="0:"]').count(), 5);
        }
        // A ruled-out copy says why, then goes. One whose check gave no answer goes without a word.
        await update(["pass", "busy", "fail", "left"]);
        await page.locator('[data-photo-id="v1|2|0"]').getByText("Ruled out", { exact: true }).waitFor({ state: "attached" });
        assert.equal((await page.locator('[data-photo-id="v1|3|0"]').allInnerTexts()).join("").trim(), "");
        for (const id of [2, 3]) await page.locator(`[data-photo-id="v1|${id}|0"]`).waitFor({ state: "detached" });
        assert.deepEqual(errors, []);
        await page.close();
    }
});
