import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
        createRoot(document.querySelector("main")).render(React.createElement(ValueLookup));
    });
    await page.locator('input[type="file"]').first().setInputFiles({ name: "card.jpg", mimeType: "image/jpeg", buffer: card() });

    const editions = page.getByRole("group", { name: "Which edition?", exact: true });
    const change = page.getByRole("button", { name: "Change edition" });
    await change.waitFor();
    assert.equal(await page.getByAltText("Your photo of the card").count(), 0);
    await page.getByRole("button", { name: "Choose edition from card picture" }).click();
    await editions.waitFor();
    assert.deepEqual(await editions.locator("button[aria-pressed]").evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-label"))), ["1st Edition", "Shadowless", "Unlimited"]);
    assert.equal(await editions.getByRole("button", { name: "Shadowless" }).getAttribute("aria-pressed"), "true");
    await editions.getByRole("button", { name: "Unlimited" }).press("Escape");
    await editions.waitFor({ state: "hidden" });
    assert.equal(await change.evaluate(button => document.activeElement === button), true);
    // The phone opens directly on the estimate and all conditions.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: /All conditions/ }).waitFor();
    await change.tap();
    await page.setViewportSize({ width: 820, height: 1180 });
    await editions.waitFor();
    // The page makes no condition call from the scan photo, and the value opens on every condition.
    assert.equal(await page.getByText(/Looks (?:NM|LP|MP|HP|DMG)|from photo ·/i).count(), 0);
    await page.getByText(/Base Set · 4\/102/).first().waitFor();
    assert.equal(valued[0].catalogId, "pkmnprices-2");
    assert.notEqual(valued[0].target.kind === "raw" && valued[0].target.condition !== "any", true);

    const audit = async phase => {
        for (const width of [360, 390, 820, 1440, 2560]) {
            await page.setViewportSize({ width, height: 900 });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), phase + width);
            if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: "output/scan-editions-" + phase + "-" + width + ".png", fullPage: true });
        }
    };
    const comparison = page.getByRole("region", { name: "TCGplayer prices by condition" });
    await comparison.getByRole("button", { name: "Weighted average $410.00", pressed: true }).waitFor();
    assert.equal(await comparison.getByRole("button").count(), 6);
    await audit("photo-pick");

    await editions.getByRole("button", { name: "Unlimited" }).tap();
    await change.tap();
    assert.equal(await editions.getByRole("button", { name: "Unlimited" }).getAttribute("aria-pressed"), "true");
    assert.equal(await page.getByText(/Picked from your photo/).count(), 0);
    await page.getByText("Unlimited", { exact: true }).first().waitFor();
    await editions.getByRole("button", { name: "1st Edition" }).tap();
    await page.getByText("1st Edition", { exact: true }).first().waitFor();
    await page.waitForFunction(() => document.body.innerText.includes("$451.08"));
    assert.deepEqual(valued.map(body => [body.catalogId, body.firstEdition]), [["pkmnprices-2", false], ["pkmnprices-1", false], ["pkmnprices-2", true]]);
    await audit("switched");
    const condition = page.getByRole("button", { name: /All conditions/ });
    const requested = page.waitForRequest(req => new URL(req.url()).pathname === "/api/value" && req.postDataJSON()?.target?.condition === "LP");
    await page.setViewportSize({ width: 390, height: 844 });
    const graph = page.locator("figure").first();
    const y = () => graph.evaluate(el => el.getBoundingClientRect().top + scrollY);
    // A new edition remounts the chart. Compare settled phone layouts, never the loading placeholder.
    const ready = async () => {
        await page.locator('[aria-label="Card value"][aria-busy="false"]').waitFor();
        await graph.getByRole("slider").waitFor();
        await page.waitForFunction(() => document.body.innerText.includes("$451.08"));
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    };
    await condition.waitFor();
    await ready();
    const before = await y();
    await condition.tap();
    const picker = page.locator('[data-option="condition"]');
    await picker.waitFor();
    if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: "output/scan-condition.png", fullPage: true });
    assert.ok(await y() > before + 100);
    assert.ok(await y() >= await picker.evaluate(el => el.getBoundingClientRect().bottom + scrollY));
    await picker.getByRole("button", { name: /^lightly played$/i }).tap();
    await requested;
    await picker.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Choose edition from card picture" }).tap();
    await editions.getByRole("button", { name: "Unlimited" }).tap();
    await editions.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: /Lightly Played/ }).first().click();
    await picker.getByRole("button", { name: /Any condition/ }).click();
    await condition.waitFor();
    await picker.waitFor({ state: "hidden" });
    await ready();
    const after = await y();
    assert.ok(Math.abs(after - before) < 3, `Chart moved from ${before} to ${after}`);
    await page.setViewportSize({ width: 1440, height: 900 });

    // A typed card opens on the condition typed. The condition buttons already say so, so there is no row repeating it.
    await page.getByRole("textbox", { name: "Card", exact: true }).fill("charizard base set nm");
    const nearMint = page.waitForRequest(req => new URL(req.url()).pathname === "/api/value" && req.postDataJSON()?.target?.condition === "NM");
    await page.getByRole("textbox", { name: "Card", exact: true }).press("Enter");
    await page.getByRole("button", { name: "Near Mint", exact: true, pressed: true }).waitFor();
    // The button is pressed a moment before the lookup is sent.
    assert.deepEqual((await nearMint).postDataJSON().target, { kind: "raw", condition: "NM" });
    assert.equal(await page.getByText(/You typed|From your scan/).count(), 0);
    await audit("typed");
    await comparison.getByRole("button", { name: /^Weighted average/ }).press("Enter");
    await comparison.getByRole("button", { name: /^Weighted average/, pressed: true }).waitFor();
    await comparison.getByRole("button", { name: /^Near Mint/ }).tap();
    await comparison.getByRole("button", { name: /^Near Mint/, pressed: true }).waitFor();
    // The box stops asking what the page below already chose, and a phone gives the title's room to the price.
    const ask = page.getByRole("button", { name: "any edition", exact: true }), title = page.getByRole("heading", { name: /^Check a card's value/ });
    assert.equal(await ask.count(), 0);
    const height = async width => { await page.setViewportSize({ width, height: 900 }); return (await title.boundingBox()).height; };
    assert.ok(await height(1440) > 20);
    assert.equal(await page.locator("header", { has: title }).evaluate(element => { const { width, height } = element.getBoundingClientRect(); return width > 1 && height > 1; }), true);
    await height(390);
    assert.equal(await page.locator("header", { has: title }).evaluate(element => element.getBoundingClientRect().height), 1);
    await page.getByRole("textbox", { name: "Card", exact: true }).fill("charizard base set lp");
    await ask.waitFor();
    assert.deepEqual(errors, []);
});

// The choices show before their pictures: each picture's space is held, and nothing moves when it arrives or when there is none.
test("Check value shows printing choices first and fills in their pictures without moving anything", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0], art = "https://images.pkmnprices.com/cards/a.webp";
    const photo = process.env.POKESCOUT_UI_ART ? await readFile(process.env.POKESCOUT_UI_ART) : '<svg xmlns="http://www.w3.org/2000/svg" width="63" height="88"><rect width="63" height="88" fill="teal"/></svg>';
    const option = (id, set, finish = "holo") => ({ catalogId: id, name: "Charizard", number: "4/102", set, finish, firstEdition: false, edition: null, image: null, photo: "waiting" });
    for (const width of [360, 390, 820, 1440, 2560]) {
        const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: process.env.POKESCOUT_UI_AUDIT === "1" ? 2 : 1, reducedMotion: "reduce" });
        const gaps = [], prices = [];
        page.setDefaultTimeout(7000);
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.href === art) return route.fulfill({ contentType: process.env.POKESCOUT_UI_ART ? "image/webp" : "image/svg+xml", body: photo });
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main style="max-width:1080px;margin:auto;padding:16px"></main>' });
            if (url.pathname === "/api/catalog/photo-gaps") { gaps.push(route.request().postData()); return route.fulfill({ json: {} }); }
            if (url.pathname === "/api/value/prices") { prices.push(url.searchParams.get("photo")); return route.fulfill({ json: { printing: { catalogId: "pkmnprices-1", name: "Charizard", set: "Base Set", number: "4/102", finish: "holo", image: null }, tcgplayer: [{ condition: "NM", price: 410 }] } }); }
            if (url.pathname === "/api/value") return new Promise(() => {});
            return url.pathname.startsWith("/api/") ? route.fulfill({ json: { days: [] } }) : route.continue();
        });
        await page.goto(origin);
        await page.evaluate(async () => {
            // Playwright can't answer a request in parts, so the page's own fetch plays the lines.
            const real = window.fetch;
            window.fetch = (input, init) => String(input).endsWith("/api/value/find") ? Promise.resolve(new Response(new ReadableStream({ start(controller) {
                window.line = value => value ? controller.enqueue(new TextEncoder().encode(JSON.stringify(value) + "\n")) : controller.close();
            } }), { headers: { "Content-Type": "application/x-ndjson" } })) : real(input, init);
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { ValueLookup } = await import("/client/src/components/value/ValueLookup.tsx");
            createRoot(document.querySelector("main")).render(React.createElement(ValueLookup));
        });
        const shot = async name => { if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: `output/late-photos-${name}-${width}.png` }); };
        const search = async (text, options) => {
            await page.evaluate(() => { window.line = undefined; });
            await page.getByRole("textbox", { name: "Card", exact: true }).fill(text);
            await page.getByRole("textbox", { name: "Card", exact: true }).press("Enter");
            await page.waitForFunction(() => window.line);
            await page.evaluate(value => window.line(value), { found: { input: text, options, target: null, notes: [], truncated: false } });
        };
        const boxes = selector => page.locator(selector).evaluateAll(items => items.map(item => { const { x, y, width, height } = item.getBoundingClientRect(); return [x, y, width, height].map(Math.round); }));

        await search("charizard", [option("pkmnprices-1", "Base Set"), option("pkmnprices-2", "Base Set 2"), option("pkmnprices-3", "Legendary Collection")]);
        const choices = page.getByRole("group", { name: "Printings" });
        await choices.waitFor();
        assert.equal(await choices.locator("[data-waiting]").count(), 3);
        assert.deepEqual(gaps, [], "a picture on its way is not a missing one");
        const parts = '[aria-label="Printings"] button, [aria-label="Printings"] button > :first-child, [aria-label="Printings"] strong', before = await boxes(parts);
        await shot("choices-waiting");
        await page.evaluate(url => { window.line({ index: 0, image: url }); window.line({ index: 1, image: null }); window.line({ index: 2, image: url }); window.line(null); }, art);
        await page.waitForFunction(() => { const images = [...document.querySelectorAll('[aria-label="Printings"] img')]; return images.length === 2 && images.every(image => image.complete && image.naturalWidth); });
        assert.deepEqual(await boxes(parts), before, "choices " + width);
        await shot("choices-ready");

        // One card opens straight away, and its picture fills in beside the prices still being read.
        for (const image of [art, null]) {
            await search("charizard base set", [option("pkmnprices-1", "Base Set")]);
            await page.getByRole("heading", { name: "Charizard" }).waitFor();
            await page.getByRole("img", { name: "Loading TCGplayer's prices" }).waitFor();
            const hero = '[aria-label="Card value"] h3, [aria-label="Card value"] h3 + p', held = await boxes(hero);
            await shot("card-waiting");
            await page.evaluate(url => { window.line({ index: 0, image: url }); window.line(null); }, image);
            if (image) await page.waitForFunction(() => document.querySelector('[aria-label="Card value"] img')?.naturalWidth);
            else await page.getByText("No picture yet").waitFor();
            assert.deepEqual(await boxes(hero), held, "card " + width);
            await shot(image ? "card-ready" : "card-none");
        }
        for (let tries = 0; gaps.length < 2 && tries < 40; tries++) await page.waitForTimeout(50);
        assert.match(gaps.join(), /pkmnprices-2.*pkmnprices-1/s, "a card that turns out to have no picture is logged as missing one");
        assert.deepEqual([...new Set(prices)], ["no"], "the prices don't wait for a second look at the picture");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(width));
        await page.close();
    }
});

// A photo can't tell a reprint from its original, and a set it read may have no match: the collector picks, never the page.
test("A scan asks before it opens a card from another set", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const option = (id, set) => ({ catalogId: id, name: "Zekrom", number: "114/114", set, finish: "holo", firstEdition: false, edition: null, image: null });
    const original = option("pkmnprices-1", "Black and White"), reprint = option("pkmnprices-2", "Celebrations: Classic Collection");
    for (const [name, options, otherSet, question] of [["both", [original, reprint], undefined, "Which one is yours? 2 cards match."], ["other-set", [reprint], true, "We couldn’t find it in Black and White. Is it this one?"]])
        for (const width of [360, 390, 820, 1440, 2560]) {
            const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2, reducedMotion: "reduce" }), valued = [];
            page.setDefaultTimeout(7000);
            await page.route("**/*", route => {
                const url = new URL(route.request().url());
                if (url.origin !== new URL(origin).origin) return route.abort();
                if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main style="max-width:1080px;margin:auto;padding:16px"></main>' });
                if (url.pathname === "/api/value/scan") return route.fulfill({ json: { id: "scan-1", target: null, options, ...(otherSet && { otherSet }),
                    reading: { name: "Zekrom", number: "114/114", set: "Black and White", finish: "holo", firstEdition: false, shadowless: null, slab: null, condition: null } } });
                if (url.pathname === "/api/value/prices" || url.pathname === "/api/value") { valued.push(url.searchParams.get("catalogId") ?? JSON.parse(route.request().postData()).catalogId); return new Promise(() => {}); }
                return url.pathname.startsWith("/api/") ? route.fulfill({ json: { days: [] } }) : route.continue();
            });
            await page.goto(origin);
            await page.evaluate(async () => {
                const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
                const { ValueLookup } = await import("/client/src/components/value/ValueLookup.tsx");
                createRoot(document.querySelector("main")).render(React.createElement(ValueLookup));
            });
            await page.locator('input[type="file"]').first().setInputFiles({ name: "card.jpg", mimeType: "image/jpeg", buffer: card() });
            await page.getByText(question, { exact: true }).waitFor();
            assert.deepEqual(valued, [], "nothing opens by itself");
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + width);
            if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/scan-${name}-${width}.png` });
            await page.getByRole("group", { name: "Printings" }).getByRole("button", { name: /Celebrations/ }).click();
            await page.getByRole("heading", { name: "Zekrom" }).waitFor();
            assert.equal(valued[0], "pkmnprices-2");
            await page.close();
        }
});

test("Prices keeps Rosa's scanned details editable and offers matching printings without retyping", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu"] });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ hasTouch: true, reducedMotion: "reduce", viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(7000);
    const errors = [], queries = [], valuations = [];
    page.on("pageerror", error => errors.push(error.message));
    const reading = { name: "Rosa’s Encouragement", number: "123/088", set: null, finish: "holo",
        firstEdition: false, shadowless: null, condition: null, slab: null };
    const option = { catalogId: "pkmnprices-1", name: "Rosa's Encouragement", number: reading.number,
        set: "ME03: Perfect Order", finish: "holo", firstEdition: false, edition: null, image: null };
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main style="max-width:1080px;margin:auto;padding:16px"></main>' });
        if (url.pathname === "/api/value/scan") return route.fulfill({ json: { reading, id: "rosa", target: null, options: [] } });
        if (url.pathname === "/api/value/find") {
            const { input } = route.request().postDataJSON();
            queries.push(input);
            return route.fulfill({ json: { input, options: [option, { ...option, catalogId: "pkmnprices-2", set: "Other set" }], notes: [], target: null, truncated: false } });
        }
        if (url.pathname === "/api/value" || url.pathname === "/api/value/prices") valuations.push(url.pathname);
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { days: [], picks: [], cards: [] } });
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { ValueLookup } = await import("/client/src/components/value/ValueLookup.tsx");
        createRoot(document.querySelector("main")).render(React.createElement(ValueLookup));
    });
    await page.locator('input[type="file"]').first().setInputFiles({ name: "rosa.jpg", mimeType: "image/jpeg", buffer: card() });
    await page.getByText(/No exact match from the photo/).waitFor();
    const query = "Rosa's Encouragement 123/088";
    assert.equal(await page.getByRole("textbox", { name: "Card" }).inputValue(), query);
    const check = page.getByRole("button", { name: /^Check/ });
    for (const width of [320, 820, 1366, 390]) {
        await page.setViewportSize({ width, height: 844 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        assert.ok((await check.boundingBox()).height >= 44);
        assert.ok(await page.getByRole("button", { name: "Scan another card" }).isVisible());
        if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: process.env.POKESCOUT_SHOTS + "/rosa-" + width + ".png" });
    }
    assert.deepEqual(queries, []);
    await check.tap();
    const printings = page.getByRole("group", { name: "Printings" });
    await printings.getByRole("button", { name: /Perfect Order/ }).waitFor();
    assert.equal(await printings.getByRole("button").count(), 2);
    assert.deepEqual(queries, [query]);
    assert.deepEqual(valuations, []);
    assert.deepEqual(errors, []);
});

/** A small plain JPEG: the photo only has to open. */
function card() {
    return Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");
}
