import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { dealCriteriaKey, dealEvidenceKey } from "../../shared/deals.ts";
import { fixtureServer } from "./fixture-server.mjs";

const charizard = { catalogId: "pkmnprices-1", name: "Charizard", number: "4/102", set: "Base Set", year: 1999, finishes: ["holo"],
    provider: "PKMNPrices", sourceUrl: "https://api.pkmnprices.com/v1/cards/1" };
const other = { ...charizard, catalogId: "pkmnprices-2", set: "Celebrations: Classic Collection", number: "4/102", year: 2021 };
const pikachu = { ...charizard, catalogId: "pkmnprices-3", name: "Pikachu with Grey Felt Hat", number: "85", set: "Scarlet & Violet Black Star Promos", year: 2023 };
const title = "Charizard Base Set 4/102 1999 Holo";
/** A finished search with one checked pick. */
function finished(criteria, data) {
    const id = "v1|123456789012|0", { checkedAt, searchId, shippingDestination } = data, terms = { price: 19.99, shipping: 0, total: 19.99 };
    const listing = { id, title: "Charizard 4/102", url: "https://www.ebay.com/itm/123456789012", condition: "Ungraded", images: [], reasons: [], match: "candidate", ...terms, checkedAt, detailStatus: "refreshed" };
    const review = { listingId: id, checkedAt, sourceFingerprint: "fixture", mode: "deep", verdict: "likely-match", analysisOutcome: "assessed", reviewStatus: "complete",
        identityStatus: "confirmed", eligibleForComparison: true, printingStatus: "supported", unresolvedFields: [], observations: [], warnings: [], remainingQuestions: [],
        printingAssessment: { release: "original-base-set", edition: "unlimited", confidence: "high", observations: [{ feature: "variant-stamp", value: "absent", evidence: "Clear view", photoIndices: [1] }] },
        reviewStage: "condition", conditionStatus: "complete", photos: [{ index: 1, url: "https://i.ebayimg.com/images/g/fixture/s-l1600.jpg" }, { index: 2, url: "/favorites/base1-4.png?reverse" }], reviewedPhotoCount: 2, availablePhotoCount: 2,
        photoCoverage: { attempted: 2, failed: 0, omitted: 0, duplicates: 0 }, conditionAssessment: { condition: "moderately-played", grade: 5, confidence: "medium", summary: "Edge wear.", findings: [{ area: "front", severity: "none-visible", photoIndices: [1], detail: "Front visible." }, { area: "back", severity: "none-visible", photoIndices: [2], detail: "Back visible." }],
            coverage: { front: true, back: true, surface: true } }, refreshedTerms: { ...terms, shippingDestination, checkedAt, availability: "ACTIVE" } };
    return { data: { ...data, candidates: [listing] }, outcome: { criteria, groups: [], status: "complete", note: "", reviews: { [id]: { result: review, offerChecked: true } },
        evaluation: { status: "complete", searchId, criteriaKey: dealCriteriaKey(criteria), shippingDestination, evaluatedListingIds: [id], marketComparisons: [], excludedListingIds: [],
            evidence: [{ listingId: id, key: dealEvidenceKey(review) }], recommendations: [{ listingId: id, label: "best-overall", reason: "Edge wear", total: 19.99, sourceFingerprint: "fixture" }] } } };
}
const picture = process.env.POKESCOUT_TITLE_PICTURES;

test("the search box keeps an identified card's full title without changing the search behind it", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    for (const width of [360, 390, 820, 1440, 2560]) {
        const page = await browser.newPage({ viewport: { width, height: width < 1000 ? 844 : 1300 }, hasTouch: width < 1000 });
        page.setDefaultTimeout(5000);
        const errors = [], asked = [], runs = [];
        let artwork = false, choices = [charizard], finish = "holo", withPick = false;
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
                body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="max-width:1440px;margin:auto"></main>' });
            if (url.pathname === "/api/card-search/interpret") {
                const body = route.request().postDataJSON(); asked.push(body);
                const exact = choices.length === 1, card = choices[0];
                return route.fulfill({ json: { preparationId: "fixture", input: body.input, year: exact ? null : 1999, source: "ai", notes: [], choices,
                    requiresReview: artwork || !exact, requiresArtworkConfirmation: artwork, catalogStatus: exact ? "matched" : "ambiguous",
                    criteria: { ...body.defaults, name: card?.name ?? "Charizard", ...(exact && { set: card.set, number: card.number }), finish, edition: "any",
                        grader: "raw", condition: "any", ...body.overrides } } });
            }
            if (url.pathname === "/api/card-search/run") {
                const { page: _page, turn, ...criteria } = route.request().postDataJSON(); runs.push(criteria);
                const data = { searchId: "offline", shippingDestination: "12345", query: criteria.name, searched: 15, detailChecks: 0, verified: [], candidates: [],
                    checkedAt: new Date().toISOString() };
                const end = withPick ? finished(criteria, data) : { data, outcome: { criteria, evaluation: null, reviews: {}, groups: [], status: "no-listings", note: "" } };
                return route.fulfill({ contentType: "application/x-ndjson", body: [{ type: "batch", criteria, data: end.data }, { type: "outcome", outcome: end.outcome }].map(e => JSON.stringify(e) + "\n").join("") });
            }
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: false, searches: null, account: null, available: true, costUsd: 0 } });
            if (url.pathname.startsWith("/favorites/")) return route.fulfill({ path: "client/public/favorites/base1-4.png" });
            return route.continue();
        });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { App } = await import("/client/src/App.tsx");
            createRoot(document.getElementById("root")).render(React.createElement(App));
        });
        const box = page.locator("#card-name"), find = page.getByRole("button", { name: "Find deals" });
        const shows = async (text, note) => { await page.waitForFunction(text => document.querySelector("#card-name").value === text, text).catch(() => {});
            assert.equal(await box.inputValue(), text, `${note} at ${width}`); };
        const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
            document.querySelector("#card-name").scrollHeight <= document.querySelector("#card-name").clientHeight + 1), "the whole title is visible at " + width);
        const search = async (use = () => box.press("Enter")) => { const reply = page.waitForResponse("**/api/card-search/run"); await use(); await reply;
            await page.locator("form[aria-busy=false]").waitFor(); };
        await box.waitFor();
        assert.ok((await box.boundingBox()).height <= 60, "an empty box stays one line");

        if (width === 390) {
            artwork = true;
            const original = "Charizard (Secret) 4/102 holo";
            await box.fill(original);
            for (let i = 0; i < 2; i++) {
                const response = page.waitForResponse("**/api/card-search/interpret");
                await box.press("Enter");
                await response;
                await page.locator("form[aria-busy=false]").waitFor();
                await page.getByText(/Check the artwork and card number/).waitFor();
                assert.equal(runs.length, 0);
                assert.match(asked.at(-1).input, /\(Secret\)/i);
            }
            await search(() => page.getByRole("button", { name: /Charizard · 4\/102/ }).click());
            assert.equal(runs.length, 1);
            await page.reload();
            await page.evaluate(async () => {
                const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
                const { App } = await import("/client/src/App.tsx");
                createRoot(document.getElementById("root")).render(React.createElement(App));
            });
            await box.waitFor();
            artwork = false;
            asked.length = runs.length = 0;
        }
        await box.fill("1999 Charizard holo");
        await search();
        if (picture) { await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(400); await page.screenshot({ path: `${picture}-${width}.png` }); }
        if (picture?.includes("before")) { await page.close(); continue; }
        await shows(title, "the identified card");
        await fits();
        // The fields behind the box are what they always were.
        assert.deepEqual([runs[0].name, runs[0].set, runs[0].number, runs[0].finish], ["Charizard", "Base Set", "4/102", "holo"]);
        assert.equal(await page.getByText("Your search details have changed").count(), 0);

        // Searching again untouched repeats the words first typed, not the title.
        await search();
        assert.deepEqual([asked[1].input, asked[1].defaults.set, asked[1].defaults.number], ["1999 Charizard holo", "Base Set", "4/102"]);
        assert.deepEqual(runs[1], runs[0]);
        await shows(title, "a repeated search");

        // A filter changes the title's words, not the identity.
        await page.locator("form button[data-kind=edition]").click();
        await page.locator('[data-option="edition"]').getByRole("button", { name: "1st Edition", exact: true }).click();
        await shows("Charizard Base Set 4/102 1999 1st Edition Holo", "a chosen edition");
        await page.locator('[data-option="edition"]').getByRole("button", { name: "Any edition", exact: true }).click();
        await shows(title, "any edition");

        // Typing in the middle keeps the cursor there and keeps the untouched set and number.
        await box.evaluate(el => { el.focus(); el.setSelectionRange(9, 9); });
        await page.keyboard.type(" ex");
        await shows("Charizard ex Base Set 4/102 1999 Holo", "an edit in the middle");
        assert.equal(await box.evaluate(el => el.selectionStart), 12);
        await page.getByRole("button", { name: /^Printing.*Base Set 4\/102/ }).waitFor();
        await search();
        assert.deepEqual([asked[2].input, asked[2].defaults.set, asked[2].defaults.number], ["Charizard ex 1999 Holo", "Base Set", "4/102"]);

        // A new description replaces everything, as before.
        await box.fill("Ampharos Aquapolis");
        choices = [];
        const asking = page.waitForRequest("**/api/card-search/interpret");
        await find.click();
        const sent = (await asking).postDataJSON();
        assert.equal(sent.input, "Ampharos Aquapolis");
        assert.ok(!sent.defaults.set && !sent.defaults.number, "the last card's set and number are gone");

        // While a card still has to be picked, the typed words stay.
        await page.getByRole("button", { name: "New search", exact: true }).first().click();
        await shows("", "a new search");
        choices = [charizard, other];
        await box.fill("1999 Charizard holo");
        await find.click();
        await page.getByRole("heading", { name: "Which card is yours?" }).waitFor();
        await shows("1999 Charizard holo", "an open choice");
        await search(() => page.getByRole("button", { name: /Charizard · 4\/102 Base Set · 1999/ }).click());
        await shows(title, "a picked card");
        assert.deepEqual([runs.at(-1).set, runs.at(-1).number], ["Base Set", "4/102"]);

        // The longest titles wrap in full.
        await page.getByRole("button", { name: "New search", exact: true }).first().click();
        choices = [pikachu];
        await box.fill("felt hat pikachu");
        await search();
        await shows("Pikachu with Grey Felt Hat Scarlet & Violet Black Star Promos 85 2023 Holo", "a long title");
        await fits();
        if (picture) { await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(400); await page.screenshot({ path: `${picture}-long-${width}.png` }); }

        // With picks ready, Enter goes to them like the button does. It never pays for another search.
        await page.getByRole("button", { name: "New search", exact: true }).first().click();
        choices = [charizard]; withPick = true;
        await box.fill("1999 Charizard holo");
        await search();
        await page.getByRole("button", { name: "See your 1 top pick" }).waitFor();
        const sentSoFar = [asked.length, runs.length];
        await box.press("Enter");
        await page.waitForFunction(() => document.activeElement?.tagName === "H2");
        await box.evaluate(el => { el.focus(); for (const init of [{ repeat: true }, { isComposing: true }])
            el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init })); });
        await page.waitForTimeout(100);
        assert.deepEqual([asked.length, runs.length], sentSoFar, "no search was sent at " + width);
        assert.ok(await box.evaluate(el => document.activeElement === el), "key repeat and composing leave the box alone");
        // The best pick's photo stands beside its condition and price, above the eBay button. With more room the button moves beside the photo.
        const pick = page.locator("article[data-why]"), boxOf = locator => locator.boundingBox();
        const [photo, condition, total, ebay, whole] = await Promise.all([pick.getByRole("button", { name: /^View photos and details/ }), pick.getByText("Moderately played", { exact: true }), pick.getByText("$19.99", { exact: true }), pick.getByRole("link", { name: /View on eBay/ }), pick].map(boxOf));
        for (const fact of [condition, total]) assert.ok(fact.x >= photo.x + photo.width && fact.y >= photo.y - 24 && fact.y + fact.height <= photo.y + photo.height + 48, `beside the photo at ${width}`);
        assert.ok(width <= 640 ? ebay.y >= photo.y + photo.height && ebay.width > whole.width * .85 : ebay.x >= photo.x + photo.width && ebay.y >= total.y + total.height, `the eBay button at ${width}`);
        assert.deepEqual(await pick.evaluate(el => [...el.querySelectorAll("p, strong, span, a, button")].filter(each => each.clientWidth > 1 && each.scrollWidth > each.clientWidth + 1 && getComputedStyle(each).display !== "inline").map(each => each.textContent)), [], `every word fits at ${width}`);
        // Closed, it gives only the reasons to buy; its wear is told once it opens.
        assert.equal(await pick.getByRole("region", { name: "Why this pick" }).getByRole("listitem").innerText(), "The only copy that passed every check");
        assert.equal(await pick.getByText(/edge wear/i).filter({ visible: true }).count(), 0, `no wear on the closed card at ${width}`);
        // It opens from its details link and closes back to it.
        await pick.getByRole("button", { name: "Listing details", exact: true }).press("Enter");
        await page.locator('article[data-expanded="true"]').waitFor();
        await page.getByText("Edge wear.", { exact: true }).waitFor();
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.textContent.trim() === "Listing details" && document.activeElement.closest('article[data-expanded="false"]'));
        await box.focus();
        // An edit makes it a new search again.
        await box.press("End"); await page.keyboard.type(" near mint");
        await search();
        assert.deepEqual([asked.length, runs.length], sentSoFar.map(n => n + 1));

        // Copying gives one plain line, however the box wraps it, and the box still takes edits.
        const copied = await page.evaluate(() => { const pad = document.body.appendChild(document.createElement("textarea")); pad.id = "pad"; return document.querySelector("#card-name").value; });
        await box.press("ControlOrMeta+a"); await box.press("ControlOrMeta+c");
        await page.locator("#pad").press("ControlOrMeta+v");
        const pasted = await page.locator("#pad").inputValue();
        assert.equal(pasted, copied);
        assert.match(pasted, /^[!-~]+(?: [!-~]+)*$/, "only visible characters and single spaces");
        await page.evaluate(() => document.querySelector("#pad").remove());
        await box.press("ControlOrMeta+a"); await box.press("ControlOrMeta+v");
        assert.equal(await box.inputValue(), copied, "pasting it back");

        await box.fill("two\nlines");
        await shows("two lines", "pasted lines");
        assert.deepEqual(errors, []);
        await page.close();
    }
});

test("auctions belong to the search that found them, and a picked card survives a finish choice", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    page.setDefaultTimeout(5000);
    const errors = [], asked = [], runs = [];
    const shadowless = { ...charizard, catalogId: "pkmnprices-4", edition: "shadowless" };
    let choices = [charizard];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
            body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
        if (url.pathname === "/api/card-search/interpret") {
            const body = route.request().postDataJSON(), exact = choices.length === 1; asked.push(body);
            return route.fulfill({ json: { preparationId: "permit-" + asked.length, input: body.input, year: 1999, source: "ai", notes: [], choices, requiresReview: !exact, catalogStatus: exact ? "matched" : "ambiguous",
                criteria: { finish: "any", edition: "any", ...body.defaults, name: "Charizard", ...(exact && { set: "Base Set", number: "4/102", finish: "holo" }), grader: "raw", condition: "any", ...body.overrides } } });
        }
        if (url.pathname === "/api/auctions/run") {
            runs.push(route.request().postDataJSON());
            return route.fulfill({ contentType: "application/x-ndjson", body: [{ type: "started", searchId: "offline", found: 0 }, { type: "market", market: null },
                { type: "done", checked: 0, shown: 0, nextEndTime: null, stopped: null }].map(event => JSON.stringify(event) + "\n").join("") });
        }
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: false, searches: null, account: null, available: true } });
        if (url.pathname.startsWith("/favorites/")) return route.fulfill({ path: "client/public/favorites/base1-4.png" });
        return route.continue();
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot, CardSearch } = await import("/test/browser/raw-fixture.jsx");
        createRoot(document.getElementById("root")).render(React.createElement(CardSearch, { onShippingSettings() {} }));
    });
    const box = page.locator("#card-name"), auctions = page.locator('section[aria-labelledby="auctions-heading"]');
    const run = async use => { const reply = page.waitForResponse("**/api/auctions/run"); await use(); await reply; await auctions.getByRole("heading", { name: "No matching auctions to show" }).waitFor(); };
    await page.getByRole("button", { name: "Buy now, change listing type", exact: true }).click();
    await page.locator('[data-option="type"]').getByRole("button", { name: "Auctions" }).click();
    await box.fill("1999 Charizard holo");
    await run(() => box.press("Enter"));
    assert.equal(await box.inputValue(), title);
    assert.deepEqual([runs[0].criteria.name, runs[0].criteria.set, runs[0].criteria.number, runs[0].catalogId, runs[0].windowHours], ["Charizard", "Base Set", "4/102", "pkmnprices-1", 10]);
    await run(() => auctions.getByRole("button", { name: "Next 12 hours" }).click());
    assert.equal(asked.length, 1, "a longer window needs no new reading");

    // Changing a filter, the ZIP or the words clears the old auctions but keeps the chosen window.
    await page.locator("form button[data-kind=edition]").click();
    await page.locator('[data-option="edition"]').getByRole("button", { name: "Unlimited", exact: true }).click();
    assert.equal(await auctions.count(), 0, "a changed edition");
    await run(() => box.press("Enter"));
    assert.deepEqual([runs[2].windowHours, runs[2].criteria.edition, runs[2].catalogId], [12, "unlimited", "pkmnprices-1"]);
    await page.evaluate(async () => { const { SHIPPING_DESTINATION_SAVED } = await import("/client/src/components/account/ShippingDestination.tsx");
        window.dispatchEvent(new CustomEvent(SHIPPING_DESTINATION_SAVED, { detail: { zip: "60601" } })); });
    await auctions.waitFor({ state: "detached" });
    await run(() => box.press("Enter"));
    await box.press("End"); await page.keyboard.type(" near mint");
    assert.equal(await auctions.count(), 0, "changed words");

    // Two catalog records share this number. The one picked is kept while its finish is chosen.
    await page.getByRole("button", { name: "New search", exact: true }).first().click();
    choices = [{ ...charizard, finishes: ["holo", "reverse-holo"] }, { ...shadowless, finishes: ["holo", "reverse-holo"] }];
    await box.fill("1999 Charizard");
    await box.press("Enter");
    await page.getByRole("heading", { name: "Which card is yours?" }).waitFor();
    await page.getByRole("button", { name: /Charizard · 4\/102/ }).nth(1).click();
    await page.locator('[data-option="finish"]').getByRole("button", { name: "Holo", exact: true }).click();
    await run(() => box.press("Enter"));
    assert.equal(runs.at(-1).catalogId, "pkmnprices-4");
    assert.deepEqual([runs.at(-1).criteria.finish, runs.at(-1).criteria.edition, runs.at(-1).windowHours], ["holo", "shadowless", 10]);
    assert.equal(await box.inputValue(), "Charizard Base Set 4/102 1999 Shadowless Holo");
    // A retry keeps it too. A new name does not.
    await run(() => box.press("Enter"));
    assert.equal(runs.at(-1).catalogId, "pkmnprices-4");
    await page.locator("form button[data-kind=edition]").press("Enter");
    await page.locator('[data-option="edition"]').getByRole("button", { name: "Unlimited", exact: true }).click();
    await box.press("Enter");
    await page.getByRole("heading", { name: "Which card is yours?" }).waitFor();
    await box.fill("1999 Charizard");
    await box.press("Enter");
    await page.getByRole("heading", { name: "Which card is yours?" }).waitFor();
    assert.deepEqual(errors, []);
});

test("the box sends only the years that were typed or shown, also after a failed search", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    page.setDefaultTimeout(5000);
    const errors = [], asked = [];
    let card = charizard, fail = true;
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
            body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
        if (url.pathname === "/api/card-search/interpret") {
            const body = route.request().postDataJSON(); asked.push(body);
            if (fail) return route.fulfill({ status: 503, json: { error: "Search interpretation is unavailable." } });
            return route.fulfill({ json: { preparationId: "fixture", input: body.input, year: card.year, source: "ai", notes: [], choices: [card], requiresReview: false, catalogStatus: "matched",
                criteria: { ...body.defaults, name: card.name, set: card.set, number: card.number, finish: "holo", edition: "any", grader: "raw", condition: "any", ...body.overrides } } });
        }
        if (url.pathname === "/api/card-search/run") {
            const criteria = route.request().postDataJSON();
            const data = { searchId: "offline", shippingDestination: "12345", query: criteria.name, searched: 0, detailChecks: 0, verified: [], candidates: [], checkedAt: new Date().toISOString() };
            return route.fulfill({ contentType: "application/x-ndjson", body: [{ type: "batch", criteria, data },
                { type: "outcome", outcome: { criteria, evaluation: null, reviews: {}, groups: [], status: "no-listings", note: "" } }].map(event => JSON.stringify(event) + "\n").join("") });
        }
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: false, searches: null, account: null, available: true, costUsd: 0 } });
        if (url.pathname.startsWith("/favorites/")) return route.fulfill({ path: "client/public/favorites/base1-4.png" });
        return route.continue();
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot, CardSearch } = await import("/test/browser/raw-fixture.jsx");
        createRoot(document.getElementById("root")).render(React.createElement(CardSearch, { onShippingSettings() {} }));
    });
    const box = page.locator("#card-name");
    const send = async () => {
        const reply = page.waitForResponse("**/api/card-search/interpret");
        await box.press("Enter");
        const interpreted = await reply;
        await page.locator("form[aria-busy=false]").waitFor();
        // A successful keyboard search delivers focus to its results. The next
        // edit must keep focus and submit every character the user types.
        if (interpreted.ok()) await page.getByRole("region", { name: "Search results" }).locator("h2:focus").waitFor();
        return asked.at(-1).input;
    };
    const add = async words => { await box.press("End"); await page.keyboard.type(words); };

    // A failed search leaves the words alone. A year added to them is sent exactly as typed.
    await box.fill("1999 base set Charizard");
    assert.equal(await send(), "1999 base set Charizard");
    assert.equal(await box.inputValue(), "1999 base set Charizard");
    await add(" 1999");
    fail = false;
    assert.equal(await send(), "1999 base set Charizard 1999");
    await page.waitForFunction(title => document.querySelector("#card-name").value === title, title);
    assert.equal(await send(), "1999 base set Charizard 1999", "an untouched repeat sends the first words");
    await add(" near mint");
    assert.equal(await send(), "Charizard 1999 Holo near mint", "an edited title states its year once");

    // A search without a year stays without one until the card's own title shows it.
    await page.getByRole("button", { name: "New search", exact: true }).first().click();
    await box.fill("base set Charizard");
    assert.equal(await send(), "base set Charizard");
    assert.equal(await send(), "base set Charizard");

    // A set named for its year still states it, and a different year beside it is sent for the server to question.
    await page.getByRole("button", { name: "New search", exact: true }).first().click();
    card = { ...charizard, catalogId: "pkmnprices-5", name: "Pikachu", set: "McDonald's Collection 2021", number: "25/25", year: 2021 };
    await box.fill("mcdonalds pikachu 25/25");
    await send();
    await page.waitForFunction(() => document.querySelector("#card-name").value === "Pikachu McDonald's Collection 2021 25/25 Holo");
    await add(" 2020");
    fail = true;
    assert.equal(await send(), "Pikachu 2021 Holo 2020");
    assert.equal(asked.at(-1).defaults.set, "McDonald's Collection 2021");
    assert.equal(await box.inputValue(), "Pikachu McDonald's Collection 2021 25/25 Holo 2020", "the words stay for a correction");
    assert.deepEqual(errors, []);
});

test("the full title shows while the search is still checking, however the card was found", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const blastoise = { ...charizard, catalogId: "pkmnprices-6", name: "Blastoise", number: "002/102" };
    // Named by the catalog before listings are read, or by the seller photos partway through.
    for (const found of ["catalog", "photos"]) for (const width of [390, 1440]) {
        const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width < 1000 });
        page.setDefaultTimeout(5000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        const criteria = { name: "Blastoise", set: "", number: "", finish: "any", edition: "any", grader: "raw", grade: null, condition: "mint", minPrice: null, maxPrice: null };
        const exact = { ...criteria, set: blastoise.set, number: blastoise.number, finish: "holo" };
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
                body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
            if (url.pathname === "/api/card-search/interpret") return route.fulfill({ json: { preparationId: "fixture", input: "Blastoise", year: null, source: "ai", notes: [],
                choices: found === "catalog" ? [blastoise] : [], requiresReview: false, catalogStatus: found === "catalog" ? "matched" : "skipped", criteria: found === "catalog" ? exact : criteria } });
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: false, searches: null, account: null, available: true, costUsd: 0 } });
            if (url.pathname.startsWith("/favorites/")) return route.fulfill({ path: "client/public/favorites/base1-4.png" });
            return route.continue();
        });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(origin);
        await page.evaluate(async () => {
            // The run stays open, so every check below happens during the search.
            const real = window.fetch;
            window.fetch = (input, init) => String(input).includes("/api/card-search/run")
                ? Promise.resolve(new Response(new ReadableStream({ start: stream => { window.send = event => stream.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n")); } }),
                    { headers: { "Content-Type": "application/x-ndjson" } })) : real(input, init);
            const { React, createRoot, CardSearch } = await import("/test/browser/raw-fixture.jsx");
            createRoot(document.getElementById("root")).render(React.createElement(CardSearch, { onShippingSettings() {} }));
        });
        const box = page.locator("#card-name"), send = event => page.evaluate(event => window.send(event), event);
        const full = "Blastoise Base Set 002/102 1999 Holo", at = `${found} at ${width}`;
        const shows = text => page.waitForFunction(text => document.querySelector("#card-name").value === text, text);
        await box.fill("Blastoise");
        await box.press("Enter");
        await page.waitForFunction(() => window.send);
        const start = found === "catalog" ? exact : criteria;
        await send({ type: "batch", criteria: start, data: { searchId: "offline", shippingDestination: "12345", query: "Blastoise", searched: 15, detailChecks: 0, verified: [], candidates: [], checkedAt: new Date().toISOString() } });
        if (found === "photos") {
            await send({ type: "phase", phase: "reviewing", total: 1 });
            assert.equal(await box.inputValue(), "Blastoise", "no card is named before one is found");
            await send({ type: "resolved", group: { key: "one", card: blastoise, criteria: { ...exact, year: 1999 }, listingIds: [] } });
        }
        await send({ type: "phase", phase: "assessing", total: 1 });
        await page.getByRole("button", { name: /Checking condition/ }).waitFor();
        await shows(full).catch(() => {});
        assert.equal(await box.inputValue(), full, at);
        assert.equal(await page.locator("form[aria-busy=true]").count(), 1, "still searching, " + at);
        if (picture) await page.screenshot({ path: `${picture}-running-${found}-${width}.png` });
        await send({ type: "outcome", outcome: { criteria: { ...exact, year: 1999 }, evaluation: null, reviews: {}, groups: [], status: "no-listings", note: "" } });
        await page.locator("form[aria-busy=false]").waitFor();
        assert.equal(await box.inputValue(), full, "finished, " + at);
        assert.deepEqual(errors, []);
        await page.close();
    }
});
