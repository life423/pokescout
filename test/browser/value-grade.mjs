import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

test("Value keeps price context through loading and retry, defaults to sales and supports keyboard and touch", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const printing = { catalogId: "fixture", name: "Dark Charizard", set: "Team Rocket", number: "4/82", finish: "holo", edition: "first-edition" };
    const tcgplayer = [{ condition: "LP", price: 433.30 }];
    const sales = Array.from({ length: 10 }, (_, i) => ({ id: String(i), counted: true, condition: "LP", title: "Dark Charizard 4/82 Team Rocket Holo 1st Edition",
        price: 550 - i, soldOn: "2026-12-" + (19-i), url: "https://example.invalid/item/" + i }));
    const answer = { printing, tcgplayer, target: { kind: "raw", condition: "any" }, sales: [...sales, { ...sales[0], id: "other", soldOn: "2026-10-21", counted: false, reason: "wrong-card" }],
        salesCoverage: { sampled: 120, complete: false }, anyConditionSaleIds: [], mix: { LP: 1 },
        estimate: { price: 545.5, salesUsed: 10, inCondition: 10, windowDays: 30 }, checkedAt: "2026-12-20T00:00:00Z" };
    let page = await browser.newPage({ hasTouch: true, reducedMotion: "reduce" });
    const errors = [];

    let release, attempts = 0;
    const pending = new Promise(resolve => { release = resolve; });
    const intercept = async route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main style="max-width:1080px;margin:auto;padding:16px"></main>' });
        if (url.pathname === "/api/value/prices") return route.fulfill({ json: { printing, tcgplayer } });
        if (url.pathname === "/api/value") {
            if (++attempts === 1) {
                await pending;
                return route.fulfill({ status: 503, json: { error: "Please retry." } });
            }
            assert.equal(route.request().headers().accept, "application/x-ndjson");
            const sold = [{ source: "justtcg", periods: [{ days: 7, sales: 12, changePct: 4.2 }, { days: 30, sales: 43, changePct: -1.1 }] }];
            return route.fulfill({ contentType: "application/x-ndjson", body: JSON.stringify({ value: { ...answer, sold: [] } }) + "\n" + JSON.stringify({ sold }) + "\n" });
        }
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { days: [] } });
        return route.continue();
    };
    const open = async () => {
        page.on("pageerror", error => errors.push(error.message));
        page.setDefaultTimeout(7000);
        await page.route("**/*", intercept);
        await page.goto(origin);
    };
    await open();
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { CardValuePanel } = await import("/client/src/components/CardValue.tsx");
        createRoot(document.querySelector("main")).render(React.createElement(CardValuePanel, { catalogId: "fixture", firstEdition: true }));
    });
    const status = page.getByRole("status");
    await status.getByText(/Checking recent sales/).waitFor();
    await page.getByText(/433\.30/).first().waitFor();
    assert.equal(await page.getByText(/433[.]30.*433[.]30/).count(), 0);
    const audit = async phase => {
        for (const width of [360, 390, 820, 1440, 2560]) {
            await page.setViewportSize({ width, height: 900 });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), phase + width);
            if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: "output/" + phase + width + ".png", fullPage: true });
        }
    };
    await audit("loading");
    assert.equal(await page.getByText(/Team Rocket · 1st Edition · 4\/82/).count(), 1);
    for (const source of ["ebay", "tcgplayer"]) assert.match(await page.locator("div[data-source=" + source + "]").first().innerText(), /1st Edition/);
    release();
    await page.getByRole("button", { name: "Try again" }).tap();
    const tabs = page.getByRole("tab");
    const sold = page.getByRole("tab", { name: "eBay sales" });
    await sold.waitFor();
    await page.getByText(/7 days · 12 sales · Price \+4.2%/).waitFor();
    assert.equal(await tabs.first().innerText(), "eBay sales");
    assert.equal(await sold.getAttribute("aria-selected"), "true");
    assert.equal(await status.count(), 0);
    const checkAccent = async (tab, token) => {
        const accent = await tab.evaluate(async (button, token) => {
            await Promise.all(button.getAnimations().map(animation => animation.finished));
            const sample = document.createElement("span");
            sample.style.color = "var(" + token + ")";
            button.append(sample);
            const expected = getComputedStyle(sample).color;
            sample.remove();
            const style = getComputedStyle(button);
            return { expected, border: style.borderTopColor, focus: style.outlineColor,
                icon: getComputedStyle(button.querySelector("svg")).color };
        }, token);
        assert.equal(accent.border, accent.expected);
        assert.equal(accent.icon, accent.expected);
        assert.equal(await page.getByRole("tabpanel").getByRole("heading").evaluate(h => getComputedStyle(h).color), accent.expected);
        if (await tab.evaluate(b => b.matches(":focus-visible"))) assert.equal(accent.focus, accent.expected);
    };
    await checkAccent(sold, "--foil-gold");
    // The estimate window can be much wider than the evidence, especially on a fresh install.
    assert.equal(await page.getByText(/^10 sales · Dec 10\s*–\s*19 · limited sample$/).count(), 1);
    await audit("sales");
    assert.equal(await page.getByText(/No raw sales to chart/).count(), 0);
    await sold.press("End");
    await page.getByRole("heading", { name: "TCGplayer market prices" }).waitFor();
    await checkAccent(tabs.last(), "--foil-cyan");
    await tabs.last().press("Home");
    await checkAccent(sold, "--foil-gold");
    assert.equal(await sold.getAttribute("aria-selected"), "true");
    await page.setViewportSize({ width: 390, height: 840 });
    await page.getByRole("button", { name: "Show all 10" }).tap();
    assert.equal(await page.getByRole("link", { name: /View listing/ }).count(), 10);
    assert.equal(attempts, 2);
    assert.deepEqual(errors, []);
    // Exercise real file decoding, replacement and removal locally. Never submit a grade.
    await page.close();
    page = await browser.newPage({ hasTouch: false });
    await open();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { PhotoGrader } = await import("/client/src/components/PhotoGrader.tsx");
        createRoot(document.querySelector("main")).render(React.createElement(PhotoGrader));
    });
    await page.getByRole("heading", { name: "Grade a card" }).waitFor();
    assert.ok(await page.getByRole("button", { name: /Add a front photo/ }).isDisabled());
    const chooser = async (button, file) => {
        const [picker] = await Promise.all([page.waitForEvent("filechooser"), button.click()]);
        await picker.setFiles(file);
    };
    const front = page.locator('button[data-side="front"]');
    await chooser(front, { name: "bad.png", mimeType: "image/png", buffer: Buffer.from("broken") });
    await page.getByRole("alert").waitFor();
    const photo = { name: "card.png", mimeType: "image/png", buffer: await page.screenshot({ clip: { x: 0, y: 0, width: 630, height: 880 } }) };
    await chooser(front, photo);
    await page.getByAltText("Front of your card").waitFor();
    await chooser(page.locator('button[data-side="back"]'), photo);
    await page.getByAltText("Back of your card").waitFor();
    await chooser(page.getByText("Drop or add", { exact: true }), photo);
    await page.getByRole("button", { name: "Remove close-up 1" }).click();
    assert.equal(await page.getByRole("button", { name: "Remove close-up 1" }).count(), 0);
    await audit("grade");
    assert.deepEqual(errors, []);

});

