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
    for (const refresh of [false, true]) {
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
                calls.push(route.request().postDataJSON().searchId);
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
        await page.getByRole("alert").filter({ hasText: "Connection lost" }).waitFor();
        if (refresh) await mount();
        await page.getByRole("button", { name: `Resume ${criteria.name} search`, exact: true }).click();
        await page.getByText("The completed photo checks yielded no qualifying deal.").waitFor();
        assert.equal(await page.getByRole("button", { name: "Finish checking" }).count(), 0, "nothing is left to check safely");
        assert.equal(await page.getByRole("button", { name: /^Resume / }).count(), 0);
        assert.equal(await page.getByText(/search a shorter card name/).count(), 0, "an interrupted search isn't blamed on the card's name");
        assert.equal(await page.getByText(/unresolved|couldn.t verify/i).count(), 0, "unanswered checks stay internal");
        assert.deepEqual(calls, ["new", searchId]);
        assert.deepEqual(errors, []);
        await page.close();
    }
});
