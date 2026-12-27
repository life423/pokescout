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

const printing = (id, set, year, number, name = "Charizard") => ({ id, name, set, year, number, image: `https://assets.tcgdex.net/en/x/${id.replace("-", "/")}/low.webp`, exact: name === "Charizard" });
const charizards = [printing("base1-4", "Base Set", 1999, "4/102"), printing("base4-4", "Base Set 2", 2000, "4/130"), printing("base5-4", "Team Rocket", 2000, "4/82", "Dark Charizard"), printing("lc-3", "Legendary Collection", 2002, "3/110"),
    printing("ex-6", "EX Dragon", 2003, "100/97"), printing("ex6-105", "EX FireRed & LeafGreen", 2004, "105/112", "Charizard ex"), printing("pl4-1", "Arceus", 2009, "1/99"), printing("bw7-20", "Boundaries Crossed", 2012, "20/149"),
    printing("xy12-11", "Evolutions", 2016, "11/108"), printing("cel25c-4", "Celebrations: Classic Collection", 2021, "4/102"), printing("sv3-125", "Obsidian Flames", 2023, "125/197", "Charizard ex"), printing("sv3pt5-6", "151", 2023, "6/165", "Charizard ex"), printing("me2-12", "Phantasmal Flames", 2025, "12/94", "Charizard ex")];

async function open(t, { width = 390, touch = true, signedOut = false, broken = () => false, plan, cards = charizards } = {}) {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = new URL(server.resolvedUrls.local[0]).origin;
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: touch, reducedMotion: "reduce", serviceWorkers: "block" });
    page.setDefaultTimeout(5000);
    const setsAsked = [], peeks = [], gaps = [], asked = [], runs = [], errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (/tcgdex|pkmnprices/.test(url.hostname)) return broken(url.href) ? route.abort() : route.fulfill({ path: "client/public/favorites/base1-4.png" });
        if (url.origin !== origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="padding:16px 16px 96px"></main>' });
        if (url.pathname.endsWith("/peek")) { peeks.push(url.search); return route.fulfill({ json: { card: { "14/102": raichu, "50/88": gengar, "58/102": { ...pikachu, photos: url.searchParams.has("full") ? raichu.photos : { "first-edition": [FIRST] } } }[url.searchParams.get("number")] ?? null } }); }
        if (url.pathname.endsWith("/sets/pictures")) return route.fulfill({ json: { pictures: { "me2-12": UNLIMITED, "sv3-125": null } } });
        if (url.pathname.endsWith("/sets")) { setsAsked.push(url.searchParams.get("name")); return route.fulfill({ json: { cards: url.searchParams.get("name") === "charizard" ? cards : [] } }); }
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
            ...(signedOut && { gate: { signedOut: true, onSignInNeeded() {}, onSearchSent() {}, hint: null } }) }));
    }, signedOut);
    const box = page.locator("#card-name"), panel = page.locator("#search-option-panel");
    await box.waitFor();
    return { page, box, panel, setsAsked, peeks, gaps, asked, runs, errors, prompt: name => page.getByRole("button", { name, exact: true }),
        lit: () => page.locator('#card-name').evaluate(field => [...field.previousElementSibling.querySelectorAll("[data-kind]")].map(word => word.textContent)),
        pick: name => panel.getByRole("button", { name, exact: true }).click() };
}

test("words light up as they are typed, and each choice becomes a word in the box", async t => {
    const { page, box, panel, lit, pick, prompt, asked, errors } = await open(t);
    const tray = await page.getByRole("button", { name: "Scan a card", exact: true }).boundingBox();
    assert.ok(tray.height >= 44 && tray.height <= 48, "the scanner adds one touch row");
    assert.ok((await page.locator("form").boundingBox()).height - tray.height - 12 <= 120, "the rest of the empty search stays compact");
    await box.fill("Raichu 14/102 under $90");
    assert.deepEqual(await lit(), ["14/102", "under $90"]);
    assert.equal(await prompt("any set").count(), 0, "a card with its number isn't asked for a set");
    await prompt("any edition").click();
    await pick("1st Edition");
    assert.equal(await box.inputValue(), "Raichu 14/102 under $90 1st Edition");
    await pick("Unlimited");
    assert.equal(await box.inputValue(), "Raichu 14/102 under $90 Unlimited", "another choice swaps the word");
    await prompt("any condition").click();
    await panel.getByRole("button", { name: "PSA", exact: true }).click();
    await pick("8.5");
    await pick("Lower");
    await pick("3");
    assert.equal(await box.inputValue(), "Raichu 14/102 under $90 Unlimited PSA 3");
    await pick("Any condition");
    assert.equal(await box.inputValue(), "Raichu 14/102 under $90 Unlimited");
    // Deleting the word by hand is the same as clearing the choice.
    await box.fill("Raichu 14/102");
    await prompt("any price").waitFor();
    await prompt("any edition").waitFor();
    // What was chosen is what is sent, once, as words.
    await prompt("any price").click();
    await pick("Up to $300");
    await box.press("Enter");
    await page.getByRole("alert").waitFor();
    assert.equal(asked.at(-1).input, "Raichu 14/102 under $300");
    assert.deepEqual([asked.at(-1).defaults.maxPrice, asked.at(-1).overrides.maxPrice], [undefined, undefined]);
    assert.deepEqual(errors, []);
});

test("an old error goes away once the search is changed", async t => {
    const { page, box, panel, prompt, pick, errors } = await open(t);
    const alert = page.getByRole("alert").filter({ hasText: "Search update" });
    const fail = async () => { await page.getByRole("button", { name: /^Find/ }).last().click(); await alert.waitFor(); };
    await box.fill("Gengar Fossil");
    await fail();
    await box.fill("Gengar Fossil 5/62");
    await alert.waitFor({ state: "detached" });
    await fail();
    await prompt("any condition").click();
    await panel.getByRole("button", { name: "PSA", exact: true }).click();
    await pick("9");
    await alert.waitFor({ state: "detached" });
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

test("a card printed in two finishes asks which one right on the card, and the answer starts the search", async t => {
    const milotic = { catalogId: "ex9-8", name: "Milotic", set: "Emerald", number: "8/106", year: 2005, finishes: ["holo", "reverse-holo"], sourceUrl: "" };
    const { page, box, runs } = await open(t, { plan: { input: "Milotic", source: "ai", year: null, requiresReview: true, catalogStatus: "matched", choices: [milotic], notes: [],
        criteria: { name: "Milotic", year: 0, number: "8/106", set: "Emerald", grade: "", finish: "any", condition: "any", grader: "raw", edition: "any", minPrice: null, maxPrice: null } } });
    await box.fill("Milotic 8/106 Emerald");
    await box.press("Enter");
    const question = page.getByRole("group", { name: "Which finish?" });
    await question.waitFor();
    assert.deepEqual(await question.getByRole("button").allTextContents(), ["Holo", "Reverse holo"]);
    assert.equal(runs.length, 0);
    await question.getByRole("button", { name: "Reverse holo" }).click();
    await page.getByRole("alert").waitFor();
    assert.deepEqual(runs.map(run => [run.number, run.set, run.finish]), [["8/106", "Emerald", "reverse-holo"]]);
});

test("a card already picked is searched, never asked for again", async t => {
    const pikachu = { catalogId: "pkmnprices-12837", provider: "PKMNPrices", name: "Pikachu", set: "Base Set", number: "058/102", year: 1999, finishes: ["non-holo"], sourceUrl: "" };
    const { page, box, runs } = await open(t, { plan: { input: "Pikachu", source: "ai", year: 1999, requiresReview: true, catalogStatus: "ambiguous", truncated: true, choices: [pikachu], notes: [],
        criteria: { name: "Pikachu", year: 1999, number: "058/102", set: "Base Set", grade: "", finish: "non-holo", condition: "any", grader: "raw", edition: "first-edition", minPrice: null, maxPrice: null } } });
    await box.fill("Pikachu Base Set 058/102 1999 1st Edition Non-holo");
    await box.press("Enter");
    await page.getByText("If this is your card, find deals.").waitFor();
    assert.equal(await page.getByText("Which finish?").count(), 0, "the finish is already chosen");
    assert.equal(runs.length, 0);
    await page.locator("form button[type=submit]").click();
    await page.getByRole("alert").waitFor();
    assert.deepEqual(runs.map(run => [run.number, run.edition, run.finish]), [["058/102", "first-edition", "non-holo"]]);
});

test("Any is an answer: it always closes the choices, and each amount says it is the most to pay", async t => {
    const { page, box, panel, prompt, pick } = await open(t);
    await box.fill("Pikachu 58/102");
    await prompt("any price").click();
    assert.match(await panel.getByRole("button", { name: "Up to $300", exact: true }).innerText(), /up to\s*\$300/i);
    await pick("Any price");
    assert.equal(await prompt("any price").getAttribute("aria-expanded"), "false");
    await prompt("any price").click();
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
    await prompt("any edition").waitFor();
    assert.ok(peeks.length <= 2, "typing waits for a pause before looking the card up");
    assert.ok(peeks.every(search => !search.includes("full")), "typing never asks for a paid look");
    // A grade before the edition: the card shows the artwork alone, never another edition's stamp.
    await prompt("any condition").click();
    await panel.getByRole("button", { name: "PSA", exact: true }).click();
    const width = locator => locator.evaluate(img => parseFloat(img.style.width || "100"));
    assert.ok(await width(panel.locator("img").first()) > 200, "a close-up of the artwork");
    await prompt("any edition").click();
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
    await prompt("any finish").click();
    await panel.getByText("Same photo, with the shine added.").waitFor();
    await page.waitForTimeout(100);
    assert.deepEqual(gaps.map(gap => [gap.reason, gap.shown, gap.printing.finish]), [["no-source", "drawn-shine", "holo"], ["no-source", "drawn-shine", "reverse-holo"], ["no-source", "drawn-shine", "non-holo"]]);
});

test("a picture the quick lookup didn't have is never recorded as missing", async t => {
    const { page, box, panel, peeks, gaps, prompt, pick } = await open(t);
    await box.fill("Raichu 14/102");
    await prompt("any edition").click();
    await pick("Any edition");
    await page.waitForTimeout(100);
    gaps.length = 0;
    // The edition choices are closed but still hold the card, and the quick answer has no Unlimited picture yet.
    await box.fill("Pikachu 58/102");
    await page.waitForTimeout(600);
    assert.ok(peeks.at(-1).includes("Pikachu") && !peeks.at(-1).includes("full"));
    assert.deepEqual(gaps, []);
    await prompt("any condition").click();
    await page.waitForTimeout(100);
    assert.ok(!peeks.at(-1).includes("full"), "wear shows no card, so it looks no further");
    await prompt("any edition").click();
    await panel.getByRole("button", { name: "Unlimited", exact: true }).locator("img").first().waitFor();
    await page.waitForTimeout(100);
    assert.deepEqual(gaps.map(gap => [gap.printing.name, gap.printing.edition]), [["Pikachu", "shadowless"]]);
});

test("a picture that won't load leaves an outline of the same size and is recorded apart", async t => {
    const { page, box, panel, gaps, prompt } = await open(t, { broken: url => url === UNLIMITED });
    await box.fill("Raichu 14/102");
    await prompt("any edition").click();
    const tile = panel.getByRole("button", { name: "Unlimited", exact: true }), before = await tile.boundingBox();
    await page.waitForFunction(() => !document.querySelector('[data-option="edition"] button[aria-label="Unlimited"] img'));
    assert.deepEqual(await tile.boundingBox(), before, "nothing moves");
    await page.waitForTimeout(100);
    assert.deepEqual(gaps.filter(gap => gap.printing.edition === "unlimited").map(gap => [gap.reason, gap.shown]), [["load-failed", "outline"]]);
});

test("signed out, the choices work as outlines and nothing is looked up", async t => {
    const { page, box, panel, peeks, prompt } = await open(t, { signedOut: true, width: 1440, touch: false });
    await box.fill("Raichu Base Set");
    await prompt("any edition").click();
    await panel.getByRole("button", { name: "Shadowless" }).waitFor();
    await page.waitForTimeout(400);
    assert.equal(await panel.locator("img").count(), 0);
    assert.deepEqual(peeks, []);
});

test("a card typed without its set offers only the editions it was printed in", async t => {
    const meowths = [["base2-56", "Jungle", 1999, "56/64"], ["base4-80", "Base Set 2", 2000, "80/130"]].map(([id, set, year, number]) => ({ ...printing(id, set, year, number, "Meowth"), exact: true }));
    for (const [cards, text, offered] of [[meowths, "Meowth", ["1st Edition", "Unlimited"]], [charizards, "Charizard", ["1st Edition", "Shadowless", "Unlimited"]]]) {
        const { page, box, panel, prompt } = await open(t, { cards });
        // The fixture answers for Charizard only.
        await page.route("**/sets?*", route => route.fulfill({ json: { cards } }));
        const looked = page.waitForResponse(/\/sets\?/);
        await box.fill(`${text} 1999`);
        await looked;
        await prompt("any edition").click();
        await panel.getByRole("button", { name: "Unlimited" }).waitFor();
        assert.deepEqual((await panel.getByRole("button", { name: /^(?:1st Edition|Shadowless|Unlimited)$/ }).evaluateAll(all => all.map(tile => tile.getAttribute("aria-label")))), offered, text);
    }
});

test("a large screen shows the cards a search covers beside the button, never behind it", async t => {
    for (const width of [820, 1440]) {
        const { page, box } = await open(t, { width, touch: false }), cards = page.locator("form [data-covers] span[aria-hidden] img");
        await box.fill("Charizard");
        await cards.nth(2).waitFor();
        const button = await page.locator("form button[type=submit]").boundingBox();
        for (const card of await cards.all()) { const { x, width: wide } = await card.boundingBox(); assert.ok(x + wide <= button.x, `${width}: a card sits behind the button`); }
        await box.fill("Charizard Base Set");
        await cards.nth(1).waitFor({ state: "detached" });
        assert.equal(await cards.count(), 1, "the fan becomes the one card");
    }
});

test("the set is picked by the card's own picture, and any set is already an answer", async t => {
    const { page, box, panel, setsAsked, prompt, pick, asked, errors } = await open(t);
    await box.pressSequentially("Charizard under $90", { delay: 20 });
    assert.ok(setsAsked.length <= 2, "typing waits for a pause before looking the sets up");
    await prompt("any set").click();
    const any = panel.getByRole("button", { name: "Any set All 13" });
    assert.equal(await any.getAttribute("aria-pressed"), "true");
    assert.deepEqual(await panel.getByRole("button", { name: /^(?:19|20)\d\d to/ }).allInnerTexts(), ["1999 to 2003", "2004 to 2012", "2013 to 2019", "2020 to 2023", "2024 to now"]);
    await pick("1999 to 2003");
    await pick("Base Set 1999");
    assert.equal(await box.inputValue(), "Charizard under $90 Base Set");
    assert.equal(await page.locator('[aria-controls="search-option-panel"][aria-expanded="true"]').count(), 0, "one tap and it is done");
    assert.equal(await page.locator("form [data-covers]").count(), 0, "a phone keeps the box for the words");
    // The way back is the same kind of tap.
    await page.locator("form button[data-kind=printing]").press("Enter");
    await any.click();
    assert.equal(await box.inputValue(), "Charizard under $90");
    await prompt("any set").waitFor();
    // The card in the picture is the card that is searched.
    await prompt("any set").click();
    await pick("1999 to 2003");
    await pick("Team Rocket Dark Charizard 2000");
    assert.equal(await box.inputValue(), "Dark Charizard under $90 Team Rocket");
    await box.press("Enter");
    await page.getByRole("alert").waitFor();
    assert.equal(asked.at(-1).input, "Dark Charizard under $90 Team Rocket");
    assert.deepEqual(errors, []);
});

test("part of a set's name, its code, a misspelling or a number finds the set", async t => {
    const { page, box, panel, prompt } = await open(t);
    await box.fill("Charizard");
    await prompt("any set").click();
    const field = page.locator("input[name=card-set]"), rows = () => panel.locator("li").allInnerTexts().then(all => all.map(text => text.split("\n")[0]));
    await panel.locator("[data-any] img").first().waitFor({ state: "attached" });
    for (const [typed, found] of [["leg", ["Legendary Collection"]], ["OBF", ["Obsidian Flames"]], ["evolutoins", ["Evolutions"]], ["4/130", ["Base Set 2"]], ["151", ["151"]], ["nothing here", ["Use “nothing here”"]]]) {
        await field.fill(typed);
        assert.deepEqual(await rows(), found, typed);
    }
    await field.fill("4/102");
    assert.deepEqual(await rows(), ["Base Set", "Celebrations: Classic Collection"]);
    await field.press("Enter");
    assert.equal(await box.inputValue(), "Charizard Base Set 4/102", "Enter takes the first match and doesn't search");
    // A set the box can't read back is kept beside the words, never lost.
    await page.locator("form button[data-kind=printing]").press("Enter");
    await field.fill("celeb");
    await panel.locator("li button").first().click();
    assert.equal(await box.inputValue(), "Charizard");
    await prompt("Printing Celebrations: Classic Collection 4/102").waitFor();
});

test("the set fills itself in when the words fit only one, and Any set opens it again", async t => {
    const { page, box, panel, prompt, asked } = await open(t);
    await box.fill("1999 charizard");
    await prompt("Set Base Set").click();
    assert.equal(await box.inputValue(), "1999 charizard", "their own words are left alone");
    assert.equal(await panel.getByRole("button", { name: "Base Set 1999", exact: true }).getAttribute("aria-pressed"), "true");
    await panel.getByRole("button", { name: /^Any set/ }).click();
    await prompt("any set").waitFor();
    await box.fill("2000 charizard");
    await prompt("any set").waitFor();
    await box.fill("charizard 4/130");
    await prompt("Set Base Set 2").waitFor();
    await box.fill("1999 charizard");
    // A set from another year replaces the year that would rule it out.
    await prompt("any set").click();
    await panel.getByRole("button", { name: "2013 to 2019" }).click();
    await panel.getByRole("button", { name: "Evolutions 2016", exact: true }).click();
    assert.equal(await box.inputValue(), "charizard Evolutions");
    await box.fill("charizard 4/130");
    await prompt("Set Base Set 2").waitFor();
    await box.press("Enter");
    await page.getByRole("alert").waitFor();
    assert.equal(asked.at(-1).defaults.set, "Base Set 2", "what is shown is what is searched");
});

test("a set without a picture gets the second catalog's, and one in neither is recorded as missing", async t => {
    const bare = new Set(["me2-12", "sv3-125", "sv3pt5-6"]);
    const { box, page, panel, prompt, gaps, pick } = await open(t, { cards: charizards.map(card => bare.has(card.id) ? { ...card, image: undefined } : card) });
    await box.fill("Charizard");
    await prompt("any set").click();
    const src = name => panel.getByRole("button", { name }).locator("img").getAttribute("src");
    await page.waitForFunction(url => document.querySelector(`[data-option=printing] img[src="${url}"]`), UNLIMITED);
    await pick("2020 to 2023");
    assert.equal(await src(/^Obsidian Flames/), "/card-back.webp");
    assert.equal(await src(/^151/), "/card-back.webp");
    await page.waitForTimeout(100);
    assert.deepEqual(gaps.map(gap => [gap.reason, gap.printing.catalogId]), [["no-source", "sv3-125"]], "a lookup that didn't finish proves nothing");
});
