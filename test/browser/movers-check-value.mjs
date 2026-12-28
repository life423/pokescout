import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// The whole trip in the real app: an opened mover's "Check value" lands on Check value with that exact card
// already looked up, and Back returns to the same card, still open, in the same list.
test("Check value and Find deals now leave Movers for the right page, and Back returns to the opened card", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(7000);
    const errors = [], finds = [], valued = [], lists = [], asked = [];
    page.on("pageerror", error => errors.push(error.message));
    const printing = { catalogId: "pkmnprices-8", name: "Jirachi", set: "EX Hidden Legends", number: "8/101", finish: "holo", firstEdition: false, edition: null, image: null };
    await page.route("**/*", route => {
        const url = new URL(route.request().url()), body = () => route.request().postDataJSON();
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
        if (url.pathname === "/api/movers") {
            const query = Object.fromEntries(url.searchParams), down = query.direction === "down";
            lists.push(query);
            const row = (id, name, number) => ({ condition: "LP", tcgplayerId: id, name, set: "EX Hidden Legends", number, printing: "Holofoil", price: 57.59, previousPrice: down ? 80 : 38.62,
                changePct: down ? -28 : 49, changeUsd: down ? -22.41 : 18.97, sales7d: 3, sales30d: 8 });
            return route.fulfill({ json: { status: "ready", generatedAt: "2026-12-23T13:10:00Z", window: query.window, direction: query.direction, minPrice: 20,
                rows: down ? [row("1", "Banette", "1/101"), row("86550", "Jirachi", "8/101")] : [row("2", "Claydol", "2/101")] } });
        }
        if (url.pathname === "/api/value/find") { finds.push(body()); return route.fulfill({ json: { input: body().input, options: [printing], target: { kind: "raw", condition: "NM" }, notes: [], truncated: false } }); }
        if (url.pathname === "/api/value/prices") return route.fulfill({ json: { printing, tcgplayer: [{ condition: "NM", price: 57.59 }] } });
        if (url.pathname === "/api/value") {
            valued.push(body());
            return route.fulfill({ contentType: "application/x-ndjson", body: JSON.stringify({ value: { printing, tcgplayer: [{ condition: "NM", price: 57.59 }], target: body().target, sales: [], salesCoverage: { sampled: 0, complete: true },
                otherSaleIds: [], mix: {}, estimate: { price: 55, salesUsed: 3, inCondition: 3, windowDays: 30, basis: "" }, checkedAt: "2026-12-23T14:00:00Z" } }) + "\n" });
        }
        if (url.pathname === "/api/card-search/interpret") { asked.push(body().input); return route.fulfill({ status: 503, json: { error: "Not in this test." } }); }
        if (url.pathname.startsWith("/api/value/")) return route.fulfill({ json: { days: [] } });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: true, isAdmin: true, searches: null, available: true,
            account: { email: "tester@example.com", name: "Tester", picture: null }, unlimited: true } });
        return route.continue();
    });
    await page.addInitScript(() => { if (!localStorage.getItem("movers-list")) localStorage.setItem("movers-list", JSON.stringify({ condition: "LP" })); });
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
    // Movers has no tab on a phone: Prices stays lit, so its own headline says it is showing.
    const moversTitle = page.getByRole("heading", { level: 1, name: /^Biggest (gainers|losers)/ });
    const on = async name => { await tabs.locator('[aria-current="page"]', { hasText: name === "Movers" ? "Prices" : name }).waitFor(); await moversTitle.waitFor({ state: name === "Movers" ? "visible" : "detached" }); };
    const openMovers = async () => { await tabs.getByRole("button", { name: "Prices" }).click(); await page.getByRole("button", { name: /^See all/ }).click(); await on("Movers"); };
    // A step back too many would come a moment later, so the page must still be there after it.
    const stays = async name => { await on(name); await page.waitForTimeout(300); await on(name); };

    await openMovers();
    await page.getByRole("button", { name: "Losers" }).filter({ visible: true }).click();
    const row = page.locator('[data-card="86550-holofoil"]'), details = page.getByRole("region", { name: "Jirachi details" });
    await row.click();
    await details.getByRole("button", { name: "Check value" }).click();
    await stays("Prices");
    await page.getByText("EX Hidden Legends").first().waitFor();
    assert.equal(finds.length, 1);
    assert.deepEqual(finds[0].card, { tcgplayerId: "86550", printing: "Holofoil" });
    assert.match(finds[0].input, /Jirachi.*8\/101/);
    assert.equal(await page.getByText("Which one is yours?").count(), 0);
    assert.deepEqual(valued[0], { catalogId: "pkmnprices-8", finish: "holo", firstEdition: false, target: { kind: "raw", condition: "LP" }, remember: true });

    // Back: the same list, with the card still open and in view.
    await page.goBack(); await stays("Movers");
    await details.waitFor();
    assert.equal(lists.at(-1).direction, "down");
    await page.waitForFunction(() => { const box = document.querySelector('[data-card="86550-holofoil"]').getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; });
    // Forward, and a refresh there, look the same card up again.
    await page.goForward(); await stays("Prices");
    await start(); await stays("Prices");
    await page.waitForFunction(() => document.querySelector("section[aria-labelledby=value-title] textarea")?.value.includes("Jirachi"));
    assert.deepEqual(finds.at(-1).card, { tcgplayerId: "86550", printing: "Holofoil" });
    // The Prices tab itself starts empty.
    await tabs.getByRole("button", { name: "Prices" }).click();
    await page.waitForFunction(() => document.querySelector("section[aria-labelledby=value-title] textarea")?.value === "");

    await page.goBack(); await stays("Movers");
    await details.getByRole("button", { name: "Find deals now" }).click();
    await stays("Find");
    // One press, one search, for the very printing the price is for.
    assert.deepEqual(asked, ["Jirachi EX Hidden Legends 8/101 holo"]);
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

test("Movers looks up a card that is on no list, and Back returns to the list", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0], errors = [], finds = [], valued = [];
    for (const width of [360, 390, 1440]) {
        const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
        page.setDefaultTimeout(7000);
        page.on("pageerror", error => errors.push(error.message));
        const today = new Date().toISOString().slice(0, 10), back = days => new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10);
        const printing = { catalogId: "pkmnprices-9", name: "Lapras", set: "Fossil", number: "10/62", finish: "holo", firstEdition: false, edition: null, image: null };
        const tcgplayer = [{ condition: "NM", price: 60 }];
        await page.route("**/*", route => {
            const url = new URL(route.request().url()), body = () => route.request().postDataJSON();
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
            if (url.pathname === "/api/movers") return route.fulfill({ json: { status: "ready", generatedAt: new Date().toISOString(), window: "24h", direction: "up", minPrice: 20, rows: [{ tcgplayerId: "2", name: "Claydol", set: "EX Hidden Legends",
                number: "2/101", printing: "Holofoil", price: 57.59, previousPrice: 38.62, changePct: 49, changeUsd: 18.97, sales7d: 3, sales30d: 8 }] } });
            if (url.pathname === "/api/value/find") { finds.push(body()); return route.fulfill({ json: { input: body().input, options: [printing], target: { kind: "raw", condition: "NM" }, notes: [], truncated: false } }); }
            if (url.pathname === "/api/value/prices") return route.fulfill({ json: { printing, tcgplayer } });
            if (url.pathname === "/api/value/history") return route.fulfill({ json: { days: Array.from({ length: 91 }, (_, i) => ({ date: back(i), price: i >= 90 ? 80 : i >= 30 ? 50 : 60 })) } });
            if (url.pathname === "/api/value") {
                valued.push(body());
                const value = { printing, tcgplayer, target: body().target, sales: [], mix: {}, conditions: [], checkedAt: new Date().toISOString(), notes: [] };
                if (body().salesLater) return route.fulfill({ json: { ...value, estimate: { price: null, estimated: false, basis: "", salesUsed: 0, inCondition: 0, windowDays: null, scale: null }, salesWaiting: true } });
                return route.fulfill({ contentType: "application/x-ndjson", body: JSON.stringify({ value: { ...value, salesCoverage: { sampled: 0, complete: true }, otherSaleIds: [], estimate: { price: 55, salesUsed: 3, inCondition: 3, windowDays: 30, basis: "" } } }) + "\n" });
            }
            if (url.pathname.startsWith("/api/value/")) return route.fulfill({ json: { days: [] } });
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: true, isAdmin: true, searches: null, available: true, unlimited: true, account: { email: "tester@example.com", name: "Tester", picture: null } } });
            return route.continue();
        });
        await page.addInitScript(() => localStorage.setItem("movers-list", JSON.stringify({ allConditions: false })));
        await page.goto(origin + "?view=movers");
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { App } = await import("/client/src/App.tsx");
            createRoot(document.getElementById("root")).render(React.createElement(App));
        });
        const box = page.getByLabel("Look up any card's price change"), claydol = page.locator('[data-card="2-holofoil"]');
        await claydol.waitFor();
        if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/movers-${width}.png` });
        await box.fill("lapras fossil"); await box.press("Enter");
        const change = page.getByRole("region", { name: "Price change" }).and(page.locator(":not([aria-busy])"));
        await change.waitFor();
        if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/answer-${width}.png` });
        assert.equal(finds.at(-1).input, "lapras fossil");
        assert.deepEqual(await change.locator("dl > div").evaluateAll(cells => cells.map(cell => [cell.querySelector("dt").textContent, cell.querySelector("strong").textContent, cell.querySelector("small").textContent])),
            [["7 days", "Same", "was $60.00"], ["30 days", "+20%", "was $50.00"], ["90 days", "\u221225%", "was $80.00"]]);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
        // The eBay sales cost the most to read, so they wait for a press. Nothing on the page says there are none.
        const ours = page.getByRole("button", { name: "See our price and eBay sales" });
        assert.deepEqual(valued.map(item => [item.salesLater, item.remember]), [[true, true]]);
        await page.getByText("$60.00", { exact: true }).last().waitFor();
        assert.equal(await page.getByText(/None to price from|Not enough/).count(), 0);
        await ours.click();
        await page.getByText("$55.00").first().waitFor();
        assert.equal(await ours.count(), 0);
        assert.deepEqual(valued.map(item => item.salesLater), [true, undefined]);
        assert.equal(await change.locator("dt").count(), 3);
        if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/sales-${width}.png` });
        // A card typed on Check value itself gets everything at once.
        const typed = page.locator("section[aria-labelledby=value-title] textarea").first();
        await typed.fill("lapras 10/62"); await typed.press("Enter");
        await page.getByText("$55.00").first().waitFor();
        assert.equal(valued.at(-1).salesLater, undefined);
        assert.equal(await ours.count(), 0);
        valued.length = 0;
        await page.goBack();
        await claydol.waitFor();
        await page.close();
    }
    assert.deepEqual(errors, []);
});
