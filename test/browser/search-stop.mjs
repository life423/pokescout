import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// A search nobody stops goes on spending, so each one the page leaves behind has to end on the server.
const cards = { Jirachi: "11111111-1111-4111-8111-111111111111", Claydol: "22222222-2222-4222-8222-222222222222" };
const criteriaFor = name => ({ name, number: "1/101", set: "EX Hidden Legends", year: 2004, edition: "any", finish: "holo", grader: "raw", grade: "", condition: "any", minPrice: null, maxPrice: null });
const found = { type: "batch", criteria: criteriaFor("Jirachi"), data: { searchId: cards.Jirachi, checkedAt: new Date().toISOString(), shippingDestination: "12345", query: "Jirachi", searched: 0, detailChecks: 0,
    verified: [], candidates: [], identityCandidateIds: [] } };

async function open(t, { stopAnswers = [], lose = false, listing = false } = {}) {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0], page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
    page.setDefaultTimeout(7000);
    const state = { stops: [], watches: [], errors: [] };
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
            const criteria = criteriaFor(name);
            return route.fulfill({ json: { input, criteria, year: 2004, source: "ai", notes: [], requiresReview: false, catalogStatus: "matched",
                choices: [{ catalogId: name, name, number: "1/101", set: "EX Hidden Legends", year: 2004, finishes: ["holo"] }] } });
        }
        if (url.pathname === "/api/card-search/run/stop") {
            state.stops.push(route.request().postDataJSON());
            const answer = stopAnswers.shift() ?? 204;
            return answer === "offline" ? route.abort() : route.fulfill({ status: answer, body: "" });
        }
        if (url.pathname === "/api/card-search/run/continue") {
            state.watches.push(route.request().postDataJSON());
            return route.fulfill({ contentType: "application/x-ndjson", headers: { "X-Search-Id": cards.Jirachi }, body: [found, { type: "outcome", outcome: { criteria: found.criteria, reviews: {}, status: "complete", canContinue: false,
                evaluation: null, note: "There were no copies to compare.", groups: [] } }].map(event => JSON.stringify(event) + "\n").join("") });
        }
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: true, isAdmin: false, searches: null, available: true, entries: [],
            account: { email: "tester@example.com", name: "Tester", picture: null } } });
        return route.continue();
    });
    const mount = async (view = "?view=movers") => {
        await page.goto(origin + view);
        await page.evaluate(async ({ cards, lose, first }) => {
            const realFetch = window.fetch.bind(window);
            window.runs = [];
            // Every search is taken and then works on, without a listing yet.
            window.fetch = (input, init) => {
                if (!String(input).endsWith("/api/card-search/run")) return realFetch(input, init);
                const body = JSON.parse(init.body);
                window.runs.push(body);
                if (lose) return new Promise((_, reject) => { window.lose = () => reject(new TypeError("Failed to fetch")); init.signal.addEventListener("abort", () => reject(new Error("aborted"))); });
                return Promise.resolve(new Response(new ReadableStream({ start(controller) { if (first) controller.enqueue(new TextEncoder().encode(first)); init.signal.addEventListener("abort", () => controller.error(new Error("aborted"))); } }),
                    { headers: { "Content-Type": "application/x-ndjson", "X-Search-Id": cards[body.name] } }));
            };
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { App } = await import("/client/src/App.tsx");
            createRoot(document.getElementById("root")).render(React.createElement(App));
        }, { cards, lose, first: listing && JSON.stringify(found) + "\n" });
    };
    await mount();
    return { page, state, mount,
        runs: count => page.waitForFunction(count => window.runs.length === count, count).then(() => page.evaluate(() => window.runs)),
        async stopped(count) { for (let i = 0; i < 80 && state.stops.length < count; i++) await page.waitForTimeout(50); await page.waitForTimeout(200); return state.stops; },
        async press(name, opens = true) {
            await page.getByRole("navigation", { name: "Workspace" }).getByRole("button", { name: "Movers" }).click();
            await page.locator("button[data-card]", { hasText: name }).click();
            await page.getByRole("button", { name: "Find deals now" }).click();
            if (opens) await page.locator("#card-name").waitFor();
        } };
}

test("Find deals now asks before it ends a running search", async t => {
    const { page, state, press, runs, stopped } = await open(t);
    await press("Jirachi");
    const [first] = await runs(1);
    assert.match(first.attempt, /^[0-9a-f-]{36}$/);
    const ask = page.getByRole("alertdialog", { name: "A search is still running" }), again = async () => { await press("Claydol", false); await ask.waitFor(); };
    await again();
    await ask.getByText("Find is still checking copies of Jirachi").waitFor();
    await page.keyboard.press("Escape");
    await ask.waitFor({ state: "detached" });
    assert.ok(await page.getByRole("button", { name: "Find deals now" }).isVisible(), "putting the question away stays on Movers");
    await page.getByRole("button", { name: "Find deals now" }).click();
    if (process.env.POKESCOUT_SHOTS) for (const width of [390, 1440]) { await page.setViewportSize({ width, height: width === 390 ? 844 : 900 }); await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/running-search-${width}.png` }); }
    await ask.getByRole("button", { name: "Keep current search" }).click();
    await page.getByRole("button", { name: /^Stop/ }).first().waitFor();
    assert.equal((await runs(1)).length, 1);
    assert.deepEqual(await stopped(0), [], "keeping it changes nothing");
    await again();
    await ask.getByRole("button", { name: "Stop and search for Claydol" }).click();
    const [, second] = await runs(2);
    assert.equal(second.name, "Claydol");
    assert.deepEqual((await stopped(1)).map(stop => stop.attempt), [first.attempt]);
    assert.deepEqual(state.errors, []);
});

test("changing the words or the delivery ZIP stops the search the page leaves", async t => {
    for (const change of ["words", "zip"]) {
        const { page, press, runs, stopped } = await open(t);
        await press("Jirachi");
        const [first] = await runs(1);
        if (change === "words") await page.locator("#card-name").fill("Claydol");
        else await page.evaluate(() => window.dispatchEvent(new CustomEvent("pokemon-flipper:shipping-destination-saved", { detail: { zip: "60601" } })));
        assert.deepEqual((await stopped(1)).map(stop => stop.attempt), [first.attempt], change);
    }
});

test("a search whose answer was lost is found again by its own name, on this page or a new one", async t => {
    for (const reload of [false, true]) {
        const { page, state, press, mount } = await open(t, { lose: true });
        await press("Jirachi");
        const first = await page.waitForFunction(() => window.runs[0]).then(run => run.jsonValue());
        if (reload) await mount("");
        else await page.evaluate(() => window.lose());
        for (let i = 0; i < 80 && !state.watches.length; i++) await page.waitForTimeout(50);
        assert.deepEqual(state.watches[0], { attempt: first.attempt, follow: true });
        await page.getByText("There were no copies to compare.").first().waitFor();
        assert.deepEqual(state.stops, []);
        assert.deepEqual(state.errors, []);
    }
});

test("going on after Stop says which stop no longer counts", async t => {
    const { page, state, press, runs, stopped } = await open(t, { listing: true, stopAnswers: ["offline", "offline", "offline", "offline"] });
    await press("Jirachi");
    const [first] = await runs(1);
    await page.getByRole("button", { name: /^Stop/ }).first().click();
    await stopped(1);
    await page.getByRole("button", { name: "Finish checking" }).click();
    for (let i = 0; i < 80 && !state.watches.length; i++) await page.waitForTimeout(50);
    assert.equal(state.watches[0].instead, first.attempt);
    assert.notEqual(state.watches[0].attempt, first.attempt);
    const sent = state.stops.length;
    await page.waitForTimeout(3000);
    assert.equal(state.stops.length, sent, "the old stop isn't sent again");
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
