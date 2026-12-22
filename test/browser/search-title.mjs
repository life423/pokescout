import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { dealCriteriaKey, dealEvidenceKey } from "../../shared/deals.ts";
import { fixtureServer } from "./fixture-server.mjs";

const charizard = { catalogId: "pkmnprices-1", name: "Charizard", number: "4/102", set: "Base Set", year: 1999, finishes: ["holo"],
    provider: "PKMNPrices", sourceUrl: "https://api.pkmnprices.com/v1/cards/1" };
const other = { ...charizard, catalogId: "pkmnprices-2", set: "Celebrations: Classic Collection", number: "4/102", year: 2021 };
const pikachu = { ...charizard, catalogId: "pkmnprices-3", name: "Pikachu with Grey Felt Hat", number: "85", set: "Scarlet & Violet Black Star Promos", year: 2023 };
const title = "Charizard · Base Set · 4/102 · 1999 Holo";
/** A finished search with one checked pick. */
function finished(criteria, data) {
    const id = "v1|123456789012|0", { checkedAt, searchId, shippingDestination } = data, terms = { price: 19.99, shipping: 0, total: 19.99 };
    const listing = { id, title: "Charizard 4/102", url: "https://www.ebay.com/itm/123456789012", condition: "Ungraded", images: [], reasons: [], match: "candidate", ...terms, checkedAt, detailStatus: "refreshed" };
    const review = { listingId: id, checkedAt, sourceFingerprint: "fixture", mode: "deep", verdict: "likely-match", analysisOutcome: "assessed", reviewStatus: "complete",
        identityStatus: "confirmed", eligibleForComparison: true, printingStatus: "supported", unresolvedFields: [], observations: [], warnings: [], remainingQuestions: [],
        printingAssessment: { release: "original-base-set", edition: "unlimited", confidence: "high", observations: [{ feature: "variant-stamp", value: "absent", evidence: "Clear view", photoIndices: [1] }] },
        reviewStage: "condition", conditionStatus: "complete", photos: [{ index: 1, url: "https://i.ebayimg.com/images/g/fixture/s-l1600.jpg" }], reviewedPhotoCount: 1, availablePhotoCount: 1,
        photoCoverage: { attempted: 1, failed: 0, omitted: 0, duplicates: 0 }, conditionAssessment: { condition: "moderately-played", grade: 5, confidence: "medium", summary: "Edge wear.", findings: [],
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
        let choices = [charizard], finish = "holo", withPick = false;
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
                    requiresReview: !exact, catalogStatus: exact ? "matched" : "ambiguous",
                    criteria: { ...body.defaults, name: card?.name ?? "Charizard", ...(exact && { set: card.set, number: card.number }), finish, edition: "any",
                        grader: "raw", condition: "any", ...body.overrides } } });
            }
            if (url.pathname === "/api/card-search/run") {
                const criteria = route.request().postDataJSON(); runs.push(criteria);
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
        // One width stands in for a browser that cannot size the box in CSS.
        if (width === 360) await page.addInitScript(() => {
            const supports = CSS.supports.bind(CSS);
            CSS.supports = (...args) => args[0] !== "field-sizing" && supports(...args);
        });
        await page.goto(origin);
        if (width === 360) await page.addStyleTag({ content: "textarea { field-sizing: fixed !important; }" });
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
        await page.getByRole("button", { name: /^Edition/ }).click();
        await page.locator('[data-option="edition"]').getByRole("button", { name: "1st Edition", exact: true }).click();
        await shows("Charizard · Base Set · 4/102 · 1999 1st Edition Holo", "a chosen edition");
        await page.locator('[data-option="edition"]').getByRole("button", { name: "Any edition", exact: true }).click();
        await shows(title, "any edition");

        // Typing in the middle keeps the cursor there and keeps the untouched set and number.
        await box.evaluate(el => { el.focus(); el.setSelectionRange(9, 9); });
        await page.keyboard.type(" ex");
        await shows("Charizard ex · Base Set · 4/102 · 1999 Holo", "an edit in the middle");
        assert.equal(await box.evaluate(el => el.selectionStart), 12);
        await page.getByRole("button", { name: /^Printing.*Base Set 4\/102/ }).waitFor();
        await search();
        assert.deepEqual([asked[2].input, asked[2].defaults.set, asked[2].defaults.number], ["Charizard ex · 1999 Holo", "Base Set", "4/102"]);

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
        await shows("Pikachu with Grey Felt Hat · Scarlet & Violet Black Star Promos · 85 · 2023 Holo", "a long title");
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
        // An edit makes it a new search again.
        await box.press("End"); await page.keyboard.type(" near mint");
        await search();
        assert.deepEqual([asked.length, runs.length], sentSoFar.map(n => n + 1));

        await box.fill("two\nlines");
        await shows("two lines", "pasted lines");
        assert.deepEqual(errors, []);
        await page.close();
    }
});
