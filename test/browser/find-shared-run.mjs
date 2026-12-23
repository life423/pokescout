import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { chromium } from "playwright-core";
import { createBalanceStore } from "../../server/accounts/balance.ts";
import { createSearchAccess } from "../../server/accounts/search-access.ts";
import { cardSearchRoutes } from "../../server/search/routes.ts";
import { readSearchWords, wordFields } from "../../shared/search-words.ts";
import { fixtureServer } from "./fixture-server.mjs";

test("phone, tablet and desktop Find views follow one Mint Base Set Alakazam search", async t => {
    const ui = await fixtureServer(t), app = express();
    const balance = createBalanceStore(), finish = Promise.withResolvers();
    const access = createSearchAccess({ balance, vpn: async () => false, daily: async () => ({ limitUsd: 10, committedUsd: 0 }) });
    const started = [];
    app.use(express.json());
    app.use("/api/card-search", (_req, res, next) => { res.locals.account = { id: "collector", email: "collector@example.com" }; next(); },
        cardSearchRoutes({ access, spending: async () => ({ settledUsd: 0, heldUsd: 0 }), ebayCalls: async () => 0,
            prepare: async ({ input }) => ({
                input, criteria: { name: "Alakazam", grader: "raw", condition: wordFields(readSearchWords(input)).condition }, year: 1999, source: "local",
                requiresReview: true, catalogStatus: "ambiguous", notes: [],
                choices: ["Base Set", "Base Set 2"].map((set, i) => ({ catalogId: i ? "base4-1" : "base1-1", name: "Alakazam",
                    set, number: i ? "001/130" : "001/102", year: i ? 2000 : 1999, finishes: ["holo"], sourceUrl: "" })),
            }),
            search: async (criteria, _signal, batch, { searchId }) => {
                assert.equal(criteria.condition, "mint");
                assert.equal(criteria.number, "001/102");
                started.push(searchId);
                const result = { searchId, query: "Alakazam", checkedAt: new Date().toISOString(), shippingDestination: "12345",
                    totalFound: 0, searched: 0, detailChecks: 0, excluded: 0, verified: [], candidates: [], best: null, notice: "" };
                await batch(result);
                await finish.promise;
                return result;
            },
        }));
    app.get("/api/shipping-destination", (_req, res) => res.json({ zip: "12345" }));
    app.get("/", (_req, res) => res.type("html").send('<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="padding:0 16px"></main>'));
    app.use("/favorites", express.static("client/public/favorites"));
    app.use(ui.middlewares);
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { finish.resolve(); server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    const origin = "http://127.0.0.1:" + server.address().port;
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const context = await browser.newContext({ hasTouch: true, reducedMotion: "reduce" });
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const errors = [];
    const pages = await Promise.all([[393, 852], [480, 1040], [820, 1180], [1440, 900]].map(async ([width, height]) => {
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        page.on("pageerror", error => errors.push(error.message));
        await page.setViewportSize({ width, height });
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot, CardSearch } = await import("/test/browser/raw-fixture.jsx");
            createRoot(document.getElementById("root")).render(React.createElement(CardSearch, { onShippingSettings() {} }));
        });
        await page.locator("#card-name").fill("Alakazam");
        await page.getByRole("button", { name: /^Condition/ }).first().click();
        await page.getByRole("button", { name: "Mint", exact: true }).click();
        await page.getByRole("button", { name: "Find deals" }).click();
        await page.getByRole("heading", { name: /Which card is yours/ }).waitFor();
        return page;
    }));
    try {
        await Promise.all(pages.map(async page => {
            const card = page.getByRole("button", { name: /Alakazam.*001\/102/ });
            if (page.viewportSize().width < 1000) await card.tap();
            else await card.press("Enter");
            await page.getByRole("heading", { name: "Comparing current listings" }).waitFor();
        }));
    } finally { finish.resolve(); }
    for (const page of pages) {
        const heading = page.getByRole("heading", { name: "No Mint copy passed the checks" });
        await heading.waitFor();
        assert.equal(await page.getByText(/already started or expired|Try search again/).count(), 0);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: "output/find-shared-" + page.viewportSize().width + ".png" });
    }
    assert.deepEqual(errors, []);
    assert.equal(started.length, 1);
    const ledger = (await balance.snapshot()).searches;
    assert.deepEqual(Object.keys(ledger), started);
    assert.equal(ledger[started[0]].kind, "free");
});
