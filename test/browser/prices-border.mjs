import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

for (const width of [390, 820, 1280]) test("Prices pending edge at " + width, async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu"] });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const option = (set, firstEdition = false) => ({ catalogId: set.includes("Shadowless") ? "pkmnprices-2" : "pkmnprices-1", name: "Charizard", number: "4/102", set,
        finish: "holo", firstEdition, edition: firstEdition ? "first-edition" : set.includes("Shadowless") ? "shadowless" : null, image: null });
    const scan = { id: "scan-1", target: null,
        reading: { name: "Charizard", number: "4/102", set: "Base Set", finish: "holo", firstEdition: false, shadowless: true, slab: null, condition: null },
        options: [option("Base Set (Shadowless)"), option("Base Set"), option("Base Set (Shadowless)", true)] };
    const sales = Array.from({ length: 8 }, (_, i) => ({ id: String(i), counted: true, condition: "NM", title: "Charizard 4/102 Base Set Holo",
        price: 460 - i, soldOn: "2026-12-" + (20 - i), url: "https://example.invalid/item/" + i }));
    const valued = [];
    const page = await browser.newPage({ viewport: { width, height: 840 }, hasTouch: width < 1000 });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(7000);
    let hold = "", gate, release, fail = false;
    function delay(path) { hold = path; gate = new Promise(resolve => { release = resolve; }); }
    await page.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main style="max-width:1080px;margin:auto;padding:16px"></main>' });
        if (url.pathname === hold) await gate;
        if (fail && url.pathname === "/api/value/find") return route.fulfill({ status: 400, json: { error: "Try again" } });
        if (url.pathname === "/api/value/scan") return route.fulfill({ json: scan });
        if (url.pathname === "/api/value/find") return route.fulfill({ json: { input: "charizard base set nm", options: [option("Base Set")], target: { kind: "raw", condition: "NM" }, notes: [], truncated: false } });
        const printing = id => ({ catalogId: id, name: "Charizard", set: id === "pkmnprices-2" ? "Base Set (Shadowless)" : "Base Set", number: "4/102", finish: "holo" });
        if (url.pathname === "/api/value/prices") return route.fulfill({ json: { printing: printing(url.searchParams.get("catalogId")), tcgplayer: [{ condition: "NM", price: 410 }] } });
        if (url.pathname === "/api/value") {
            const body = JSON.parse(route.request().postData());
            valued.push(body);
            const answer = { printing: printing(body.catalogId), tcgplayer: [{ condition: "NM", price: 410 }], target: body.target, sales, salesCoverage: { sampled: 40, complete: true },
                otherSaleIds: [], mix: { NM: 1 }, estimate: { price: 455, salesUsed: 8, inCondition: 8, windowDays: 30 }, checkedAt: "2026-12-21T00:00:00Z" };
            return route.fulfill({ contentType: "application/x-ndjson", body: JSON.stringify({ value: answer }) + "\n" });
        }
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { days: [] } });
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { ValueLookup } = await import("/client/src/components/value/ValueLookup.tsx");
        window.root = createRoot(document.querySelector("main")); window.root.render(React.createElement(ValueLookup));
    });

    const box = page.locator('form[data-section="value"] > :first-child');
    const field = box.locator("textarea");
    async function search() {
        await field.fill("Charizard Base Set");
        await field.press("Enter");
    }
    async function edge(moving) {
        await page.waitForFunction(expected => {
            const el = document.querySelector('form[data-section="value"] > :first-child');
            return el && (getComputedStyle(el).animationName !== "none") === expected;
        }, moving, { timeout: 3500 });
    }
    await box.waitFor();
    await edge(false);
    delay("/api/value/find");
    await search();
    await edge(true);
    await page.getByRole("status").first().waitFor();
    const first = await box.boundingBox();
    const angle = () => box.evaluate(el => getComputedStyle(el).getPropertyValue("--orbit-angle"));
    const start = await angle();
    if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: path.join(process.env.POKESCOUT_SHOTS, "prices-edge-" + width + ".png") });
    await page.waitForFunction(previous => {
        const el = document.querySelector('form[data-section="value"] > :first-child');
        return el && getComputedStyle(el).getPropertyValue("--orbit-angle") !== previous;
    }, start, { timeout: 3500 });
    assert.notEqual(await angle(), start);
    assert.deepEqual(await box.boundingBox(), first);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await edge(false);
    assert.equal(await box.evaluate(el => getComputedStyle(el, "::before").opacity), "1");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    fail = true;
    release();
    await page.getByRole("alert").waitFor();
    await edge(false);
    fail = false;
    delay("/api/value");
    await page.getByRole("button", { name: "Try again" }).click();
    await page.locator('section[aria-label="Card value"][aria-busy="true"]').waitFor();
    await edge(true);
    release();
    await page.locator('section[aria-label="Card value"][aria-busy="false"]').waitFor();
    await edge(false);
    if (width === 1280) {
        const conditions = page.getByRole("group", { name: "Condition", exact: true });
        await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/value")),
            conditions.getByRole("button", { name: /lightly played/i }).click()]);
        await edge(false);
        const count = valued.length;
        await conditions.getByRole("button", { name: /near mint/i }).click();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await edge(false);
        assert.equal(valued.length, count);
    }
    {
        const scanPhoto = () => page.locator('input[type=file]').first().setInputFiles({ name: "card.jpg", mimeType: "image/jpeg", buffer: card() });
        delay("/api/value/scan");
        await scanPhoto();
        await page.getByText("Reading the card…").waitFor();
        await edge(true);
        release();
        await page.getByRole("button", { name: "Change edition" }).waitFor();
        await edge(false);
        await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/value/scan")), scanPhoto()]);
        await edge(false);
    }
    delay("/api/value/find");
    await search();
    await edge(true);
    await page.goBack();
    await edge(false);
    release();
    await search();
    await page.locator('section[aria-label="Card value"][aria-busy="false"]').waitFor();
    await edge(false);
    delay("/api/value/find");
    await search();
    await edge(true);
    await page.evaluate(() => window.root.unmount());
    release();
    assert.equal(await box.count(), 0);
    assert.deepEqual(errors, []);
});

function card() {
    return Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");
}
