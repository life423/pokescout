import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// A scanned Base Set card: no condition call on the page, and its editions are a menu with the photo's pick first.
test("Value scan shows no condition and lets the edition be switched", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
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
    const page = await browser.newPage({ hasTouch: true, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(7000);
    await page.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main style="max-width:1080px;margin:auto;padding:16px"></main>' });
        if (url.pathname === "/api/value/scan") return route.fulfill({ json: scan });
        if (url.pathname === "/api/value/find") return route.fulfill({ json: { input: "charizard base set nm", options: [option("Base Set")], target: { kind: "raw", condition: "NM" }, notes: [], truncated: false } });
        const printing = id => ({ catalogId: id, name: "Charizard", set: id === "pkmnprices-2" ? "Base Set (Shadowless)" : "Base Set", number: "4/102", finish: "holo" });
        if (url.pathname === "/api/value/prices") return route.fulfill({ json: { printing: printing(url.searchParams.get("catalogId")), tcgplayer: [{ condition: "NM", price: 410 }] } });
        if (url.pathname === "/api/value") {
            const body = JSON.parse(route.request().postData());
            valued.push(body);
            const answer = { printing: printing(body.catalogId), tcgplayer: [{ condition: "NM", price: 410 }], target: body.target, sales, salesCoverage: { sampled: 40, complete: true },
                anyConditionSaleIds: [], mix: { NM: 1 }, estimate: { price: 455, salesUsed: 8, inCondition: 8, windowDays: 30 }, checkedAt: "2026-12-21T00:00:00Z" };
            return route.fulfill({ contentType: "application/x-ndjson", body: JSON.stringify({ value: answer }) + "\n" });
        }
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { days: [] } });
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { ValueLookup } = await import("/client/src/components/ValueLookup.tsx");
        createRoot(document.querySelector("main")).render(React.createElement(ValueLookup));
    });
    await page.locator('input[type="file"]').first().setInputFiles({ name: "card.jpg", mimeType: "image/jpeg", buffer: card() });

    const editions = page.getByRole("group", { name: "Edition", exact: true });
    await editions.waitFor();
    assert.deepEqual(await editions.getByRole("button").allInnerTexts(), ["Unlimited", "Shadowless", "1st Edition"]);
    assert.equal(await editions.getByRole("button", { name: "Shadowless" }).getAttribute("aria-pressed"), "true");
    await page.getByText(/Picked from your photo/).waitFor();
    // The page makes no condition call from the scan photo, and the value opens on every condition.
    assert.equal(await page.getByText(/Looks (?:NM|LP|MP|HP|DMG)|from photo ·/i).count(), 0);
    await page.waitForFunction(() => document.body.innerText.includes("Shadowless · 4/102"));
    assert.equal(valued[0].catalogId, "pkmnprices-2");
    assert.notEqual(valued[0].target.kind === "raw" && valued[0].target.condition !== "any", true);

    const audit = async phase => {
        for (const width of [360, 390, 820, 1440, 2560]) {
            await page.setViewportSize({ width, height: 900 });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), phase + width);
            if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: "output/scan-editions-" + phase + "-" + width + ".png", fullPage: true });
        }
    };
    await audit("photo-pick");

    await editions.getByRole("button", { name: "Unlimited" }).tap();
    assert.equal(await editions.getByRole("button", { name: "Unlimited" }).getAttribute("aria-pressed"), "true");
    assert.equal(await page.getByText(/Picked from your photo/).count(), 0);
    await page.waitForFunction(() => document.body.innerText.includes("Base Set · Unlimited · 4/102"));
    await editions.getByRole("button", { name: "1st Edition" }).tap();
    await page.waitForFunction(() => document.body.innerText.includes("1st Edition · 4/102"));
    assert.deepEqual(valued.map(body => [body.catalogId, body.firstEdition]), [["pkmnprices-2", false], ["pkmnprices-1", false], ["pkmnprices-2", true]]);
    await audit("switched");

    // A typed card opens on the condition typed. The condition buttons already say so, so there is no row repeating it.
    await page.getByRole("textbox", { name: "Card", exact: true }).fill("charizard base set nm");
    await page.getByRole("textbox", { name: "Card", exact: true }).press("Enter");
    await page.getByRole("button", { name: "Near Mint", exact: true, pressed: true }).waitFor();
    // The button is pressed a moment before the lookup is sent.
    for (let tries = 0; valued.length < 4 && tries < 40; tries++) await page.waitForTimeout(50);
    assert.deepEqual(valued.at(-1).target, { kind: "raw", condition: "NM" });
    assert.equal(await page.getByText(/You typed|From your scan/).count(), 0);
    await audit("typed");
    assert.deepEqual(errors, []);
});

/** A small plain JPEG: the photo only has to open. */
function card() {
    return Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");
}
