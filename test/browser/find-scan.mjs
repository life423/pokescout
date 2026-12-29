import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

test("Find keeps the search explicit when the scanner expands, fails or offers multiple printings", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu"] });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });
    page.setDefaultTimeout(6500);
    const asked = [], errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const card = { name: "Charizard", number: "4/102", set: "Base Set", finish: "holo", edition: "unlimited", firstEdition: false, catalogId: "base1-4", image: null };
    let options = [], otherSet = false;
    const historyWrites = [];
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (/^\/favorites\/[\w-]+\.png$/.test(url.pathname)) return route.fulfill({ path: "client/public" + url.pathname });
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<main id="root"></main>' });
        if (url.pathname === "/api/value/scan") return route.fulfill({ json: { id: "scan", reading: card, options, otherSet } });
        if (url.pathname === "/api/history") {
            if (route.request().method() !== "GET") historyWrites.push(route.request().method());
            return route.fulfill({ json: { entries: [{ id: "00000000-0000-4000-8000-000000000001", kind: "find",
                name: "Gengar", detail: "Fossil · 5/62", at: new Date().toISOString(), imageUrl: null,
                result: { kind: "find", bestCents: 5000, copies: 2 } }] } });
        }
        if (url.pathname === "/api/card-search/interpret") {
            asked.push(route.request().postDataJSON());
            return route.fulfill({ status: 503, json: { error: "Offline fixture" } });
        }
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: true, isAdmin: false, searches: null, available: true,
            account: { email: "tester@example.com", name: "Tester", picture: null } } });
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { App } = await import("/client/src/App.tsx");
        createRoot(document.getElementById("root")).render(React.createElement(App));
    });
    const scan = page.getByRole("button", { name: /^Scan a card/ });
    const submitSelector = "form:has(#card-name) button[type=submit]";
    const find = page.locator(submitSelector);
    const camera = page.getByRole("button", { name: "Camera", exact: true });
    const checkBorder = async () => assert.ok(await page.locator("#card-name").evaluate(field => {
        const box = field.closest("form").firstElementChild;
        const accent = getComputedStyle(box, "::after");
        return accent.height === getComputedStyle(box).borderBottomWidth && accent.bottom === "-" + accent.height;
    }), "the foil line fits exactly on the border");
    await scan.waitFor();
    await checkBorder();
    for (const width of [320, 768, 1366, 390]) {
        if (width === 390) {
            await page.getByRole("navigation", { name: "Tools and account" }).waitFor();
            // Check the resize itself, before the phone dock replaces the desktop header.
            await page.evaluate(() => {
                function measure() {
                    if (innerWidth !== 390) return;
                    removeEventListener("resize", measure);
                    window.phoneResizeWidth = document.documentElement.scrollWidth;
                }
                addEventListener("resize", measure);
            });
        }
        await page.setViewportSize({ width, height: 844 });
        if (width === 390) {
            const measured = await page.waitForFunction(() => window.phoneResizeWidth);
            assert.equal(await measured.jsonValue(), width, "desktop header fits during phone resize");
            await page.locator("[data-dock-shell]").getByRole("navigation", { name: "Workspace" }).waitFor();
        }
        // A resize can reflow the form between two Playwright calls. Read both
        // controls in the same layout, keeping the touch and overlap checks.
        const { height, top, bottom } = await scan.evaluate((button, selector) => {
            const submits = document.querySelectorAll(selector);
            if (submits.length !== 1 || !submits[0].getClientRects().length) throw Error("Expected one visible Find button");
            const box = button.getBoundingClientRect();
            return { height: box.height, top: box.top, bottom: submits[0].getBoundingClientRect().bottom };
        }, submitSelector);
        assert.ok(height >= 44 && top >= bottom, `${width}px: scan height ${height}, top ${top}, submit bottom ${bottom}`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: process.env.POKESCOUT_SHOTS + "/find-" + width + ".png" });
    }
    const label = await scan.boundingBox(), end = await camera.boundingBox();
    assert.ok(end.x - label.x - label.width > 44);
    await page.touchscreen.tap((label.x + label.width + end.x) / 2, label.y + label.height / 2);
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.ok(await camera.isVisible());
    const minimize = page.getByRole("button", { name: "Minimize Scan" });
    const dialog = page.getByRole("dialog");
    for (const action of [() => camera.tap(), () => scan.press("Enter"), () => scan.tap({ position: { x: 12, y: 22 } })]) {
        await action();
        await dialog.waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        await minimize.tap();
        await camera.waitFor();
    }
    await scan.tap();
    await dialog.waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await minimize.waitFor();
    await page.waitForFunction(() => document.activeElement?.matches("button:focus-visible") && document.activeElement.querySelector("strong"));
    assert.equal(await scan.evaluate(el => getComputedStyle(el).outlineStyle), "none");
    assert.equal(await scan.locator("strong").evaluate(el => getComputedStyle(el).textDecorationLine), "underline");
    await checkBorder();
    for (const width of [320, 768, 1366, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await page.waitForFunction(() => {
            const frame = document.querySelector("#card-name").closest("form").firstElementChild.getBoundingClientRect();
            const bar = document.querySelector("[aria-label=\"Minimize Scan\"]").parentElement.getBoundingClientRect();
            return bar.top >= frame.bottom + 8 && Math.abs(bar.left - frame.left) <= 1 && Math.abs(frame.right - bar.right) <= 1;
        });
    }
    if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: process.env.POKESCOUT_SHOTS + "/expanded.png" });
    await minimize.tap();
    await camera.waitFor();
    const photo = { name: "card.png", mimeType: "image/png", buffer: await readFile("client/public/favorites/base1-4.png") };
    const input = page.locator("form:has(#card-name) input[capture]");
    await input.setInputFiles(photo);
    await page.getByText(/No match found/).waitFor();
    assert.equal(await page.locator("#card-name").inputValue(), "Charizard 4/102 Base Set");
    assert.equal(asked.length, 0);
    options = [card];
    await input.setInputFiles(photo);
    await page.waitForFunction(() => document.querySelector("#card-name").value.includes("Charizard Base Set 4/102"));
    assert.equal(asked.length, 0);
    await minimize.waitFor();
    for (const width of [320, 390, 432]) {
        await page.setViewportSize({ width, height: 844 });
        // The fallback font can wrap the filters at 320px. Measure the whole
        // row in one layout after the resize and the app fonts have settled.
        await page.evaluate(async () => {
            await document.fonts.ready;
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        });
        if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: process.env.POKESCOUT_SHOTS + "/matched-" + width + ".png" });
        const { title, submit, filters } = await find.evaluate(button => ({
            title: button.form.querySelector("#card-name").getBoundingClientRect().toJSON(),
            submit: button.getBoundingClientRect().toJSON(),
            filters: Object.fromEntries([...button.form.querySelectorAll("button[data-kind] span")]
                .map(span => [span.textContent.trim(), span.getBoundingClientRect().toJSON()])),
        }));
        assert.ok(title.y + title.height <= submit.y && title.x + title.width > submit.x, "card spans the field above Find");
        for (const name of ["any condition", "any price"]) {
            const filter = filters[name];
            assert.ok(filter, name + " visible at " + width);
            assert.ok(Math.abs(filter.y + filter.height / 2 - submit.y - submit.height / 2) < 2, name + " aligns with Find at " + width);
        }
    }
    await page.getByRole("button", { name: "New search" }).tap();
    options = [card, { ...card, firstEdition: true, edition: "first-edition" }];
    await input.setInputFiles(photo);
    await page.getByRole("button", { name: /Charizard.*1st Edition/ }).tap();
    assert.match(await page.locator("#card-name").inputValue(), /Charizard/);
    assert.equal(asked.length, 0);
    await Promise.all([page.waitForResponse("**/api/card-search/interpret"), find.tap()]);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].overrides.edition, "first-edition");
    assert.equal(asked[0].overrides.number, "4/102");
    await page.getByText(/Offline fixture/).first().waitFor();
    otherSet = true;
    options = [{ ...card, name: "Rosa's Encouragement", number: "123/088", set: "Perfect Order", catalogId: "rosa" }];
    await input.setInputFiles(photo);
    const rosa = page.getByRole("button", { name: /Rosa's Encouragement/ });
    await rosa.waitFor();
    await page.getByText("Gengar", { exact: true }).first().waitFor();
    assert.deepEqual(historyWrites, []);
    assert.doesNotMatch(await page.locator("form:has(#card-name)").innerText(), /Charizard|4\/102|Base Set/);
    if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: process.env.POKESCOUT_SHOTS + "/fresh.png" });
    assert.equal(await page.locator("#card-name").inputValue(), "");
    assert.equal(await page.getByText(/Offline fixture/).count(), 0);
    assert.equal(asked.length, 1);
    await rosa.tap();
    assert.match(await page.locator("#card-name").inputValue(), /Rosa/);
    await Promise.all([page.waitForResponse("**/api/card-search/interpret"), find.tap()]);
    assert.equal(asked[1].overrides.number, "123/088");
    assert.doesNotMatch(JSON.stringify(asked[1]), /Charizard|Base Set|first-edition/);
    assert.deepEqual(errors, []);
});
