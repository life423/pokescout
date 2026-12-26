import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { build } from "vite";

const ORIGIN = "https://pokescout.test", MINUTE = 60_000;
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const squirtle = { name: "Squirtle", number: "63/102", set: "Base Set", year: 1999, edition: "any", finish: "non-holo", grader: "raw", grade: "", condition: "any", minPrice: null, maxPrice: null };
const searchId = "b4851e76-7515-4132-9ec5-a66f19853121", checkedAt = new Date().toISOString();
const batch = { type: "batch", criteria: squirtle, data: { searchId, checkedAt, shippingDestination: "12345", query: "Squirtle Base Set 63/102", searched: 3, detailChecks: 0, verified: [], candidates: [], identityCandidateIds: [] } };
const outcome = { type: "outcome", outcome: { criteria: squirtle, reviews: {}, status: "partial", canContinue: false, evaluation: null, note: "", groups: [] } };

let files;
test.before(async () => {
    const { output } = await build({ configFile: "client/vite.config.js", logLevel: "error", build: { write: false } });
    files = new Map(output.map(asset => ["/" + asset.fileName, asset]));
});
/** The built app on a clock the test moves. `state.live` is the page the server has; `state.sent` the one it sends, normally the same. */
async function openApp(t) {
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce", serviceWorkers: "block" });
    page.setDefaultTimeout(6000);
    const html = String(files.get("/index.html").source), first = /name="pokescout-page" content="([\w-]+)"/.exec(html)[1];
    const state = { live: first, sent: null, opened: 0, asked: [], errors: [] };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.clock.install();
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== ORIGIN) return route.abort();
        const answer = (json, status = 200) => route.fulfill({ status, headers: { "X-Pokescout-Page": state.live }, json });
        if (url.pathname === "/api/account") return answer({ signInRequired: true, isAdmin: true, available: true, searches: { unlimited: true, freeToday: false, paid: 0, nextFreeAt: "" }, account: { email: "tester@example.com", name: "Tester", picture: null } });
        if (url.pathname === "/api/shipping-destination") return answer({ zip: "12345" });
        if (url.pathname === "/api/card-search/interpret") {
            state.asked.push(route.request().postDataJSON());
            return answer({ input: state.asked.at(-1).input, criteria: squirtle, year: 1999, source: "ai", notes: [], choices: [], requiresReview: false, catalogStatus: "skipped" });
        }
        if (url.pathname === "/api/card-search/run") return route.fulfill({ headers: { "X-Pokescout-Page": state.live }, contentType: "application/x-ndjson", body: [batch, outcome].map(line => JSON.stringify(line) + "\n").join("") });
        if (url.pathname.startsWith("/api/")) return answer({ error: "Not in this test." }, 503);
        const asset = files.get(url.pathname);
        if (asset && url.pathname !== "/index.html") return route.fulfill({ contentType: asset.type === "chunk" ? "text/javascript" : url.pathname.endsWith(".css") ? "text/css" : "application/octet-stream", body: asset.code ?? asset.source });
        if (route.request().resourceType() !== "document") return route.fulfill({ status: 404, body: "" });
        state.opened++;
        return route.fulfill({ contentType: "text/html", body: html.replace(first, state.sent ?? state.live) });
    });
    await page.goto(ORIGIN);
    const box = page.locator("form textarea").first();
    await box.waitFor();
    /** The server is updated, and the tab hears of it from its next answer. */
    const update = async (name = "newer-page") => {
        state.live = name;
        const heard = page.waitForResponse(response => response.url().endsWith("/api/account"));
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await heard;
    };
    const pass = async minutes => { await page.clock.runFor(minutes * MINUTE); await page.waitForTimeout(300); };
    return { page, state, box, update, pass };
}

test("an empty page left alone opens the updated version once, even if the server still sends the old one", async t => {
    const { page, state, box, update, pass } = await openApp(t);
    await pass(5);
    assert.equal(state.opened, 1, "the same version never reloads");
    state.sent = state.live;
    await update();
    await pass(.5);
    assert.equal(state.opened, 1, "not while the page was just in use");
    await pass(2);
    await box.waitFor();
    assert.equal(state.opened, 2);
    await update();
    await pass(10);
    assert.equal(state.opened, 2, "one try for each version");
    state.sent = null;
    await update("newest-page");
    await pass(2);
    await box.waitFor();
    assert.equal(state.opened, 3);
    await pass(30);
    assert.equal(state.opened, 3);
    assert.deepEqual(state.errors, []);
});

test("typed words wait, and the search they start runs once on the updated page", async t => {
    const { page, state, box, update, pass } = await openApp(t);
    await box.fill("1999 squirtle 63/102 near mint");
    await update();
    await pass(20);
    assert.equal(state.opened, 1);
    assert.equal(await box.inputValue(), "1999 squirtle 63/102 near mint");
    await box.press("Enter");
    await page.getByText("3 listings read").first().waitFor();
    assert.equal(state.opened, 2);
    assert.equal(state.asked.length, 1, "a search costs money, so it is asked for once");
    assert.equal(state.asked[0].input, "1999 squirtle 63/102 near mint");
    // A finished search stays on screen through the next update.
    await update("newest-page");
    await pass(20);
    assert.equal(state.opened, 2);
    await page.getByText("3 listings read").first().waitFor();
    await page.reload();
    await box.waitFor();
    await pass(1);
    assert.equal(state.asked.length, 1, "opening the page again never repeats the search");
    assert.deepEqual(state.errors, []);
});

test("photos waiting for a grade are never lost to an update", async t => {
    const { page, state, box, update, pass } = await openApp(t);
    const nav = name => page.locator("header nav").getByRole("button", { name, exact: true });
    await nav("Grade a card").click();
    await page.locator('input[type="file"]').first().setInputFiles({ name: "front.png", mimeType: "image/png", buffer: PIXEL });
    await page.locator('img[src^="data:"]').first().waitFor();
    await update();
    await pass(5);
    await nav("Find a card").click();
    await pass(5);
    await box.fill("squirtle 63/102");
    await box.press("Enter");
    await page.getByText("3 listings read").first().waitFor();
    assert.equal(state.opened, 1);
    await nav("Grade a card").click();
    assert.ok(await page.locator('img[src^="data:"]').first().isVisible());
});
