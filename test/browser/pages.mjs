import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

const TITLES = { Find: "Find a card", Prices: "Check value", Flip: "Flip a card", Movers: "Movers", Grade: "Grade a card" };

test("every page names itself in the browser tab, and a phone's tabs never cover the end of it", async t => {
    const server = await fixtureServer(t, { flip: true });
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    page.setDefaultTimeout(5000);
    let market;
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
        if (url.pathname === "/api/flips/search") return route.fulfill({ json: market });
        if (url.pathname.startsWith("/api/training/")) return route.fulfill({ json: { folder: null, crops: [] } });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: true, searches: null, available: true, costUsd: 0, flips: true, isAdmin: true,
            account: { email: "tester@example.com", name: "Tester", picture: null } } });
        return route.continue();
    });
    const open = async search => {
        await page.goto(origin + search);
        market ??= await page.evaluate(async () => (await import("/client/src/components/flips/sample.ts")).sampleMarket("Delta Reign", {}));
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { App } = await import("/client/src/App.tsx");
            createRoot(document.getElementById("root")).render(React.createElement(App));
        });
    };
    const tabs = page.getByRole("navigation", { name: "Workspace" });
    const titled = async title => { await page.waitForFunction(title => document.title === title, `Pokescout · ${title}`).catch(async () => assert.fail(`${title} is titled ${await page.title()}`)); };
    const clear = async (name, last) => {
        // Content still arriving can push the end down after the scroll, so only an overlap that stays counts.
        let end, top;
        for (let tries = 0; tries < 20 && !(end <= top); tries++) {
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            await page.waitForTimeout(100);
            end = await last.evaluate(el => el.getBoundingClientRect().bottom); top = (await tabs.boundingBox()).y;
        }
        assert.ok(end <= top, `${name} ends at ${end}, the tabs start at ${top}`);
    };
    await open("");
    for (const [tab, title] of Object.entries(TITLES)) {
        // Flip and Movers have no tab on a phone; the menu opens them.
        const inMenu = tab === "Flip" || tab === "Movers";
        if (inMenu) await page.getByRole("button", { name: /^(open |close )?menu$/i }).tap();
        await (inMenu ? page.getByRole("navigation", { name: "Menu", exact: true }) : tabs).getByRole("button", { name: tab }).tap();
        await titled(title);
        // The fixture's own root is a main too.
        assert.equal(await page.locator("#root main").count(), 1, `${title} has one main landmark`);
        await clear(title, page.locator("footer").last());
    }
    // Find's tab returns to how far down it was; tapped again there, it goes to the top. Pages that load afresh open at the top.
    const tabTo = async (tab, title) => { await tabs.getByRole("button", { name: tab }).tap(); await titled(title); await page.waitForTimeout(100); return page.evaluate(() => Math.round(scrollY)); };
    await tabTo("Find", "Find a card");
    await page.evaluate(() => { document.querySelector("#root main > div").style.minHeight = "2000px"; window.scrollTo(0, 600); });
    assert.equal(await tabTo("Prices", "Check value"), 0);
    assert.equal(await tabTo("Find", "Find a card"), 600);
    assert.equal(await tabTo("Find", "Find a card"), 0);
    await page.goBack(); await page.goBack(); await page.goBack();
    await titled("Grade a card");
    await page.goBack();
    await titled("Movers");
    // The name at the top goes to Find without loading the app again.
    await page.evaluate(() => { window.sameLoad = true; });
    await page.getByRole("link", { name: "Pokescout home" }).tap();
    await titled("Find a card");
    assert.equal(await page.evaluate(() => window.sameLoad), true);
    await page.goBack();
    await titled("Movers");
    await page.getByRole("button", { name: /^(open |close )?menu$/i }).tap();
    assert.equal(await page.getByRole("button", { name: /training/i }).count(), 0, "the photo labeling tool is in no menu");
    await page.getByRole("button", { name: "Admin", exact: true }).tap();
    await titled("Admin");
    // The hidden Sniper's old address opens Find a card.
    await open("?view=sniper");
    await titled("Find a card");
    // The labeling tool still opens at its own address.
    await open("?view=training");
    await titled("Training photos");
    await page.getByText("No training folder on this computer.").waitFor();
    assert.equal(await page.getByText("cards:intake").count(), 0, "a site without the folder shows no commands");
    // A full list of flips, too.
    await open("?view=flip&q=Delta+Reign");
    await page.getByRole("heading", { level: 1, name: /flips in/ }).waitFor();
    await titled("Flip a card");
    await clear("Flip's list", page.locator("button[data-card], [data-card]").last());
    // Flip in the menu goes back to its start page, and Back returns to the list.
    await page.getByRole("button", { name: "Open menu" }).tap();
    await page.getByRole("navigation", { name: "Menu", exact: true }).getByRole("button", { name: "Flip" }).tap();
    await page.getByRole("heading", { level: 3, name: "Or start here" }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("q"), null);
    await page.goBack();
    await page.getByRole("heading", { level: 1, name: /flips in/ }).waitFor();
});
