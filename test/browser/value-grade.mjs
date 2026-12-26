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
    const tcgplayer = [{ condition: "LP", price: 433.30 }, { condition: "HP", price: 433.30 }, { condition: "DMG", price: 433.30 }];
    const sales = Array.from({ length: 10 }, (_, i) => ({ id: String(i), counted: true, condition: "LP", title: "Dark Charizard 4/82 Team Rocket Holo 1st Edition",
        price: 550 - i, soldOn: "2026-12-" + (19-i), url: "https://example.invalid/item/" + i }));
    const answer = { printing, tcgplayer, target: { kind: "raw", condition: "any" }, sales: [...sales, { ...sales[0], id: "other", soldOn: "2026-10-21", counted: false, reason: "wrong-card" }],
        salesCoverage: { sampled: 120, complete: false }, otherSaleIds: [], mix: { LP: 1 },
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
            const sold = [{ source: "justtcg", periods: [{ days: 7, sales: 1, average: 410, low: 410, high: 410 }, { days: 30, sales: 43, average: 431.2, low: 380, high: 1475 }],
                conditions: [{ condition: "LP", windows: [{ days: 7, sales: 1, average: 410, low: 410, high: 410 }, { days: 30, sales: 43, average: 431.2, low: 380, high: 1475 }] },
                    { condition: "HP", windows: [{ days: 7, sales: 0, average: null, low: null, high: null }, { days: 30, sales: null, average: null, low: null, high: null }] }] }];
            return route.fulfill({ contentType: "application/x-ndjson", // The sales in hand come first, then the same card with the older ones read too.
                body: JSON.stringify({ value: { ...answer, sold: [], sales: answer.sales.slice(0, 1) } }) + "\n" + JSON.stringify({ value: { ...answer, sold: [] } }) + "\n" + JSON.stringify({ sold }) + "\n" });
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
        const { CardValuePanel } = await import("/client/src/components/value/CardValue.tsx");
        createRoot(document.querySelector("main")).render(React.createElement(CardValuePanel, { catalogId: "fixture", firstEdition: true }));
    });
    const status = page.getByRole("status");
    await status.getByText(/Checking recent sales/).waitFor();
    // TCGplayer's price waits for the newer report that comes with the value, so it never changes in view.
    await page.getByRole("img", { name: "Loading TCGplayer's prices" }).waitFor();
    await page.getByText(/Team Rocket · 1st Edition · 4\/82/).waitFor();
    assert.equal(await page.getByText(/433\.30/).count(), 0);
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
    // When the value can't be loaded, the price we already have still shows, once.
    await page.getByText(/433\.30/).first().waitFor();
    assert.equal(await page.getByText(/433[.]30.*433[.]30/).count(), 0);
    await page.getByRole("button", { name: "Try again" }).tap();
    const tabs = page.getByRole("tab");
    const sold = page.getByRole("tab", { name: "eBay sales" });
    await sold.waitFor();
    await page.getByText("7 days · 1 sale · Sold for $410.00", { exact: true }).waitFor();
    await page.getByText("30 days · 43 sales · Average $431.20", { exact: true }).waitFor();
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
        assert.equal(await page.getByRole("tabpanel").getByRole("heading", { level: 4 }).evaluate(h => getComputedStyle(h).color), accent.expected);
        if (await tab.evaluate(b => b.matches(":focus-visible"))) assert.equal(accent.focus, accent.expected);
    };
    await checkAccent(sold, "--foil-gold");
    // The estimate window can be much wider than the evidence, especially on a fresh install.
    assert.equal(await page.getByText(/^10 sales · Dec 10\s*–\s*19 · limited sample$/).count(), 1);
    await audit("sales");
    assert.equal(await page.getByText(/No raw sales to chart/).count(), 0);
    await sold.press("End");
    await page.getByRole("heading", { name: "TCGplayer prices and sales" }).waitFor();
    const rows = await page.getByRole("tabpanel").getByRole("listitem").evaluateAll(items => items.map(item => item.textContent));
    assert.deepEqual(rows, ["Lightly Played$433.301 sale in 7 daysSold for $410.00" + "43 sales in 30 daysAverage $431.20 · $380.00 to $1,475",
        "Heavily Played$433.30No sales in 7 days", "Damaged$433.30"]);
    await audit("tcgplayer");
    await checkAccent(tabs.last(), "--foil-cyan");
    await tabs.last().press("Home");
    await checkAccent(sold, "--foil-gold");
    assert.equal(await sold.getAttribute("aria-selected"), "true");
    await page.setViewportSize({ width: 390, height: 840 });
    assert.equal(await page.getByRole("link", { name: /View listing/ }).count(), 10);
    assert.equal(attempts, 2);
    assert.deepEqual(errors, []);
});

test("Grade requires both sides and keeps notes through the result and owner history, with a clean reset", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(7000);
    const note = { kind: "question", said: "Scratch?", answer: "The photo shows a faint scratch.", changedGrade: false };
    const result = { id: "grade1", status: "graded", card: null, psa: 6, cgc: 6.5, condition: "LP", confidence: "high",
        areas: [], costUsd: null, summary: "Minor edge wear.", noteAnswers: [note], savedToGrades: true };
    let submitted, thumbnail;
    const drawn = () => page.waitForFunction(() => [...document.images].some(i => i.src.startsWith("blob:") && i.complete && i.naturalWidth > 0));
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main style="max-width:1080px;margin:auto;padding:16px"></main>' });
        if (url.pathname === "/api/photo-grade") {
            submitted = route.request().postDataJSON().photos;
            return route.fulfill({ json: result });
        }
        if (url.pathname === "/api/my-grades") return route.fulfill({ json: [{ ...result, title: "My Pichu", thumbnailUrl: "/api/my-grades/grade1/thumbnail", answers: [note], gradedAt: "2026-01-01T00:00:00Z" }] });
        // The server refuses any request without the app's marker, image tags included.
        if (url.pathname === "/api/my-grades/grade1/thumbnail") return route.request().headers()["x-pokemon-flipper"] === "1"
            ? route.fulfill({ contentType: "image/png", body: thumbnail }) : route.fulfill({ status: 403, json: { error: "refused" } });
        if (url.pathname === "/api/my-grades/grade1") return route.fulfill({ json: result });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { unlimited: true } });
        return route.continue();
    });
    await page.goto(origin);
    const audit = async name => {
        for (const width of [360, 390, 820, 1440, 2560]) {
            await page.setViewportSize({ width, height: 900 });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + " overflow " + width);
            if (process.env.GRADE_SCREENSHOTS) await page.screenshot({ fullPage: true, path: "output/grade/live-" + name + "-" + width + ".png" });
        }
    };
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { PhotoGrader } = await import("/client/src/components/grade/PhotoGrader.tsx");
        createRoot(document.querySelector("main")).render(React.createElement(PhotoGrader));
    });
    await page.getByRole("heading", { name: "Grade a card" }).waitFor();
    const button = name => page.getByRole("button", { name });
    const grade = button("Grade my card").first();
    assert.ok(await grade.isDisabled());
    await audit("setup");
    const chooser = async (button, file) => {
        const [picker] = await Promise.all([page.waitForEvent("filechooser"), button.click()]);
        await picker.setFiles(file);
    };
    const front = button(/^1\. Front/i);
    await chooser(front, { name: "bad.png", mimeType: "image/png", buffer: Buffer.from("broken") });
    await page.getByRole("alert").waitFor();
    const photo = async x => ({ name: "card.png", mimeType: "image/png", buffer: await page.screenshot({ clip: { x, y: 0, width: 630, height: 880 } }) });
    const first = await photo(790);
    thumbnail = first.buffer;
    await chooser(front, first);
    await button(/^1\..*taken/).waitFor();
    assert.ok(await grade.isDisabled());
    await chooser(button(/^2\. Back/i), first);
    await page.getByText(/matches the other side/).waitFor();
    assert.equal(await button(/^2\..*taken/).count(), 0);
    assert.ok(await grade.isDisabled());
    assert.equal(submitted, undefined);
    await chooser(button(/^2\. Back/i), await photo(1170));
    await button(/^2\..*taken/).waitFor();
    await page.getByText(/matches the other side/).waitFor({ state: "hidden" });
    await chooser(button(/^3\./), first);
    await button(/^Remove .*corner/i).click();
    await page.getByRole("textbox").fill("Scratch?");
    await grade.click();
    await page.getByText(note.answer).waitFor();
    assert.equal(submitted.notes, "Scratch?");
    assert.deepEqual(submitted.closeUps, []);
    assert.notEqual(submitted.front, submitted.back);
    await audit("result");
    await button("View my grades").click();
    await page.getByText("My Pichu", { exact: true }).waitFor();
    await drawn();
    await audit("mine");
    await page.getByText("My Pichu", { exact: true }).click();
    await page.getByText(note.answer).waitFor();
    await drawn();
    assert.ok(await page.getByRole("img", { name: "Your card" }).isVisible());
    await audit("saved");
    await button("Grade another card").click();
    await grade.waitFor();
    assert.ok(await grade.isDisabled());
    assert.equal(await page.getByRole("textbox").inputValue(), "");
    assert.deepEqual(errors, []);
});

