import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

const shots = process.env.POKESCOUT_MADE_PICTURES;
const url = `/catalog/images/${"a".repeat(64)}.webp`;

test("a library scan says it's verified, and a picture we made carries no label", async t => {
    const server = await fixtureServer(t);
    const origin = server.resolvedUrls.local[0];
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    await Promise.all([390, 2560].flatMap(width => [true, false].map(async made => {
        const page = await browser.newPage({ viewport: { width, height: width < 1000 ? 844 : 1300 }, hasTouch: width < 1000, reducedMotion: "reduce" });
        page.setDefaultTimeout(15000);
        const card = { catalogId: "tcgdex-base3-52", name: "Omanyte", set: "Fossil", number: "52/62", year: 1999, finishes: ["non-holo"], sourceUrl: "",
            referenceImage: { url, edition: "unlimited", finish: "non-holo", ...(made && { made: true }) } };
        await page.route("**/*", route => {
            const at = new URL(route.request().url());
            if (at.origin !== new URL(origin).origin) return route.abort();
            if (at.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
            if (at.pathname === url) return route.fulfill({ path: shots ? process.env.POKESCOUT_MADE_FILE : "client/public/favorites/base1-4.png" });
            if (at.pathname === "/api/card-search/interpret") return route.fulfill({ json: { input: "Omanyte Fossil", criteria: { name: "Omanyte", grader: "raw" },
                year: 1999, source: "local", requiresReview: true, catalogStatus: "ambiguous", notes: [],
                choices: [card, { ...card, catalogId: "tcgdex-base3-20", number: "20/62", referenceImage: undefined }] } });
            // The search itself never answers: only the chosen card is looked at.
            if (at.pathname === "/api/card-search/run") return;
            if (at.pathname.startsWith("/api/")) return route.fulfill({ json: { zip: "60601", costUsd: 0 } });
            if (at.pathname.startsWith("/favorites/")) return route.fulfill({ path: "client/public/favorites/base1-4.png" });
            return route.continue();
        });
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot, CardSearch } = await import("/test/browser/raw-fixture.jsx");
            createRoot(document.getElementById("root")).render(React.createElement(CardSearch, { onShippingSettings() {} }));
        });
        await page.locator("#card-name").fill("Omanyte Fossil");
        await page.locator("#card-name").press("Enter");
        await page.getByRole("button", { name: /Omanyte.*52\/62/ }).click();
        const figure = page.locator("figure", { has: page.locator(`img[src="${url}"]`) }).first();
        await figure.waitFor();
        await page.waitForFunction(src => document.querySelector(`figure img[src="${src}"]`)?.naturalWidth > 0, url);
        assert.equal((await figure.innerText()).trim(), made ? "" : "✓ Verified scan", `made ${made} at ${width}`);
        assert.equal(await page.getByText(/made from|1st edition scan/i).count(), 0);
        if (shots) await page.screenshot({ path: `${shots}/made-${made}-${width}.png` });
        await page.close();
    })));
});
