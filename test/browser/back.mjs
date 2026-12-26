import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";
import { PHOTO_GRADES_SHOWN } from "../../shared/photo-grades.ts";
const WHY = PHOTO_GRADES_SHOWN ? "Why this grade" : "Why this condition";

const saved = { id: "one", title: null, card: { name: "Poliwag", number: "59/102", set: "Base Set" }, status: "graded", psa: 5, cgc: 5.5, condition: "MP",
    gradedAt: "2026-12-23T18:00:00Z", thumbnailUrl: null };

test("Back closes what's open, then goes back a page, and photos taken for a grade are kept", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const errors = [];
    let archived = false;
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
        if (url.pathname === "/api/my-grades") return route.fulfill({ json: [{ ...saved, ...(archived && { archived: true }) }] });
        if (url.pathname === "/api/history" && route.request().method() === "PATCH") { archived = route.request().postDataJSON().put === "archived"; return route.fulfill({ json: { ok: true } }); }
        if (url.pathname === "/api/my-grades/one") return route.fulfill({ json: { ...saved, confidence: "medium", areas: [], summary: "Edge wear.", costUsd: null } });
        if (url.pathname.startsWith("/api/value") || url.pathname.startsWith("/api/movers")) return route.fulfill({ status: 503, json: { error: "Not in this test." } });
        if (url.pathname === "/api/card-search/suggest") return route.fulfill({ json: { suggestions: [{ kind: "card", name: "Charizard", value: "Charizard", detail: "Base Set · 4/102", images: [] }] } });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: true, isAdmin: true, searches: null, available: true, costUsd: 0,
            account: { email: "tester@example.com", name: "Tester", picture: null }, gradesLeft: 2, unlimited: true } });
        return route.continue();
    });
    const start = async () => {
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { App } = await import("/client/src/App.tsx");
            createRoot(document.getElementById("root")).render(React.createElement(App));
        });
    };
    await start();
    const tabs = page.getByRole("navigation", { name: "Workspace" }), tab = name => tabs.getByRole("button", { name });
    // Movers has no tab on a phone: Value's stays lit, so its own headline says it is showing.
    const moversTitle = page.getByRole("heading", { level: 1, name: /^Biggest (gainers|losers)/ });
    const on = async name => { await tabs.locator('[aria-current="page"]', { hasText: name === "Movers" ? "Value" : name }).waitFor(); await moversTitle.waitFor({ state: name === "Movers" ? "visible" : "detached" }); };
    const openMovers = async () => { await page.getByRole("button", { name: /^(open |close )?menu$/i }).click(); await page.getByRole("button", { name: "Movers", exact: true }).click(); await on("Movers"); };
    // What MainActivity.java asks on the phone's Back button.
    const back = async () => { const answer = await page.evaluate(() => window.__pokescoutBack()); await page.waitForTimeout(150); return answer; };

    await on("Find");
    assert.equal(await back(), false, "the first page has nothing behind it, so the app goes to the background");
    await tab("Value").click(); await on("Value");
    await openMovers();
    assert.equal(await back(), true); await on("Value");
    await page.goBack(); await on("Find");
    assert.equal(await back(), false);
    await page.goForward(); await on("Value");

    // Filters left open on Find close on Back there, and never catch a Back meant for another page.
    await tab("Find").click(); await on("Find");
    const filter = page.locator('[aria-controls="search-option-panel"]').first();
    await filter.click(); assert.equal(await filter.getAttribute("aria-expanded"), "true");
    await openMovers();
    assert.equal(await back(), true); await on("Find");
    assert.equal(await filter.getAttribute("aria-expanded"), "true");
    assert.equal(await back(), true); await on("Find");
    assert.equal(await filter.getAttribute("aria-expanded"), "false");
    assert.equal(await back(), true); await on("Value");

    // The details "Add a detail" brings in close on Back too, after any choices opened from them.
    await tab("Find").click(); await on("Find");
    await page.getByRole("button", { name: "Add a detail" }).click();
    const edition = page.getByRole("button", { name: "any edition", exact: true });
    await edition.click();
    assert.equal(await back(), true); await on("Find");
    assert.equal(await edition.getAttribute("aria-expanded"), "false");
    assert.equal(await back(), true); await on("Find");
    assert.equal(await edition.count(), 0);
    await page.getByRole("button", { name: "Add a detail" }).waitFor();
    // It puts away the cards offered while someone types, which stand where the details go.
    await page.locator("#card-name").fill("charizar");
    const offered = page.getByText("Base Set · 4/102");
    await offered.waitFor();
    await page.getByRole("button", { name: "Add a detail" }).tap();
    await edition.waitFor();
    assert.equal(await offered.count(), 0);
    await page.getByRole("button", { name: "Hide details" }).tap();
    await page.locator("#card-name").fill("");
    assert.equal(await back(), true); await on("Value");

    // The menu closes first and the page behind it stays; Account is a page of its own, one step back from there.
    await page.getByRole("button", { name: /^(open |close )?menu$/i }).click();
    assert.equal(await back(), true);
    assert.equal(await page.getByRole("button", { name: /^(open |close )?menu$/i }).getAttribute("aria-expanded"), "false");
    await page.getByRole("button", { name: /^(open |close )?menu$/i }).click();
    await page.getByText("Account", { exact: true }).first().click();
    await page.getByRole("heading", { name: "Account" }).waitFor();
    assert.equal(await back(), true); await on("Value");

    // Photos taken for a grade survive another page and My grades.
    await tab("Grade").click(); await on("Grade");
    const photo = await page.evaluate(() => { const canvas = document.createElement("canvas"); canvas.width = 600; canvas.height = 840;
        const ctx = canvas.getContext("2d"); ctx.fillStyle = "#ddd"; ctx.fillRect(0, 0, 600, 840); ctx.fillStyle = "#333"; for (let y = 40; y < 800; y += 40) ctx.fillRect(40, y, 520, 15);
        return canvas.toDataURL("image/jpeg").split(",")[1]; });
    await page.locator("input[type=file][multiple]").setInputFiles({ name: "front.jpg", mimeType: "image/jpeg", buffer: Buffer.from(photo, "base64") });
    const taken = page.locator('main img[src^="data:image"]');
    await taken.first().waitFor();
    const count = await taken.count();
    await openMovers();
    assert.equal(await taken.first().isVisible(), false);
    assert.equal(await back(), true); await on("Grade");
    assert.equal(await taken.count(), count); assert.equal(await taken.first().isVisible(), true, "the photo is still there");
    await page.getByRole("button", { name: "My grades" }).click();
    const more = page.getByRole("button", { name: /^More for/ });
    await more.click(); await page.getByRole("menu").waitFor();
    assert.equal(await back(), true);
    await page.getByRole("menu").waitFor({ state: "detached" });
    assert.equal(await more.isVisible(), true, "only the menu closed");
    await more.click(); await page.getByRole("menuitem", { name: "Rename" }).click();
    const name = page.getByLabel("New name");
    await name.waitFor();
    assert.equal(await back(), true);
    await name.waitFor({ state: "detached" });
    assert.equal(await more.isVisible(), true, "only the rename was cancelled");
    await page.getByRole("button", { name: "Select", exact: true }).click();
    assert.equal(await back(), true);
    await page.getByRole("button", { name: "Select", exact: true }).waitFor();
    await page.getByRole("button", { name: /Poliwag/ }).first().click();
    await page.getByText(WHY, { exact: true }).waitFor();
    assert.equal(await back(), true);
    await page.getByRole("button", { name: /Poliwag/ }).first().waitFor();
    assert.equal(await back(), true);
    await taken.first().waitFor(); await on("Grade");
    // Browser Back steps through My grades and a saved grade the same way.
    await page.getByRole("button", { name: "My grades" }).click();
    await page.getByRole("button", { name: /Poliwag/ }).first().click();
    await page.getByText(WHY, { exact: true }).waitFor();
    await page.goBack();
    await page.getByRole("button", { name: /Poliwag/ }).first().waitFor();
    // The archive is a step of its own between them.
    const put = async name => { await more.click(); await page.getByRole("menuitem", { name }).click(); };
    await put("Archive");
    await page.getByRole("button", { name: "Archived, 1" }).click();
    await page.getByRole("button", { name: /^Poliwag/ }).click();
    await page.getByText(WHY, { exact: true }).waitFor();
    await page.goBack();
    await page.getByRole("heading", { name: "Archived" }).waitFor();
    await page.getByRole("button", { name: /^Poliwag/ }).waitFor();
    await page.goBack();
    await page.getByRole("heading", { name: "My grades" }).waitFor();
    await page.getByRole("button", { name: "Archived, 1" }).click();
    await put("Put back");
    await page.getByText("Nothing archived.").waitFor();
    await page.goBack();
    await page.getByRole("button", { name: /^Poliwag/ }).waitFor();
    await page.goBack();
    await taken.first().waitFor(); await on("Grade");
    assert.equal(await back(), true); await on("Value");

    // A refresh with a saved grade open returns to the list, and starting over there leaves nothing extra to go back through.
    await tab("Grade").click(); await on("Grade");
    await page.getByRole("button", { name: "My grades" }).click();
    await page.getByRole("button", { name: /Poliwag/ }).first().click();
    await page.getByText(WHY, { exact: true }).waitFor();
    await start(); await on("Grade");
    await page.getByRole("button", { name: /Poliwag/ }).first().waitFor();
    await page.waitForFunction(() => history.state.gradeView === "history");
    await page.getByRole("button", { name: /Poliwag/ }).first().click();
    await page.getByRole("button", { name: "Grade another card" }).click();
    await page.getByRole("button", { name: "My grades" }).waitFor();
    await page.waitForFunction(() => !history.state.gradeView);
    await page.goBack(); await on("Value");

    // Leaving My grades for another page and tapping Grade again starts at the photos, so starting over never leaves Grade.
    await tab("Grade").click(); await on("Grade");
    await page.getByRole("button", { name: "My grades" }).click();
    await page.getByRole("button", { name: /Poliwag/ }).first().waitFor();
    await tab("Value").click(); await on("Value");
    await tab("Grade").click(); await on("Grade");
    await page.getByRole("button", { name: "My grades" }).click();
    await page.getByRole("button", { name: /Poliwag/ }).first().click();
    await page.getByRole("button", { name: "Grade another card" }).click();
    await page.getByRole("button", { name: "My grades" }).waitFor();
    await page.waitForFunction(() => !history.state.gradeView);
    await on("Grade");
    await page.goBack(); await on("Value");

    // A refresh stays on the page, with the same way back.
    await start(); await on("Value");
    assert.equal(await back(), true);
    assert.deepEqual(errors, []);
});

test("Back closes a listing's details, unless its page is in the background", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        return url.pathname === "/" ? route.fulfill({ contentType: "text/html", body: '<main id="root"></main>' }) : route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot, SearchListingCard } = await import("/test/browser/raw-fixture.jsx");
        const listing = { id: "v1|123456789012|0", title: "Raichu 14/102", price: 19.99, total: 19.99, shipping: 0, condition: "Ungraded", images: [], reasons: [], match: "candidate" };
        createRoot(document.getElementById("root")).render(React.createElement(SearchListingCard, { listing, onShowListing() {} }));
    });
    const card = page.locator("article"), back = () => page.evaluate(() => window.__pokescoutBack());
    const expanded = async value => { await page.locator(`article[data-expanded="${value}"]`).waitFor({ state: "attached" }); };
    await card.getByRole("button", { name: /View listing details/ }).click();
    await expanded(true);
    await page.evaluate(() => { document.getElementById("root").hidden = true; });
    assert.equal(await back(), false);
    await expanded(true);
    await page.evaluate(() => { document.getElementById("root").hidden = false; });
    assert.equal(await back(), true);
    await expanded(false);
    assert.equal(await back(), false);
});

test("Back from a saved grade returns to the same place in My grades, and its form fits the largest text", async t => {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0], page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const grades = Array.from({ length: 30 }, (_, index) => ({ ...saved, id: `g${index}`, card: { ...saved.card, name: index % 2 ? "Poliwag" : "Growlithe", number: `${index}/102` } }));
    let slow;
    await page.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
        if (url.pathname === "/api/my-grades") { await slow; return route.fulfill({ json: grades }).catch(() => {}); }
        if (url.pathname.startsWith("/api/my-grades/")) return route.fulfill({ json: { ...saved, confidence: "medium", areas: [], summary: "Edge wear.", costUsd: null, savedToGrades: true, savedForTraining: true } });
        if (url.pathname.startsWith("/api/value")) return route.fulfill({ status: 503, json: { error: "Not in this test." } });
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
    const search = page.getByRole("textbox", { name: "Search my grades" }), rows = page.getByRole("button", { name: /^(?!More|Archive|Delete).*Poliwag/ });
    await search.fill("poliwag"); await search.press("Enter");
    await page.getByRole("button", { name: /Growlithe/ }).first().waitFor({ state: "detached" });
    await rows.last().scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => scrollY);
    assert.ok(before > 200, `scrolled to ${before}`);
    await rows.last().click();
    await page.getByText(WHY, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => scrollY), 0, "the grade opens at its top");
    // The list is there at once, however long the newest one takes.
    let arrive; slow = new Promise(resolve => { arrive = resolve; });
    await page.goBack();
    await rows.last().waitFor({ timeout: 1500 });
    assert.equal(await search.inputValue(), "poliwag");
    arrive(); slow = undefined;
    await page.waitForFunction(top => Math.abs(scrollY - top) < 2, before);
    await page.waitForTimeout(300);
    assert.ok(Math.abs(await page.evaluate(() => scrollY) - before) < 2, "it stays there");

    await rows.first().click();
    await page.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
    await page.setViewportSize({ width: 360, height: 780 });
    await page.getByText(PHOTO_GRADES_SHOWN ? "Know the real grade?" : "Know its real condition?").click();
    await page.getByRole("button", { name: "Save correction" }).waitFor();
    assert.deepEqual(await page.evaluate(() => [document.documentElement.scrollWidth, [...document.querySelectorAll("details *")].filter(element => element.getBoundingClientRect().right > innerWidth).length]), [360, 0]);
});
