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
    const tcgplayer = [{ condition: "LP", asOf: "2026-12-19", price: 433.30 }, { condition: "HP", price: 433.30 }, { condition: "DMG", price: 433.30 }];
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
        for (const width of [320, 360, 390, 820, 1440, 2560]) {
            await page.setViewportSize({ width, height: 900 });
            if (phase === "sales" && width === 390) await page.getByText(/^10 sales · Dec 10\s*–\s*19$/).waitFor();
            if (phase === "tcgplayer") {
                await page.getByText("By condition · Dec 19", { exact: true }).waitFor();
                const week = page.getByText("7 days · 1 sale · Sold for $410.00", { exact: true });
                await week.waitFor();
                assert.equal(await page.getByText(/JustTCG/).count(), 0);
                assert.ok(await week.evaluate(el => {
                    const box = el.parentElement.getBoundingClientRect();
                    const [a, b] = [...el.parentElement.querySelectorAll("span")].map(item => item.getBoundingClientRect());
                    if (innerWidth > 640 && el.parentElement.querySelector("strong")?.textContent !== "TCGplayer") return false;
                    const first = el.parentElement.firstElementChild.getBoundingClientRect();
                    return Math.abs(first.left - box.left) < 1 && a.left >= box.left && b.right <= box.right + 1 &&
                        (innerWidth > 390 || (b.top >= a.bottom && Math.abs(b.left - box.left) < 1));
                }), "periods use the available space at " + width);
                for (const source of ["ebay", "tcgplayer"]) {
                    const price = page.locator(`div[data-source="${source}"] p[data-reveal]`);
                    assert.ok(await price.evaluate(el => el.getBoundingClientRect().height <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight))),
                        source + " price fits one line at " + width);
                }
            }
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
    assert.equal(await page.getByText(/^10 sales · Dec 10\s*–\s*19$/).count(), 1);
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
    const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu"] });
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
    await chooser(button(/^7\. Back/i), first);
    await page.getByText(/matches the other side/).waitFor();
    assert.equal(await button(/^7\..*taken/).count(), 0);
    assert.ok(await grade.isDisabled());
    assert.equal(submitted, undefined);
    await chooser(button(/^7\. Back/i), await photo(1170));
    await button(/^7\..*taken/).waitFor();
    await page.getByText(/matches the other side/).waitFor({ state: "hidden" });
    await chooser(button(/^2\./), first);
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

test("A saved grade opens its photos large and looks up a price only when asked", async t => {
    const server = await fixtureServer(t), origin = server.resolvedUrls.local[0];
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const shots = process.env.POKESCOUT_SHOTS;
    for (const width of [360, 390, 820, 1440]) {
        const page = await browser.newPage({ viewport: { width, height: 844 }, deviceScaleFactor: shots ? 2 : 1, reducedMotion: "reduce" });
        const errors = [], prices = [], asked = [];
        page.on("pageerror", error => errors.push(error.message));
        page.setDefaultTimeout(7000);
        const saved = { id: "one", card: { name: "Wartortle", number: "171/165", set: "151" }, psa: 8, cgc: 8.5, condition: "NM" };
        const sides = ["#c9512f", "#22406f", "#4c7a3d"].map(color => `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"><rect width="900" height="1200" fill="#59483c"/><rect x="135" y="160" width="630" height="880" rx="30" fill="${color}"/></svg>`);
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="max-width:1080px;margin:auto;padding:16px"></main>' });
            if (url.pathname === "/api/my-grades") return route.fulfill({ json: [{ ...saved, title: null, notes: null, answers: [], thumbnailUrl: "/api/my-grades/one/thumbnail", gradedAt: "2026-12-25T00:00:00Z" }] });
            if (url.pathname === "/api/my-grades/one/thumbnail") return route.fulfill({ contentType: "image/svg+xml", body: sides[0] });
            const photo = url.pathname.match(/^\/api\/my-grades\/one\/photos\/(\d)$/)?.[1];
            if (photo) { asked.push(photo); return route.fulfill({ contentType: "image/svg+xml", body: sides[photo - 1] }); }
            if (url.pathname === "/api/my-grades/one") return route.fulfill({ json: { ...saved, status: "graded", confidence: "medium", areas: [], summary: "A nick on the back's bottom left corner.", costUsd: null, savedToGrades: true, photos: ["front", "back", "close-up"] } });
            if (url.pathname.startsWith("/api/value")) { prices.push(url.pathname); return route.fulfill({ status: 503, json: { error: "Prices are out." } }); }
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { gradesLeft: 2, unlimited: true } });
            return route.continue();
        });
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { PhotoGrader } = await import("/client/src/components/grade/PhotoGrader.tsx");
            await import("/client/src/styles/tokens.css"); await import("/client/src/styles/base.css");
            createRoot(document.getElementById("root")).render(React.createElement(PhotoGrader, { active: true }));
        });
        await page.getByRole("button", { name: "My grades" }).click();
        await page.getByText("Wartortle", { exact: true }).click();
        const opener = page.getByRole("button", { name: /See 3 photos/ }), value = page.getByRole("button", { name: "Check today’s value" });
        await value.waitFor();
        await page.waitForTimeout(200);
        assert.deepEqual([prices, asked], [[], []], "opening an old grade asks for no price and no large photo");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "overflow " + width);
        if (shots) await page.screenshot({ path: `${shots}/grade-${width}.png` });
        await opener.click();
        const viewer = page.getByRole("dialog"), side = name => viewer.getByRole("button", { name, exact: true });
        await viewer.getByRole("img", { name: "Front" }).waitFor();
        await side("Back").click();
        const back = viewer.getByRole("img", { name: "Back" });
        await back.waitFor();
        const whole = await back.boundingBox();
        assert.ok(whole.x >= 0 && whole.x + whole.width <= width && whole.height > 500, "the whole photo is in view");
        for (const box of await viewer.getByRole("button").evaluateAll(list => list.map(node => node.getBoundingClientRect().height))) assert.ok(box >= 44, `${box} px tall`);
        if (shots) await page.screenshot({ path: `${shots}/photo-${width}.png` });
        await side("Zoom in").click();
        assert.ok((await back.boundingBox()).width > whole.width * 2.4);
        await side("Show the whole photo").click();
        await page.keyboard.press("ArrowRight");
        await viewer.getByRole("img", { name: "Close-up" }).waitFor();
        // Android's Back closes the photo and leaves the grade open.
        assert.equal(await page.evaluate(() => window.__pokescoutBack()), true);
        await viewer.waitFor({ state: "hidden" });
        assert.ok(await opener.evaluate(node => node === document.activeElement));
        await value.click();
        await page.getByText("Prices are out.").waitFor();
        assert.ok(prices.length > 0);
        assert.deepEqual(errors, []);
        await page.close();
    }
});
