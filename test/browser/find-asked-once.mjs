import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// A search costs money. One that another page or a sign-in asked Find for is sent once, whatever happens to the page afterwards.
async function open(t, pending) {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0], page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(7000);
    const state = { asked: [], errors: [], signedIn: true };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem("movers-list", JSON.stringify({ condition: "NM" })));
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<main id="root"></main>' });
        if (url.pathname === "/api/movers") return route.fulfill({ json: { status: "ready", generatedAt: "2026-12-23T13:10:00Z", window: "24h", direction: "up", minPrice: 20,
            rows: [["1", "Jirachi", "Holofoil"], ["2", "Claydol", "Normal"]].map(([id, name, printing]) => ({ tcgplayerId: id, name, set: "EX Hidden Legends", number: `${id}/101`, printing, price: 57.59, previousPrice: 38.62,
                changePct: 49, changeUsd: 18.97, sales7d: 3, sales30d: 8 })) } });
        if (url.pathname === "/api/card-search/interpret") { state.asked.push(route.request().postDataJSON().input); return route.fulfill({ status: 503, json: { error: "Not in this test." } }); }
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: true, isAdmin: false, searches: null, available: true,
            account: state.signedIn ? { email: "tester@example.com", name: "Tester", picture: null } : null } });
        return route.continue();
    });
    await page.goto(origin + (pending ? "" : "?view=movers"));
    await page.evaluate(async pending => {
        if (pending) sessionStorage.setItem("pokescout:search-after-sign-in", pending);
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { App } = await import("/client/src/App.tsx");
        createRoot(document.getElementById("root")).render(React.createElement(App));
    }, pending);
    const box = page.locator("#card-name");
    return { page, state, box,
        settle: () => page.waitForTimeout(500),
        /** Signs out and in again without leaving the page, as another tab can. */
        async again() {
            for (const signedIn of [false, true]) {
                state.signedIn = signedIn;
                await page.evaluate(() => window.dispatchEvent(new Event("focus")));
                await (signedIn ? box : page.getByRole("heading", { name: "Sign in to Pokescout" })).waitFor();
            }
        },
        async press(name) {
            await page.getByRole("navigation", { name: "Workspace" }).getByRole("button", { name: "Movers" }).click();
            await page.locator("button[data-card]", { hasText: name }).click();
            await page.getByRole("button", { name: "Find deals now" }).click();
            await box.waitFor();
        } };
}

test("Signing out and in again doesn't repeat a search Movers asked for", async t => {
    const { state, settle, again, press } = await open(t);
    await press("Jirachi"); await settle();
    assert.deepEqual(state.asked, ["Jirachi EX Hidden Legends 1/101 holo"]);
    await again(); await settle();
    assert.equal(state.asked.length, 1, "nothing is sent again");
    // Each new press is a search of its own, the same card included.
    await press("Claydol"); await settle();
    await press("Claydol"); await settle();
    assert.deepEqual(state.asked.slice(1), Array(2).fill("Claydol EX Hidden Legends 2/101 non-holo"));
    assert.deepEqual(state.errors, []);
});

test("A search kept through sign-in runs once, and one kept later isn't lost", async t => {
    const { page, state, settle, again } = await open(t, "Lapras Fossil");
    await page.waitForFunction(() => document.querySelector("#card-name")?.value); await settle();
    assert.deepEqual(state.asked, ["Lapras Fossil"]);
    await again(); await settle();
    assert.equal(state.asked.length, 1, "nothing is sent again");
    await page.evaluate(() => sessionStorage.setItem("pokescout:search-after-sign-in", "Gengar Fossil"));
    await again(); await settle();
    assert.deepEqual(state.asked, ["Lapras Fossil", "Gengar Fossil"]);
    assert.deepEqual(state.errors, []);
});
