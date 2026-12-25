import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// The whole trip in the real app: an opened mover's "Check value" lands on Check value with that exact card
// already looked up, and Back returns to the same card, still open, in the same list.
test("Check value and Buy on eBay leave Movers for the right page, and Back returns to the opened card", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(7000);
    const errors = [], finds = [], valued = [], lists = [];
    page.on("pageerror", error => errors.push(error.message));
    const printing = { catalogId: "pkmnprices-8", name: "Jirachi", set: "EX Hidden Legends", number: "8/101", finish: "holo", firstEdition: false, edition: null, image: null };
    await page.route("**/*", route => {
        const url = new URL(route.request().url()), body = () => route.request().postDataJSON();
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
        if (url.pathname === "/api/movers") {
            const query = Object.fromEntries(url.searchParams), down = query.direction === "down";
            lists.push(query);
            const row = (id, name, number) => ({ tcgplayerId: id, name, set: "EX Hidden Legends", number, printing: "Holofoil", price: 57.59, previousPrice: down ? 80 : 38.62,
                changePct: down ? -28 : 49, changeUsd: down ? -22.41 : 18.97, sales7d: 3, sales30d: 8 });
            return route.fulfill({ json: { status: "ready", generatedAt: "2026-12-23T13:10:00Z", window: query.window, direction: query.direction, minPrice: 20,
                rows: down ? [row("1", "Banette", "1/101"), row("86550", "Jirachi", "8/101")] : [row("2", "Claydol", "2/101")] } });
        }
        if (url.pathname === "/api/value/find") { finds.push(body()); return route.fulfill({ json: { input: body().input, options: [printing], target: { kind: "raw", condition: "NM" }, notes: [], truncated: false } }); }
        if (url.pathname === "/api/value/prices") return route.fulfill({ json: { printing, tcgplayer: [{ condition: "NM", price: 57.59 }] } });
        if (url.pathname === "/api/value") {
            valued.push(body());
            return route.fulfill({ contentType: "application/x-ndjson", body: JSON.stringify({ value: { printing, tcgplayer: [{ condition: "NM", price: 57.59 }], target: body().target, sales: [], salesCoverage: { sampled: 0, complete: true },
                anyConditionSaleIds: [], mix: {}, estimate: { price: 55, salesUsed: 3, inCondition: 3, windowDays: 30, basis: "" }, checkedAt: "2026-12-23T14:00:00Z" } }) + "\n" });
        }
        if (url.pathname.startsWith("/api/value/")) return route.fulfill({ json: { days: [] } });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: true, isAdmin: true, searches: null, available: true,
            account: { email: "tester@example.com", name: "Tester", picture: null }, unlimited: true } });
        return route.continue();
    });
    const start = async () => {
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { App } = await import("/client/src/App.tsx");
            createRoot(document.getElementById("root")).render(React.createElement(App));
        });
    };
    await start();
    const tabs = page.getByRole("navigation", { name: "Workspace" });
    // Movers has no tab on a phone: Value's stays lit, so its own headline says it is showing.
    const moversTitle = page.getByRole("heading", { level: 1, name: /^Biggest (gainers|losers)/ });
    const on = async name => { await tabs.locator('[aria-current="page"]', { hasText: name === "Movers" ? "Value" : name }).waitFor(); await moversTitle.waitFor({ state: name === "Movers" ? "visible" : "detached" }); };
    const openMovers = async () => { await tabs.getByRole("button", { name: "Value" }).click(); await page.getByRole("button", { name: /^See all/ }).click(); await on("Movers"); };
    // A step back too many would come a moment later, so the page must still be there after it.
    const stays = async name => { await on(name); await page.waitForTimeout(300); await on(name); };

    await openMovers();
    await page.getByRole("button", { name: "Losers" }).filter({ visible: true }).click();
    const row = page.locator('[data-card="86550-holofoil"]'), details = page.getByRole("region", { name: "Jirachi details" });
    await row.click();
    await details.getByRole("button", { name: "Check value" }).click();
    await stays("Value");
    await page.getByText("EX Hidden Legends").first().waitFor();
    assert.equal(finds.length, 1);
    assert.deepEqual(finds[0].card, { tcgplayerId: "86550", printing: "Holofoil" });
    assert.match(finds[0].input, /Jirachi.*8\/101/);
    assert.equal(await page.getByText("Which printing is it?").count(), 0);
    assert.deepEqual(valued[0], { catalogId: "pkmnprices-8", finish: "holo", firstEdition: false, target: { kind: "raw", condition: "NM" }, remember: true });

    // Back: the same list, with the card still open and in view.
    await page.goBack(); await stays("Movers");
    await details.waitFor();
    assert.equal(lists.at(-1).direction, "down");
    await page.waitForFunction(() => { const box = document.querySelector('[data-card="86550-holofoil"]').getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; });
    // Forward, and a refresh there, look the same card up again.
    await page.goForward(); await stays("Value");
    await start(); await stays("Value");
    await page.waitForFunction(() => document.querySelector("section[aria-labelledby=value-title] textarea")?.value.includes("Jirachi"));
    assert.deepEqual(finds.at(-1).card, { tcgplayerId: "86550", printing: "Holofoil" });
    // The Value tab itself starts empty.
    await tabs.getByRole("button", { name: "Value" }).click();
    await page.waitForFunction(() => document.querySelector("section[aria-labelledby=value-title] textarea")?.value === "");

    await page.goBack(); await stays("Movers");
    await details.getByRole("button", { name: "Buy on eBay" }).click();
    await stays("Find");
    await page.goBack(); await stays("Movers");
    await details.waitFor();
    // Opened afresh, Movers shows the list last chosen, with no card open.
    await tabs.getByRole("button", { name: "Find" }).click(); await on("Find");
    await openMovers();
    await page.locator('[data-card="86550-holofoil"]').waitFor();
    assert.deepEqual([lists.at(-1).direction, lists.at(-1).window], ["down", "24h"]);
    assert.equal(await page.getByRole("region", { name: /details$/ }).count(), 0);
    assert.deepEqual(errors, []);
});
