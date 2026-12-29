import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// A search nobody stops goes on spending, so each one the page leaves behind has to end on the server.
const cards = { Jirachi: "11111111-1111-4111-8111-111111111111", Claydol: "22222222-2222-4222-8222-222222222222" };
const criteriaFor = name => ({ name, number: "1/101", set: "EX Hidden Legends", year: 2004, edition: "any", finish: "holo", grader: "raw", grade: "", condition: "any", minPrice: null, maxPrice: null });
const found = { type: "batch", criteria: criteriaFor("Jirachi"), data: { searchId: cards.Jirachi, checkedAt: new Date().toISOString(), shippingDestination: "12345", query: "Jirachi", searched: 0, detailChecks: 0,
    verified: [], candidates: [], identityCandidateIds: [] } };

/** Words Find couldn't use, with a name that needs more than one line. */
const refused = { id: "33333333-3333-4333-8333-333333333333", kind: "find", kinds: ["find"], at: new Date().toISOString(), name: "Pikachu 58/102 yellow cheeks shadowless first edition Base Set", detail: "", imageUrl: null, result: { kind: "unfinished" } };

async function open(t, { stopAnswers = [], lose = false, listing = false } = {}) {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0], page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
    page.setDefaultTimeout(7000);
    const state = { stops: [], reads: [], watches: [], errors: [] };
    page.on("pageerror", error => state.errors.push(error.message));
    // The old-browser case also visits about:blank, where storage is unavailable.
    await page.addInitScript(appOrigin => {
        if (location.origin === appOrigin) localStorage.setItem("movers-list", JSON.stringify({ condition: "NM" }));
    }, new URL(origin).origin);
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<main id="root"></main>' });
        if (url.pathname === "/api/movers") return route.fulfill({ json: { status: "ready", generatedAt: "2026-12-23T13:10:00Z", window: "24h", direction: "up", minPrice: 20,
            rows: [["1", "Jirachi", "Holofoil"], ["2", "Claydol", "Normal"]].map(([id, name, printing]) => ({ tcgplayerId: id, name, set: "EX Hidden Legends", number: `${id}/101`, printing, price: 57.59, previousPrice: 38.62,
                changePct: 49, changeUsd: 18.97, sales7d: 3, sales30d: 8 })) } });
        if (url.pathname === "/api/card-search/interpret") {
            const { input, page, turn } = route.request().postDataJSON(), name = input.split(" ")[0];
            state.reads.push({ page, turn });
            if (state.reading) return;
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
            if (state.down) return route.abort();
            state.watches.push(route.request().postDataJSON());
            return route.fulfill({ contentType: "application/x-ndjson", headers: { "X-Search-Id": cards.Jirachi }, body: [found, { type: "outcome", outcome: { criteria: found.criteria, reviews: {}, status: "complete", canContinue: false,
                evaluation: null, note: "There were no copies to compare.", groups: [] } }].map(event => JSON.stringify(event) + "\n").join("") });
        }
        if (url.pathname === "/api/history") return route.fulfill({ json: { entries: [refused], next: null, archived: 0 } });
        if (url.pathname === `/api/history/${refused.id}`) return route.fulfill({ json: { entry: refused, search: { kind: "unfinished", criteria: { name: refused.name }, reason: "This search supports one English card.", refused: true } } });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: true, isAdmin: false, searches: null, available: true, entries: [],
            account: { email: "tester@example.com", name: "Tester", picture: null } } });
        return route.continue();
    });
    const mount = async (view = "?view=movers") => {
        if (view !== null) await page.goto(origin + view);
        await page.evaluate(async ({ cards, lose, first }) => {
            const realFetch = window.fetch.bind(window);
            window.runs = [];
            // Every search is taken and then works on, without a listing yet.
            window.fetch = (input, init) => {
                if (!String(input).endsWith("/api/card-search/run")) return realFetch(input, init);
                const body = JSON.parse(init.body);
                window.runs.push(body);
                if (lose) return new Promise((_, reject) => { window.lose = () => reject(new TypeError("Failed to fetch")); init.signal.addEventListener("abort", () => reject(new Error("aborted"))); });
                return Promise.resolve(new Response(new ReadableStream({ start(controller) { window.cut = () => controller.error(new TypeError("network error")); if (first) controller.enqueue(new TextEncoder().encode(first)); init.signal.addEventListener("abort", () => controller.error(new Error("aborted"))); } }),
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
    assert.match(first.page, /^[0-9a-f-]{36}$/);
    const ask = page.getByRole("alertdialog", { name: "A search is still running" }), again = async () => { await press("Claydol", false); await ask.waitFor(); };
    await again();
    await ask.getByText("Find is still checking copies of Jirachi").waitFor();
    await page.keyboard.press("Escape");
    await ask.waitFor({ state: "detached" });
    assert.ok(await page.getByRole("button", { name: "Find deals now" }).isVisible(), "putting the question away stays on Movers");
    await page.getByRole("button", { name: "Find deals now" }).click();
    if (process.env.POKESCOUT_SHOTS) for (const width of [390, 1440]) { await page.setViewportSize({ width, height: width === 390 ? 844 : 900 }); await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/running-search-${width}.png` }); }
    await ask.getByRole("button", { name: "Keep searching for Jirachi" }).click();
    await page.getByRole("button", { name: /^Stop/ }).first().waitFor();
    assert.equal((await runs(1)).length, 1);
    assert.deepEqual(await stopped(0), [], "keeping it changes nothing");
    await again();
    await ask.getByRole("button", { name: "Stop and search for Claydol" }).click();
    const [, second] = await runs(2);
    assert.equal(second.name, "Claydol");
    assert.deepEqual(await stopped(1), [{ page: first.page, turn: first.turn }]);
    assert.ok(second.page === first.page && second.turn > first.turn);
    assert.deepEqual(state.reads.at(-1), { page: second.page, turn: second.turn }, "the server hears of the new search as its words are read");
    assert.deepEqual(state.errors, []);
});

test("changing a reopened card's words asks the same question, and only then takes the search's place", async t => {
    const { page, state, press, runs, stopped } = await open(t);
    await press("Jirachi");
    const [first] = await runs(1), ask = page.getByRole("alertdialog", { name: "A search is still running" });
    await page.getByRole("button", { name: "Recent cards", exact: true }).first().click();
    await page.locator("[data-entry]:visible").first().click();
    const change = page.getByRole("button", { name: "Change the words" });
    await change.click(); await ask.waitFor();
    for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        assert.ok(await ask.getByRole("button").evaluateAll(buttons => buttons.every(button => button.scrollWidth <= button.clientWidth && button.scrollHeight <= button.clientHeight)), `a long name wraps in its button at ${width}`);
        if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/running-search-long-${width}.png` });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.keyboard.press("Escape");
    assert.deepEqual(await stopped(0), []);
    await change.click();
    await ask.getByRole("button", { name: `Stop and change the words for ${refused.name}` }).click();
    await page.waitForFunction(name => document.querySelector("#card-name")?.value === name, refused.name);
    assert.deepEqual(await stopped(1), [{ page: first.page, turn: first.turn }]);
    assert.equal((await runs(1)).length, 1, "the words wait to be changed");
    assert.deepEqual(state.errors, []);
});

test("changing the words or the delivery ZIP stops the search the page leaves", async t => {
    for (const change of ["words", "zip"]) {
        const { page, press, runs, stopped } = await open(t);
        await press("Jirachi");
        const [first] = await runs(1);
        if (change === "words") await page.locator("#card-name").fill("Claydol");
        else await page.evaluate(() => window.dispatchEvent(new CustomEvent("pokemon-flipper:shipping-destination-saved", { detail: { zip: "60601" } })));
        assert.deepEqual(await stopped(1), [{ page: first.page, turn: first.turn }], change);
    }
});

test("a search whose answer was lost is found again by its turn, on this page or a new one", async t => {
    for (const reload of [false, true]) {
        const { page, state, press, mount } = await open(t, { lose: true });
        await press("Jirachi");
        const first = await page.waitForFunction(() => window.runs[0]).then(run => run.jsonValue());
        if (reload) await mount("");
        else await page.evaluate(() => window.lose());
        for (let i = 0; i < 80 && !state.watches.length; i++) await page.waitForTimeout(50);
        assert.deepEqual(state.watches[0], { page: first.page, turn: first.turn, follow: true });
        await page.getByText("There were no copies to compare.").first().waitFor();
        assert.deepEqual(state.stops, []);
        assert.deepEqual(state.errors, []);
    }
});

test("pressing Find for the card already being searched never pays for it twice, and after Stop it starts again", async t => {
    for (const listing of [false, true]) {
        const { page, state, press, runs, stopped } = await open(t, { listing });
        await press("Jirachi");
        const [first] = await runs(1), find = page.locator("form button[type=submit]");
        if (listing) await page.getByText("Comparing current listings").first().waitFor();
        assert.ok(await find.isDisabled(), "a second tap does nothing while it runs");
        // The connection is gone for good, though the server goes on searching.
        state.down = true;
        await page.evaluate(() => window.cut());
        while (!await page.getByRole("button", { name: "Resume Jirachi search" }).isVisible()) { await page.evaluate(() => window.dispatchEvent(new Event("online"))); await page.waitForTimeout(50); }
        state.down = false;
        await find.click();
        await page.getByText("There were no copies to compare.").first().waitFor();
        assert.equal(state.watches.length, 1);
        assert.equal(state.watches[0].searchId, cards.Jirachi);
        assert.equal((await runs(1)).length, 1, "the search that was running is shown, with no new one");
        assert.deepEqual(state.stops, []);
        assert.deepEqual(state.errors, []);
        // One the person stopped starts fresh.
        await press("Claydol");
        const [, second] = await runs(2);
        await page.getByRole("button", { name: /^Stop/ }).first().click();
        assert.deepEqual(await stopped(1), [{ page: first.page, turn: second.turn }]);
        await find.click();
        const [, , third] = await runs(3);
        assert.deepEqual([third.name, third.turn > second.turn], ["Claydol", true]);
    }
});

test("going on after Stop is a newer turn, so the old stop can come late", async t => {
    const { page, state, press, runs, stopped } = await open(t, { listing: true, stopAnswers: ["offline", "offline", "offline", "offline"] });
    await press("Jirachi");
    const [first] = await runs(1);
    await page.getByRole("button", { name: /^Stop/ }).first().click();
    await stopped(1);
    await page.getByRole("button", { name: "Finish checking" }).click();
    for (let i = 0; i < 80 && !state.watches.length; i++) await page.waitForTimeout(50);
    assert.ok(state.watches[0].page === first.page && state.watches[0].turn > first.turn);
});

test("Stop reaches a search whose words are still being read", async t => {
    const { page, state, press, stopped } = await open(t);
    state.reading = true;
    await press("Jirachi");
    for (let i = 0; i < 80 && !state.reads.length; i++) await page.waitForTimeout(50);
    await page.getByRole("button", { name: /^Stop/ }).first().click();
    assert.deepEqual(await stopped(1), state.reads);
    assert.deepEqual(state.errors, []);
});

test("an old browser, without locks or timed signals, keeps the page's id through a reload and a visit elsewhere, and Stop still works", async t => {
    for (const missing of ["locks", "timeout"]) for (const how of ["reload", "leave"]) {
        const { page, state, press, runs, stopped, mount } = await open(t);
        await page.addInitScript(missing => { if (missing === "locks") Object.defineProperty(navigator, "locks", { value: undefined }); else delete AbortSignal.timeout; }, missing);
        await mount();
        await press("Jirachi");
        const [first] = await runs(1);
        if (how === "reload") { await page.reload(); await mount(null); }
        else { await page.goto("about:blank"); await mount(""); }
        for (let i = 0; i < 80 && !state.watches.length; i++) await page.waitForTimeout(50);
        assert.deepEqual(state.watches[0], { page: first.page, turn: first.turn, searchId: cards.Jirachi, follow: true }, `${missing}, ${how}`);
        await page.getByText("There were no copies to compare.").first().waitFor();
        await press("Claydol");
        const [second] = await runs(1);
        await page.getByRole("button", { name: /^Stop/ }).first().click();
        assert.deepEqual(await stopped(1), [{ page: first.page, turn: second.turn }], `${missing}, ${how}`);
        assert.deepEqual(state.errors, []);
        await page.close();
    }
});

test("a reload keeps the page's id and turn, and a duplicated tab gets its own and leaves the first one's search alone", async t => {
    const { page, state, press, runs, stopped, mount } = await open(t);
    await press("Jirachi");
    const [first] = await runs(1);
    await mount("");
    for (let i = 0; i < 80 && !state.watches.length; i++) await page.waitForTimeout(50);
    assert.deepEqual(state.watches[0], { page: first.page, turn: first.turn, searchId: cards.Jirachi, follow: true });
    // A duplicate starts with a copy of the first tab's storage while that tab is still open.
    const ids = await page.evaluate(async () => {
        const { claimPage } = await import("/client/src/components/find/page-id.ts");
        let copied = 0;
        const mine = sessionStorage.getItem("pokescout.page"), other = await claimPage(() => { copied++; });
        return { mine, other, kept: sessionStorage.getItem("pokescout.page"), copied };
    });
    assert.equal(ids.mine, first.page);
    assert.notEqual(ids.other, first.page);
    assert.deepEqual([ids.kept, ids.copied], [ids.other, 1]);
    assert.deepEqual(await stopped(0), []);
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
    assert.ok(state.stops.length === 5 && state.stops.every(stop => stop.page === first.page && stop.turn === first.turn), JSON.stringify(state.stops));
    await mount(); await page.waitForTimeout(300);
    assert.equal(state.stops.length, 5, "a stop the server has isn't sent again");
    assert.equal(await page.evaluate(() => localStorage.getItem("pokescout.stops")), null);
    assert.deepEqual(state.errors, []);
});
