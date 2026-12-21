// Optional offline audit of a real local recording. No logins or provider requests.
// node --test --test-concurrency=1 test/browser/replay-picks.mjs
// Set POKESCOUT_TEST_RECORDING to the absolute path of a .json.gz saved in dev-replays.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

const file = process.env.POKESCOUT_TEST_RECORDING;
test("real raw replay keeps the verified listing IDs and order in desktop and touch layouts", {
    skip: file ? false : "Needs a local development recording",
}, async t => {
    const recording = JSON.parse(String(await promisify(gunzip)(await readFile(file))));
    const events = recording.segments.at(-1).events.map(row => row.event);
    const outcome = events.at(-1).outcome;
    assert.equal(outcome?.criteria?.grader, "raw");
    assert.ok(outcome.evaluation, "This recording never reached a final comparison. It cannot verify pick order.");
    const lacksStampEvidence = outcome.evaluation.evidence.every(({ listingId }) =>
        !outcome.reviews[listingId]?.result?.printingAssessment?.observations?.some(item => item.feature === "variant-stamp"));
    assert.ok(!lacksStampEvidence, "This recording lacks the required variant stamp evidence. Capture a current search for order verification.");
    const expected = outcome.evaluation.recommendations.map(pick => pick.listingId.split("|")[1]);
    assert.ok(expected.length && expected.length <= 5);
    assert.equal(new Set(expected).size, expected.length);
    const server = await fixtureServer(t);
    const root = server.resolvedUrls.local[0];
    const origin = new URL(root).origin;
    const browser = await chromium.launch({ channel: "chrome", headless: process.env.POKESCOUT_HEADED !== "1" });
    t.after(() => browser.close());
    for (const width of [1440, 390]) {
        const page = await browser.newPage({ viewport: { width, height: 920 }, hasTouch: width < 500, serviceWorkers: "block" });
        const errors = [];
        page.on("pageerror", error => errors.push(error.name));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<main id="root"></main>' });
            if (url.pathname === "/api/card-search/interpret") return route.fulfill({ json: {
                input: recording.criteria.name, criteria: recording.criteria, choices: [], catalogStatus: "skipped", requiresReview: false,
            } });
            if (url.pathname === "/api/card-search/run") return route.fulfill({
                contentType: "application/x-ndjson", body: events.map(event => JSON.stringify(event)).join("\n") + "\n",
            });
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: {
                zip: events.find(event => event.type === "batch").data.shippingDestination, costUsd: 0,
            } });
            return route.continue();
        });
        await page.goto(root);
        await page.evaluate(async () => {
            const { React, createRoot, CardSearch } = await import("/test/browser/raw-fixture.jsx");
            createRoot(document.querySelector("main")).render(React.createElement(CardSearch, { onShippingSettings() {} }));
        });
        const field = page.getByRole("textbox", { name: "Card name" });
        await field.fill(recording.criteria.name);
        await field.press("Enter");
        const links = page.locator('a[href*="ebay.com/itm/"]:visible');
        // Finished searches may collapse alternatives. Check each visible
        // numbered row in place before opening it, then verify the actual links.
        const rows = page.getByRole("button", { name: /^Copy \d+: .*Show details$/ });
        await links.or(rows).nth(expected.length - 1).waitFor({ timeout: 12000 });
        if (await rows.count()) {
            assert.equal(await rows.count(), expected.length - 1);
            for (let rank = 2; rank <= expected.length; rank++) {
                assert.ok((await rows.first().getAttribute("aria-label")).startsWith("Copy " + rank + ": "));
                await rows.first().click();
            }
        }
        await links.nth(expected.length - 1).waitFor({ timeout: 3000 });
        const ids = await links.evaluateAll(rows => rows.map(row => row.href.match(/\/itm\/(\d+)/)?.[1]));
        assert.deepEqual(ids, expected, "The displayed offers must match the recorded order at " + width + "px");
        assert.deepEqual(errors, []);
        await page.close();
    }
});
