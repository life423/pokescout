import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

const FIRST = "https://assets.tcgdex.net/en/base/base1/14/high.webp", UNLIMITED = "https://images.pkmnprices.com/cards/072b5132f453d89a.webp";
const raichu = { catalogId: "pkmnprices-1", name: "Raichu", set: "Base Set", number: "14/102", year: 1999, finishes: ["holo"], art: { url: FIRST, edition: "first-edition" },
    photos: { "first-edition": [FIRST], unlimited: [UNLIMITED] }, scans: [] };
const gengar = { catalogId: "me3-50", name: "Gengar", set: "Perfect Order", number: "50/88", year: 2026, finishes: ["holo", "reverse-holo", "non-holo"], art: { url: "https://assets.tcgdex.net/en/me/me3/50/low.webp" },
    photos: { unlimited: ["https://assets.tcgdex.net/en/me/me3/50/low.webp"] }, scans: [] };
const pikachu = { ...raichu, catalogId: "base1-58", name: "Pikachu", number: "58/102", finishes: ["non-holo"] };

async function open(t, { width = 390, touch = true, signedOut = false, broken = () => false, plan } = {}) {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = new URL(server.resolvedUrls.local[0]).origin;
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: touch, reducedMotion: "reduce", serviceWorkers: "block" });
    page.setDefaultTimeout(5000);
    const peeks = [], gaps = [], asked = [], runs = [], errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (/tcgdex|pkmnprices/.test(url.hostname)) return broken(url.href) ? route.abort() : route.fulfill({ path: "client/public/favorites/base1-4.png" });
        if (url.origin !== origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="padding:16px 16px 96px"></main>' });
        if (url.pathname.endsWith("/peek")) { peeks.push(url.search); return route.fulfill({ json: { card: { "14/102": raichu, "50/88": gengar, "58/102": { ...pikachu, photos: url.searchParams.has("full") ? raichu.photos : { "first-edition": [FIRST] } } }[url.searchParams.get("number")] ?? null } }); }
        if (url.pathname.endsWith("/photo-gaps")) { gaps.push(...route.request().postDataJSON()); return route.fulfill({ status: 204, body: "" }); }
        if (url.pathname.endsWith("/interpret")) { asked.push(route.request().postDataJSON()); return route.fulfill(plan ? { json: plan } : { status: 503, json: { error: "Offline" } }); }
        if (url.pathname.endsWith("/run")) { runs.push(route.request().postDataJSON()); return route.fulfill({ status: 503, json: { error: "Offline" } }); }
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { zip: "60601" } });
        if (url.pathname === "/favorites/catalog.json") return route.fulfill({ json: [] });
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async signedOut => {
        const { React, createRoot, CardSearch } = await import("/test/browser/raw-fixture.jsx");
        createRoot(document.getElementById("root")).render(React.createElement(CardSearch, { onShippingSettings() {},
            ...(signedOut && { gate: { signedOut: true, onSignInNeeded() {}, onSearchSent() {}, resumeQuery: null, hint: null } }) }));
    }, signedOut);
    const box = page.locator("#card-name"), panel = page.locator("#search-option-panel");
    await box.waitFor();
    return { page, box, panel, peeks, gaps, asked, runs, errors, prompt: name => page.getByRole("button", { name, exact: true }),
        lit: () => page.locator('#card-name').evaluate(field => [...field.previousElementSibling.querySelectorAll("[data-kind]")].map(word => word.textContent)),
        pick: name => panel.getByRole("button", { name, exact: true }).click() };
}

test("words light up as they are typed, and each choice becomes a word in the box", async t => {
    const { page, box, panel, lit, pick, prompt, asked, errors } = await open(t);
    assert.ok((await page.locator("form").boundingBox()).height <= 120, "the empty search takes little room");
    await box.fill("Raichu 14/102 under $90");
    assert.deepEqual(await lit(), ["14/102", "under $90"]);
    assert.equal(await prompt("Set?").count(), 0, "a card with its number isn't asked for a set");
    await prompt("Edition?").click();
    await pick("1st Edition");
    assert.equal(await box.inputValue(), "Raichu 14/102 under $90 1st Edition");
    await pick("Unlimited");
    assert.equal(await box.inputValue(), "Raichu 14/102 under $90 Unlimited", "another choice swaps the word");
    await prompt("Condition?").click();
    await panel.getByRole("button", { name: "PSA", exact: true }).click();
    await pick("8.5");
    await pick("Lower");
    await pick("3");
    assert.equal(await box.inputValue(), "Raichu 14/102 under $90 Unlimited PSA 3");
    await pick("Any condition");
    assert.equal(await box.inputValue(), "Raichu 14/102 under $90 Unlimited");
    // Deleting the word by hand is the same as clearing the choice.
    await box.fill("Raichu 14/102");
    await prompt("Price?").waitFor();
    await prompt("Edition?").waitFor();
    // What was chosen is what is sent, once, as words.
    await prompt("Price?").click();
    await pick("Up to $300");
    await box.press("Enter");
    await page.getByRole("alert").waitFor();
    assert.equal(asked.at(-1).input, "Raichu 14/102 under $300");
    assert.deepEqual([asked.at(-1).defaults.maxPrice, asked.at(-1).overrides.maxPrice], [undefined, undefined]);
    assert.deepEqual(errors, []);
});

test("a tap on a lit word opens its choices without the keyboard, and typing still places the cursor", async t => {
    const { page, box, panel } = await open(t);
    await box.fill("Raichu 14/102 PSA 9");
    await box.evaluate(field => field.blur());
    const word = await page.locator("[data-kind=condition]", { hasText: "PSA 9" }).first().boundingBox();
    await page.touchscreen.tap(word.x + word.width / 2, word.y + word.height / 2);
    await panel.getByRole("button", { name: "9", exact: true }).waitFor();
    assert.equal(await panel.getAttribute("data-option"), "condition");
    assert.notEqual(await page.evaluate(() => document.activeElement.id), "card-name", "no keyboard");
    const start = await box.boundingBox();
    await page.touchscreen.tap(start.x + 12, start.y + 20);
    assert.equal(await page.evaluate(() => document.activeElement.id), "card-name", "the name itself is for typing");
});

test("a card already picked is searched, never asked for again", async t => {
    const pikachu = { catalogId: "pkmnprices-12837", provider: "PKMNPrices", name: "Pikachu", set: "Base Set", number: "058/102", year: 1999, finishes: ["non-holo"], sourceUrl: "" };
    const { page, box, runs } = await open(t, { plan: { input: "Pikachu", source: "ai", year: 1999, requiresReview: true, catalogStatus: "ambiguous", truncated: true, choices: [pikachu], notes: [],
        criteria: { name: "Pikachu", year: 1999, number: "058/102", set: "Base Set", grade: "", finish: "non-holo", condition: "any", grader: "raw", edition: "first-edition", minPrice: null, maxPrice: null } } });
    await box.fill("Pikachu Base Set 058/102 1999 1st Edition Non-holo");
    await box.press("Enter");
    await page.getByText("If this is your card, find deals.").waitFor();
    assert.equal(await page.getByText("Choose a finish above").count(), 0, "the finish is already chosen");
    assert.equal(runs.length, 0);
    await page.locator("form button[type=submit]").click();
    await page.getByRole("alert").waitFor();
    assert.deepEqual(runs.map(run => [run.number, run.edition, run.finish]), [["058/102", "first-edition", "non-holo"]]);
});

test("Any is an answer: it always closes the choices, and each amount says it is the most to pay", async t => {
    const { page, box, panel, prompt, pick } = await open(t);
    await box.fill("Pikachu 58/102");
    await prompt("Price?").click();
    assert.match(await panel.getByRole("button", { name: "Up to $300", exact: true }).innerText(), /up to\s*\$300/i);
    await pick("Any price");
    assert.equal(await prompt("Price?").getAttribute("aria-expanded"), "false");
    await prompt("Price?").click();
    await pick("Up to $300");
    assert.equal(await box.inputValue(), "Pikachu 58/102 under $300");
    await pick("Any price");
    assert.equal(await box.inputValue(), "Pikachu 58/102");
    assert.equal(await page.locator('[aria-controls="search-option-panel"][aria-expanded="true"]').count(), 0);
});

test("values typed in the price fields stay there, even while they are half typed", async t => {
    const { box, page, prompt } = await open(t);
    await box.fill("Raichu under $300");
    await page.locator("form button[data-kind=price]").press("Enter");
    const max = page.locator("#card-max-price"), min = page.locator("#card-min-price");
    assert.equal(await max.inputValue(), "300");
    await min.click();
    await page.keyboard.type("12.5");
    assert.deepEqual([await min.inputValue(), await max.inputValue(), await box.inputValue()], ["12.5", "300", "Raichu"]);
    await prompt("Price $12.5 to $300").waitFor();
});

test("the choices show the real card, only as the edition it is, and record every version without a picture", async t => {
    const { page, box, panel, peeks, gaps, prompt, pick } = await open(t);
    await box.pressSequentially("Raichu 14/102");
    await prompt("Edition?").waitFor();
    assert.ok(peeks.length <= 2, "typing waits for a pause before looking the card up");
    assert.ok(peeks.every(search => !search.includes("full")), "typing never asks for a paid look");
    // A grade before the edition: the card shows the artwork alone, never another edition's stamp.
    await prompt("Condition?").click();
    await panel.getByRole("button", { name: "PSA", exact: true }).click();
    const width = locator => locator.evaluate(img => parseFloat(img.style.width || "100"));
    assert.ok(await width(panel.locator("img").first()) > 200, "a close-up of the artwork");
    await prompt("Edition?").click();
    await panel.getByRole("button", { name: "Shadowless" }).waitFor();
    const tile = name => panel.getByRole("button", { name, exact: true }).locator("img").first();
    assert.equal(await tile("1st Edition").getAttribute("src"), FIRST);
    assert.equal(await tile("Unlimited").getAttribute("src"), UNLIMITED);
    assert.ok(await width(tile("Shadowless")) > 200, "Shadowless has no picture, so it shows the bare edge it shares");
    await page.waitForTimeout(100);
    assert.deepEqual(gaps, [{ where: "search-choices", reason: "no-source", shown: "close-up",
        printing: { catalogId: "pkmnprices-1", name: "Raichu", set: "Base Set", number: "14/102", edition: "shadowless", finish: "holo" } }]);
    assert.ok(peeks.at(-1).includes("full=1"));
    gaps.length = 0;
    await pick("Unlimited");
    await box.fill("Gengar 50/88");
    await prompt("Finish?").click();
    await panel.getByText("Same photo, with the shine added.").waitFor();
    await page.waitForTimeout(100);
    assert.deepEqual(gaps.map(gap => [gap.reason, gap.shown, gap.printing.finish]), [["no-source", "drawn-shine", "holo"], ["no-source", "drawn-shine", "reverse-holo"], ["no-source", "drawn-shine", "non-holo"]]);
});

test("a picture the quick lookup didn't have is never recorded as missing", async t => {
    const { page, box, panel, peeks, gaps, prompt, pick } = await open(t);
    await box.fill("Raichu 14/102");
    await prompt("Edition?").click();
    await pick("Any edition");
    await page.waitForTimeout(100);
    gaps.length = 0;
    // The edition choices are closed but still hold the card, and the quick answer has no Unlimited picture yet.
    await box.fill("Pikachu 58/102");
    await page.waitForTimeout(600);
    assert.ok(peeks.at(-1).includes("Pikachu") && !peeks.at(-1).includes("full"));
    assert.deepEqual(gaps, []);
    await prompt("Condition?").click();
    await page.waitForTimeout(100);
    assert.ok(!peeks.at(-1).includes("full"), "wear shows no card, so it looks no further");
    await prompt("Edition?").click();
    await panel.getByRole("button", { name: "Unlimited", exact: true }).locator("img").first().waitFor();
    await page.waitForTimeout(100);
    assert.deepEqual(gaps.map(gap => [gap.printing.name, gap.printing.edition]), [["Pikachu", "shadowless"]]);
});

test("a picture that won't load leaves an outline of the same size and is recorded apart", async t => {
    const { page, box, panel, gaps, prompt } = await open(t, { broken: url => url === UNLIMITED });
    await box.fill("Raichu 14/102");
    await prompt("Edition?").click();
    const tile = panel.getByRole("button", { name: "Unlimited", exact: true }), before = await tile.boundingBox();
    await page.waitForFunction(() => !document.querySelector('[data-option="edition"] button[aria-label="Unlimited"] img'));
    assert.deepEqual(await tile.boundingBox(), before, "nothing moves");
    await page.waitForTimeout(100);
    assert.deepEqual(gaps.filter(gap => gap.printing.edition === "unlimited").map(gap => [gap.reason, gap.shown]), [["load-failed", "outline"]]);
});

test("signed out, the choices work as outlines and nothing is looked up", async t => {
    const { page, box, panel, peeks, prompt } = await open(t, { signedOut: true, width: 1440, touch: false });
    await box.fill("Raichu Base Set");
    await prompt("Edition?").click();
    await panel.getByRole("button", { name: "Shadowless" }).waitFor();
    await page.waitForTimeout(400);
    assert.equal(await panel.locator("img").count(), 0);
    assert.deepEqual(peeks, []);
});
