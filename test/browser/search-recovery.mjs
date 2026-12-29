import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

const searchId = "b4851e76-7515-4132-9ec5-a66f19853121";
const id = n => `v1|${190000000000 + n}|0`;
const typed = "1999 base set squirtle 63/102 first edition, raw mint or near mint";
const criteria = { name: "Squirtle", number: "63/102", set: "Base Set", year: 1999, edition: "first-edition", finish: "non-holo",
    grader: "raw", grade: "", condition: "mint-or-near-mint", minPrice: null, maxPrice: null };
const checkedAt = new Date().toISOString();
const candidates = [1, 2, 3].map(n => ({ id: id(n), title: `Squirtle 63/102 · copy ${n}`, url: `https://www.ebay.com/itm/${190000000000 + n}`,
    checkedAt, image: null, images: [], total: n, price: n, shipping: 0, condition: "Ungraded", match: "candidate", reasons: [] }));
const data = { searchId, checkedAt, shippingDestination: "12345", query: "Squirtle Base Set 63/102 1st Edition", searched: 3,
    detailChecks: 1, verified: [], candidates, identityCandidateIds: candidates.map(row => row.id) };
const assessed = { result: { listingId: id(1), checkedAt, analysisOutcome: "assessed", reviewStage: "identity",
    verdict: "conflicting-evidence", identityTriage: "rejected", printingStatus: "conflicting", photos: [{ index: 1, url: "https://i.ebayimg.com/images/g/fixture/s-l500.jpg" }], observations: [], warnings: [] } };
const reviews = { [id(1)]: assessed, [id(2)]: { unresolvedStage: "initial" } };
const batch = { type: "batch", data, criteria };
const reviewEvent = (listingId, entry) => ({ type: "reviewed", listingId, entry, completed: 1 });
const stream = events => events.map(event => JSON.stringify(event) + "\n").join("");

test("a search cut off mid-reply resumes the same search and never offers to repeat an unanswered paid check", async t => {
    const server = await fixtureServer(t), origin = server.resolvedUrls.local[0];
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    for (const [refresh, back] of [[false, false], [true, false], [false, true]]) {
        const page = await browser.newPage({ viewport: { width: refresh ? 390 : 1440, height: 1000 }, reducedMotion: "reduce", serviceWorkers: "block" });
        const calls = [], errors = [];
        page.setDefaultTimeout(6000);
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
            if (url.pathname === "/api/card-search/interpret") {
                const card = { catalogId: "pkmnprices-1", name: criteria.name, number: criteria.number, set: criteria.set, year: 1999, finishes: ["non-holo"] };
                return route.fulfill({ json: { input: typed, criteria, year: 1999, source: "ai", notes: [], choices: [card], requiresReview: false, catalogStatus: "matched" } });
            }
            if (url.pathname === "/api/card-search/run") {
                calls.push("new");
                return route.fulfill({ contentType: "application/x-ndjson", body: stream([batch, reviewEvent(id(1), assessed), { type: "started", listingId: id(2) }]) + '{"type":"review' });
            }
            if (url.pathname === "/api/card-search/run/continue") {
                const { searchId: wanted, follow } = route.request().postDataJSON();
                calls.push(follow ? "watch" : wanted);
                // The server restarted, so only a person's tap may start the checks again.
                if (follow && !back) return route.fulfill({ status: 409, json: { error: "This search is no longer running." } });
                return route.fulfill({ contentType: "application/x-ndjson", body: stream([batch, ...Object.entries(reviews).map(([id, entry]) => reviewEvent(id, entry)),
                    { type: "outcome", outcome: { criteria, reviews, status: "partial", canContinue: false, evaluation: null, note: "The completed photo checks yielded no qualifying deal.", groups: [] } }]) });
            }
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: false, searches: null, account: null, available: true, costUsd: 0 } });
            return route.continue();
        });
        const mount = async () => {
            await page.goto(origin);
            await page.evaluate(async () => {
                const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
                const { App } = await import("/client/src/App.tsx");
                createRoot(document.getElementById("root")).render(React.createElement(App));
            });
        };
        await mount();
        const box = page.locator("#card-name");
        await box.fill(typed);
        await box.press("Enter");
        if (!back) {
            await page.getByRole("alert").filter({ hasText: "Connection lost" }).waitFor();
            if (refresh) await mount();
            await page.getByRole("button", { name: `Resume ${criteria.name} search`, exact: true }).click();
        }
        await page.getByText("The completed photo checks yielded no qualifying deal.").waitFor();
        assert.equal(await page.getByRole("button", { name: "Finish checking" }).count(), 0, "nothing is left to check safely");
        assert.equal(await page.getByRole("button", { name: /^Resume / }).count(), 0);
        assert.equal(await page.getByText(/search a shorter card name/).count(), 0, "an interrupted search isn't blamed on the card's name");
        assert.equal(await page.getByText(/unresolved|couldn.t verify/i).count(), 0, "unanswered checks stay internal");
        assert.equal(await page.getByRole("alert").filter({ hasText: "Connection lost" }).count(), 0);
        // The page opened again looks for the search by itself first, which starts nothing.
        assert.deepEqual(calls, back ? ["new", "watch"] : ["new", "watch", ...refresh ? ["watch"] : [], searchId]);
        assert.deepEqual(errors, []);
        await page.close();
    }
});

test("a page opened again brings its search back by itself, running or finished, without starting checks", async t => {
    const server = await fixtureServer(t), origin = server.resolvedUrls.local[0];
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const outcome = { type: "outcome", outcome: { criteria, reviews, status: "complete", canContinue: false, evaluation: null, note: "The completed photo checks yielded no qualifying deal.", groups: [] } };
    const finished = page => page.getByText(outcome.outcome.note).waitFor();
    for (const cut of ["running", "finished", "signed out"]) await t.test(cut, async () => {
        const page = await browser.newPage({ viewport: { width: cut === "running" ? 390 : 1440, height: 1000 }, reducedMotion: "reduce", serviceWorkers: "block" });
        page.setDefaultTimeout(6000);
        const calls = [], errors = [];
        let held = true, signedIn = true;
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
            if (url.pathname === "/api/card-search/interpret") {
                const card = { catalogId: "pkmnprices-1", name: criteria.name, number: criteria.number, set: criteria.set, year: 1999, finishes: ["non-holo"] };
                return route.fulfill({ json: { input: typed, criteria, year: 1999, source: "ai", notes: [], choices: [card], requiresReview: false, catalogStatus: "matched" } });
            }
            if (url.pathname === "/api/card-search/run/continue") {
                const { page: _page, turn, ...body } = route.request().postDataJSON();
                calls.push(body);
                return held ? route.fulfill({ contentType: "application/x-ndjson", headers: { "X-Search-Id": searchId }, body: stream([batch, reviewEvent(id(1), assessed), outcome]) })
                    : route.fulfill({ status: 409, json: { error: "This search is no longer running." } });
            }
            if (url.pathname === "/api/account") return route.fulfill({ json: { signInRequired: true, available: true, searches: null, account: signedIn ? { email: "collector@example.com" } : null } });
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", available: true, costUsd: 0, entries: [] } });
            return route.continue();
        });
        const mount = async () => {
            await page.goto(origin);
            await page.evaluate(async chunk => {
                const realFetch = window.fetch.bind(window);
                window.fetch = (input, init) => {
                    if (!String(input).endsWith("/api/card-search/run")) return realFetch(input, init);
                    window.started = (window.started ?? 0) + 1;
                    return Promise.resolve(new Response(new ReadableStream({ start(controller) {
                        controller.enqueue(new TextEncoder().encode(chunk));
                        init.signal.addEventListener("abort", () => { try { controller.error(new Error("aborted")); } catch {} });
                    } }), { headers: { "Content-Type": "application/x-ndjson", "X-Search-Id": "b4851e76-7515-4132-9ec5-a66f19853121" } }));
                };
                const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
                const { App } = await import("/client/src/App.tsx");
                createRoot(document.getElementById("root")).render(React.createElement(App));
            }, stream(cut === "running" ? [batch, reviewEvent(id(1), assessed)] : [batch, reviewEvent(id(1), assessed), outcome]));
        };
        await mount();
        const box = page.locator("#card-name");
        await box.fill(typed); await box.press("Enter");
        if (cut === "running") await page.waitForFunction(() => sessionStorage.getItem("pokescout.pendingSearch"));
        else await finished(page);
        if (cut === "signed out") {
            signedIn = false; await page.evaluate(() => window.dispatchEvent(new Event("focus")));
            await page.getByRole("heading", { name: "Sign in to Pokescout" }).waitFor();
            signedIn = true; await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        } else await mount();
        await finished(page);
        assert.match(await box.inputValue(), /Squirtle/, "the card's name is back in the box");
        assert.equal(await page.getByRole("button", { name: /^Resume / }).count(), 0);
        assert.deepEqual(calls, [{ searchId, follow: true }]);
        // It comes back every time, until the person starts over.
        await mount(); await finished(page);
        await page.getByRole("button", { name: "New search" }).first().click();
        await mount();
        await page.getByRole("heading", { name: "Sign in to Pokescout" }).waitFor({ state: "detached" });
        await box.waitFor(); await page.waitForTimeout(400);
        assert.equal(await box.inputValue(), "");
        assert.equal(calls.length, 2);
        // A server that restarted no longer has it: the start screen shows as usual, with nothing gone wrong.
        await box.fill(typed); await box.press("Enter");
        if (cut !== "running") {
            await finished(page); held = false; await mount(); await box.waitFor(); await page.waitForTimeout(400);
            assert.equal(calls.length, 3);
            assert.equal(await page.getByRole("alert").count(), 0);
            assert.equal(await page.getByRole("button", { name: /^Resume / }).count(), 0);
            assert.ok(await box.isEditable());
        }
        assert.deepEqual(errors, []);
        await page.close();
    });
});

test("a search is known from its first answer: a reload before any listing finds it, and Stop reaches it", async t => {
    const server = await fixtureServer(t), origin = server.resolvedUrls.local[0];
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const outcome = { type: "outcome", outcome: { criteria, reviews, status: "complete", canContinue: false, evaluation: null, note: "The completed photo checks yielded no qualifying deal.", groups: [] } };
    for (const act of ["reload", "reload, and the server lost it", "stop", "stop before the first answer"]) await t.test(act, async () => {
        const page = await browser.newPage({ viewport: { width: 390, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
        page.setDefaultTimeout(6000);
        const calls = [], stops = [], errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
            if (url.pathname === "/api/card-search/interpret") {
                const card = { catalogId: "pkmnprices-1", name: criteria.name, number: criteria.number, set: criteria.set, year: 1999, finishes: ["non-holo"] };
                return route.fulfill({ json: { input: typed, criteria, year: 1999, source: "ai", notes: [], choices: [card], requiresReview: false, catalogStatus: "matched" } });
            }
            if (url.pathname === "/api/card-search/run/continue") {
                const { page: _page, turn, ...body } = route.request().postDataJSON();
                calls.push(body);
                return act.endsWith("lost it") ? route.fulfill({ status: 409, json: { error: "This search is no longer running." } })
                    : route.fulfill({ contentType: "application/x-ndjson", headers: { "X-Search-Id": searchId }, body: stream([batch, reviewEvent(id(1), assessed), outcome]) });
            }
            if (url.pathname === "/api/card-search/run/stop") { stops.push(route.request().postDataJSON()); return route.fulfill({ status: 204, body: "" }); }
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: false, searches: null, account: null, available: true, costUsd: 0, entries: [] } });
            return route.continue();
        });
        const mount = async () => {
            await page.goto(origin);
            await page.evaluate(async ([searchId, late]) => {
                const realFetch = window.fetch.bind(window);
                window.runs = 0;
                // Taken by the server, but without a listing yet.
                window.fetch = (input, init) => {
                    if (!String(input).endsWith("/api/card-search/run")) return realFetch(input, init);
                    window.runs++; window.turn = JSON.parse(init.body).turn;
                    return new Promise((resolve, reject) => {
                        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
                        window.answer = () => resolve(new Response(new ReadableStream({ start(controller) { init.signal.addEventListener("abort", () => controller.error(new Error("aborted"))); } }),
                            { headers: { "Content-Type": "application/x-ndjson", "X-Search-Id": searchId } }));
                        if (!late) window.answer();
                    });
                };
                const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
                const { App } = await import("/client/src/App.tsx");
                createRoot(document.getElementById("root")).render(React.createElement(App));
            }, [searchId, act.includes("before")]);
        };
        await mount();
        const box = page.locator("#card-name");
        await box.fill(typed); await box.press("Enter");
        await page.waitForFunction(() => window.runs === 1);
        await page.waitForTimeout(150);
        if (act.startsWith("reload")) {
            await mount();
            if (act === "reload") await page.getByText(outcome.outcome.note).waitFor();
            else {
                await page.getByText("This search was cut off before it found any listings. Run it again.").waitFor();
                assert.equal(await page.getByRole("button", { name: /^Resume |Try search again/ }).count(), 0, "there is nothing to resume or repeat");
            }
            assert.deepEqual(calls, [{ searchId, follow: true }]);
            assert.equal(await page.evaluate(() => window.runs), 0, "nothing starts by itself");
        } else {
            await page.getByRole("button", { name: /^Stop/ }).first().click();
            for (let i = 0; i < 40 && !stops.length; i++) await page.waitForTimeout(50);
            assert.equal(stops.length, 1);
            assert.equal(stops[0].turn, await page.evaluate(() => window.turn), "Stop reaches a search that has no listings yet, or no answer");
            await mount();
            await box.waitFor(); await page.waitForTimeout(300);
            assert.deepEqual(calls, [], "a stopped search doesn't come back");
        }
        assert.deepEqual(errors, []);
        await page.close();
    });
});

test("stopping a raw search early after keeping copies does not claim no offer was verified", async t => {
    const server = await fixtureServer(t), origin = server.resolvedUrls.local[0];
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
    const errors = [], stops = [];
    page.setDefaultTimeout(6000);
    page.on("pageerror", error => errors.push(error.message));
    const rawCriteria = { name: "Poliwrath", number: "13/102", set: "Base Set", year: 1999, edition: "unlimited", finish: "holo",
        grader: "raw", grade: "", condition: "any", minPrice: null, maxPrice: 35 };
    const rawListings = [1, 2, 3].map(n => ({ id: id(n), title: `Poliwrath 13/102 #${n}`, url: `https://www.ebay.com/itm/${190000000000 + n}`,
        checkedAt, image: "/favorites/base1-4.png", images: ["/favorites/base1-4.png"], total: 8 + n, price: 8 + n, shipping: 0, condition: "Ungraded", match: "candidate", reasons: [] }));
    const rawData = { searchId, checkedAt, shippingDestination: "12345", query: "Poliwrath Base Set 13/102", searched: 20,
        detailChecks: 2, verified: [], candidates: rawListings, identityCandidateIds: rawListings.map(row => row.id) };
    const kept = (listingId, condition) => ({ result: { listingId, checkedAt, analysisOutcome: "assessed", reviewStage: "condition",
        verdict: "likely-match", identityTriage: "passed", printingStatus: "confirmed", eligibleForComparison: true,
        conditionAssessment: { condition, grade: condition === "moderately-played" ? 5 : 2, cgcGrade: condition === "moderately-played" ? 5 : 2, confidence: "medium", summary: "Visible wear.", coverage: { front: true, back: true }, findings: [{ area: "front", severity: "none-visible", photoIndices: [1], detail: "Front visible." }, { area: "back", severity: "none-visible", photoIndices: [2], detail: "Back visible." }] },
        photos: [{ index: 1, url: "/favorites/base1-4.png" }, { index: 2, url: "/favorites/base1-4.png?reverse" }], observations: [], warnings: [] } });
    const initialChunk = stream([
        { type: "batch", data: rawData, criteria: rawCriteria },
        reviewEvent(id(1), kept(id(1), "moderately-played")),
        reviewEvent(id(2), kept(id(2), "heavily-played")),
    ]);
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
        if (url.pathname.startsWith("/favorites/")) return route.fulfill({ path: "client/public/favorites/base1-4.png" });
        if (url.pathname === "/card-back.webp") return route.fulfill({ path: "client/public/card-back.webp" });
        if (url.pathname === "/api/card-search/interpret") {
            const card = { catalogId: "pkmnprices-1", name: rawCriteria.name, number: rawCriteria.number, set: rawCriteria.set, year: 1999, finishes: ["holo"] };
            return route.fulfill({ json: { input: "1999 Base Set Poliwrath", criteria: rawCriteria, year: 1999, source: "ai", notes: [], choices: [card], requiresReview: false, catalogStatus: "matched" } });
        }
        if (url.pathname === "/api/card-search/run/stop") {
            stops.push(route.request().postDataJSON().turn);
            // The phone is offline for the first try and the site restarts during the second.
            return stops.length === 1 ? route.abort() : route.fulfill({ status: stops.length === 2 ? 503 : 204, body: "" });
        }
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: false, searches: null, account: null, available: true, costUsd: 0 } });
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async chunk => {
        const realFetch = window.fetch.bind(window);
        window.fetch = (input, init) => {
            if (String(input).endsWith("/api/card-search/run")) {
                window.turn = JSON.parse(init.body).turn;
                const body = new ReadableStream({
                    start(controller) {
                        controller.enqueue(new TextEncoder().encode(chunk));
                        init?.signal?.addEventListener("abort", () => { try { controller.close(); } catch {} });
                    },
                });
                return Promise.resolve(new Response(body, { status: 200, headers: { "Content-Type": "application/x-ndjson" } }));
            }
            return realFetch(input, init);
        };
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { App } = await import("/client/src/App.tsx");
        createRoot(document.getElementById("root")).render(React.createElement(App));
    }, initialChunk);
    const box = page.locator("#card-name");
    await box.fill("1999 Base Set Poliwrath");
    await box.press("Enter");
    await page.getByRole("region", { name: "Cards to beat" }).getByText("$9").waitFor();
    await page.getByRole("button", { name: "Stop" }).first().click();
    await page.getByRole("heading", { name: "Search incomplete" }).waitFor();
    await page.getByText("Checking stopped before the best deals were picked. The copies checked so far are above.").waitFor();
    assert.equal(await page.getByText("No offer was verified before checking stopped.").count(), 0);
    for (let n = 0; n < 100 && stops.length < 3; n++) await page.waitForTimeout(50);
    await page.waitForTimeout(500);
    assert.deepEqual(stops, Array(3).fill(await page.evaluate(() => window.turn)), "Stop is sent again until the server has it, then no more");
    assert.deepEqual(errors, []);
});
