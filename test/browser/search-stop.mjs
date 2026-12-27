import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// A search nobody stops goes on spending, so each one the page leaves behind has to end on the server.
const cards = { Jirachi: "11111111-1111-4111-8111-111111111111", Claydol: "22222222-2222-4222-8222-222222222222" };

async function open(t, { refuse = () => false, stopAnswers = [] } = {}) {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0], page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
    page.setDefaultTimeout(7000);
    const state = { stops: [], errors: [] };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<main id="root"></main>' });
        if (url.pathname === "/api/movers") return route.fulfill({ json: { status: "ready", generatedAt: "2026-12-23T13:10:00Z", window: "24h", direction: "up", minPrice: 20,
            rows: [["1", "Jirachi", "Holofoil"], ["2", "Claydol", "Normal"]].map(([id, name, printing]) => ({ tcgplayerId: id, name, set: "EX Hidden Legends", number: `${id}/101`, printing, price: 57.59, previousPrice: 38.62,
                changePct: 49, changeUsd: 18.97, sales7d: 3, sales30d: 8 })) } });
        if (url.pathname === "/api/card-search/interpret") {
            const { input } = route.request().postDataJSON(), name = input.split(" ")[0];
            if (refuse(name)) return route.fulfill({ status: 503, json: { error: "Not in this test." } });
            const criteria = { name, number: "1/101", set: "EX Hidden Legends", year: 2004, edition: "any", finish: "holo", grader: "raw", grade: "", condition: "any", minPrice: null, maxPrice: null };
            return route.fulfill({ json: { input, criteria, year: 2004, source: "ai", notes: [], requiresReview: false, catalogStatus: "matched",
                choices: [{ catalogId: name, name, number: "1/101", set: "EX Hidden Legends", year: 2004, finishes: ["holo"] }] } });
        }
        if (url.pathname === "/api/card-search/run/stop") {
            state.stops.push(route.request().postDataJSON());
            const answer = stopAnswers.shift() ?? 204;
            return answer === "offline" ? route.abort() : route.fulfill({ status: answer, body: "" });
        }
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: true, isAdmin: false, searches: null, available: true, entries: [],
            account: { email: "tester@example.com", name: "Tester", picture: null } } });
        return route.continue();
    });
    const mount = async () => {
        await page.goto(origin + "?view=movers");
        await page.evaluate(async cards => {
            const realFetch = window.fetch.bind(window);
            window.runs = [];
            // Every search is taken and then works on, without a listing yet.
            window.fetch = (input, init) => {
                if (!String(input).endsWith("/api/card-search/run")) return realFetch(input, init);
                const body = JSON.parse(init.body);
                window.runs.push(body);
                return Promise.resolve(new Response(new ReadableStream({ start(controller) { init.signal.addEventListener("abort", () => controller.error(new Error("aborted"))); } }),
                    { headers: { "Content-Type": "application/x-ndjson", "X-Search-Id": cards[body.name] } }));
            };
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { App } = await import("/client/src/App.tsx");
            createRoot(document.getElementById("root")).render(React.createElement(App));
        }, cards);
    };
    await mount();
    return { page, state, mount,
        runs: count => page.waitForFunction(count => window.runs.length === count, count).then(() => page.evaluate(() => window.runs)),
        async stopped(count) { for (let i = 0; i < 80 && state.stops.length < count; i++) await page.waitForTimeout(50); await page.waitForTimeout(200); return state.stops; },
        async press(name) {
            await page.getByRole("navigation", { name: "Workspace" }).getByRole("button", { name: "Movers" }).click();
            await page.locator("button[data-card]", { hasText: name }).click();
            await page.getByRole("button", { name: "Find deals now" }).click();
            await page.locator("#card-name").waitFor();
        } };
}

test("a second search from Movers takes the place of the first, which doesn't go on unseen", async t => {
    const { state, press, runs, stopped } = await open(t);
    await press("Jirachi");
    const [first] = await runs(1);
    assert.match(first.attempt, /^[0-9a-f-]{36}$/);
    assert.equal(first.replaces, undefined);
    await press("Claydol");
    const [, second] = await runs(2);
    assert.equal(second.replaces, first.attempt, "the server stops the first as it takes the second");
    assert.notEqual(second.attempt, first.attempt);
    assert.deepEqual(await stopped(0), [], "so the page needn't");
    assert.deepEqual(state.errors, []);
});

test("the first search is stopped even when the second never starts", async t => {
    const { press, runs, stopped } = await open(t, { refuse: name => name === "Claydol" });
    await press("Jirachi");
    const [first] = await runs(1);
    await press("Claydol");
    const stops = await stopped(1);
    assert.equal(stops.length, 1);
    assert.equal(stops[0].attempt, first.attempt);
});

test("a stop the server didn't take is noticed, tried again in the background and kept through a reload", async t => {
    const { page, press, runs, stopped, state, mount } = await open(t, { stopAnswers: [429, "offline", 401, 503] });
    await press("Jirachi");
    const [first] = await runs(1);
    await page.evaluate(() => Object.defineProperty(document, "hidden", { configurable: true, get: () => true }));
    await page.getByRole("button", { name: /^Stop/ }).first().click();
    await page.getByText("this search may still be running").waitFor();
    assert.ok((await stopped(2)).length >= 2, "a hidden page goes on trying, and being told to wait isn't a stop");
    // Two more failures wait, so the reload comes while the stop is still open.
    await mount();
    await stopped(5);
    assert.ok(state.stops.length === 5 && state.stops.every(stop => stop.attempt === first.attempt), JSON.stringify(state.stops));
    await mount(); await page.waitForTimeout(300);
    assert.equal(state.stops.length, 5, "a stop the server has isn't sent again");
    assert.equal(await page.evaluate(() => localStorage.getItem("pokescout.stops")), null);
    assert.deepEqual(state.errors, []);
});
