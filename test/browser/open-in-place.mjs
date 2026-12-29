// The price lookup opens inside Find: in place of the card's box, or under the favorites; on a phone it fills the screen.
// A whole graded search with made-up sales. No logins or provider requests. Set POKESCOUT_SHOTS to a folder to keep pictures.
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { dealCriteriaKey, dealEvidenceKey } from "../../shared/deals.ts";
import { pokescoutPrice } from "../../shared/pokescout-price.ts";
import { clearStampArea } from "../search/printing-fixture.ts";
import { fixtureServer } from "./fixture-server.mjs";

const searchId = "a23e726a-0323-442a-bd36-e57d5bed6015", zip = "60601", at = new Date().toISOString(), today = at.slice(0, 10);
const ago = days => new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10);
const art = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="250" height="350"><rect width="250" height="350" fill="#b8522e"/><rect x="20" y="20" width="210" height="60" fill="#eee"/></svg>');
const criteria = { name: "Ninetales", number: "12/102", set: "Base Set", condition: "any", grader: "PSA", grade: "7", finish: "holo", edition: "any", maxPrice: null, minPrice: null };
const card = { catalogId: "pkmnprices-base1-12", name: "Ninetales", number: "12/102", set: "Base Set", year: 1999, finishes: ["holo"], image: null, evidence: "catalog" };
const printing = { catalogId: card.catalogId, name: card.name, set: card.set, number: card.number, finish: "holo", edition: null, firstEdition: false, image: null };
const value = target => {
    const sales = Array.from({ length: 56 }, (_, i) => ({ id: i, counted: true, condition: target.kind === "graded" ? null : target.condition === "any" ? "LP" : target.condition, conditionFrom: "title", title: `Ninetales sale ${i}`,
        price: 65 - i * .15 + i * 7 % 11, soldOn: ago(2 + i * 3), saleType: i % 3 ? "fixed_price" : "auction", url: null }));
    return { printing, pokescout: pokescoutPrice(target, sales, today, null), tcgplayer: [], target, sales, otherSaleIds: [], conditions: [], mix: { LP: 1 }, notes: [], checkedAt: at,
        estimate: { price: 60, estimated: false, basis: "", salesUsed: 56, inCondition: 56, windowDays: 180 } };
};
const listings = [60.65, 71.12, 74.99].map((total, i) => ({ id: `v1|12000000000${i}|0`, title: "1999 Pokemon Base Set Ninetales 12/102 PSA 7", url: `https://www.ebay.com/itm/12000000000${i}`,
    image: art, images: [art], sourceFingerprint: String(i).repeat(64), price: total, shipping: 0, total, seller: { username: "fixture", feedbackPercentage: 99.8, feedbackScore: 100 },
    condition: "Graded", checkedAt: at, detailStatus: "refreshed", match: "candidate", reasons: [] }));
const reviews = Object.fromEntries(listings.map(row => [row.id, { screened: true, offerChecked: true, result: { listingId: row.id, checkedAt: at, sourceFingerprint: row.sourceFingerprint, verdict: "likely-match", identityStatus: "confirmed", analysisOutcome: "assessed",
    mode: "deep", reviewStage: "condition", conditionStatus: "not-required", reviewStatus: "complete", printingStatus: "not-required", summary: "Fixture", observations: [], warnings: [], remainingQuestions: [], unresolvedFields: [],
    photos: [{ url: art, index: 1 }], limitations: "", reviewedPhotoCount: 1, availablePhotoCount: 1, photoCoverage: { attempted: 1, failed: 0, omitted: 0, duplicates: 0 }, eligibleForComparison: true,
    slabLabel: { grade: "7", grader: "PSA", edition: "unlimited", finish: "holo", photoIndex: 1 },
    resolvedIdentity: ["grader", "grade"].map(field => ({ field, source: "photo", value: criteria[field], photoIndices: [1], evidence: "Label", sellerCorrections: [] })),
    refreshedTerms: { price: row.price, shipping: 0, total: row.total, shippingDestination: zip, checkedAt: at, availability: "ACTIVE" } } }]));
const evaluation = { status: "complete", searchId, criteriaKey: dealCriteriaKey(criteria), shippingDestination: zip, checkedAt: at, basis: "current-offer-comparison",
    recommendations: listings.map((row, i) => ({ listingId: row.id, label: i ? "good-deal" : "best-overall", reason: "Lowest delivered price.", sourceFingerprint: row.sourceFingerprint, total: row.total })),
    evaluatedListingIds: listings.map(row => row.id), excludedListingIds: [], evidence: listings.map(row => ({ listingId: row.id, key: dealEvidenceKey(reviews[row.id].result) })), marketComparisons: [], notice: "" };
const run = [{ type: "batch", criteria, data: { searchId, query: "Ninetales", checkedAt: at, shippingDestination: zip, totalFound: 3, searched: 3, detailChecks: 3, excluded: 0, verified: [], candidates: listings,
    identityCandidateIds: listings.map(row => row.id), best: null, notice: "" } }, { type: "phase", phase: "reviewing", total: 3 },
    ...listings.map((row, i) => ({ type: "reviewed", listingId: row.id, entry: reviews[row.id], completed: i + 1 })),
    { type: "outcome", outcome: { status: "complete", note: "", criteria, reviews, groups: [], evaluation } }].map(event => JSON.stringify(event) + "\n").join("");

// The same three as an ungraded search in any condition and edition. The best one is a lightly played 1st Edition.
const rawCriteria = { ...criteria, grader: "raw", grade: "" };
const rawReviews = Object.fromEntries(listings.map((row, i) => { const { slabLabel: _, ...rest } = reviews[row.id].result; return [row.id, { screened: true, offerChecked: true, result: { ...rest, photos: [...rest.photos, { index: 2, url: "/favorites/base1-4.png?reverse" }], reviewedPhotoCount: 2, availablePhotoCount: 2, photoCoverage: { ...rest.photoCoverage, attempted: 2 }, conditionStatus: "complete", printingAssessment: clearStampArea(), identityAnalysis: "full-photo-assessment",
    resolvedIdentity: [{ field: "edition", source: "photo", value: i ? "unlimited" : "first-edition", photoIndices: [1], evidence: "The stamp area.", sellerCorrections: [] }],
    conditionAssessment: { condition: "lightly-played", grade: 6, cgcGrade: 6.5, summary: "Light wear.", confidence: "high", coverage: { front: true, back: true, surface: true }, findings: [{ area: "corners", severity: "minor", detail: "Light wear", photoIndices: [1] }, { area: "front", severity: "none-visible", photoIndices: [1], detail: "Front visible." }, { area: "back", severity: "none-visible", photoIndices: [2], detail: "Back visible." }] } } }]; }));
const rawRun = run.trim().split("\n").map(line => {
    const event = JSON.parse(line);
    if (event.criteria) event.criteria = rawCriteria;
    if (event.type === "reviewed") event.entry = rawReviews[event.listingId];
    if (event.type === "outcome") Object.assign(event.outcome, { criteria: rawCriteria, reviews: rawReviews, evaluation: { ...evaluation, criteriaKey: dealCriteriaKey(rawCriteria), evidence: listings.map(row => ({ listingId: row.id, key: dealEvidenceKey(rawReviews[row.id].result) })) } });
    return JSON.stringify(event) + "\n";
}).join("");

test("the price lookup opens in the page, and fills the screen on a phone", async t => {
    const server = await fixtureServer(t), root = server.resolvedUrls.local[0], origin = new URL(root).origin;
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const start = async (width, search = true, lateFrames = false, raw = false, limited = false) => {
        const phone = width <= 640, page = await browser.newPage({ viewport: { width, height: phone ? 844 : 1300 }, hasTouch: phone, reducedMotion: "reduce", deviceScaleFactor: process.env.POKESCOUT_SHOTS && phone ? 2 : 1 });
        page.setDefaultTimeout(8000);
        page.asked = []; page.errors = []; page.on("pageerror", error => page.errors.push(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="max-width:1784px;margin:auto;padding:16px"></main>' });
            if (url.pathname === "/api/card-search/interpret") return route.fulfill({ json: { input: "Ninetales", criteria: raw ? rawCriteria : criteria, choices: [card], catalogStatus: "complete", requiresReview: false, truncated: false } });
            if (url.pathname === "/api/card-search/run") return route.fulfill({ contentType: "application/x-ndjson", body: raw ? rawRun : limited
                ? run.replace('"outcome":{"status":"complete","note":""', '"outcome":{"status":"limited","note":"This comparison covers the listings checked within the search budget."') : run });
            if (url.pathname === "/api/value") page.asked.push(route.request().postDataJSON());
            if (url.pathname === "/api/value") return route.fulfill({ json: value(route.request().postDataJSON().target) });
            if (url.pathname === "/api/value/prices") return route.fulfill({ json: { printing, tcgplayer: [] } });
            if (url.pathname === "/api/value/history" || url.pathname === "/api/value/volume") return route.fulfill({ json: { days: [] } });
            if (url.pathname === "/api/value/printings" && raw) return route.fulfill({ json: { options: [
                { ...printing, set: "Base Set (Shadowless)", firstEdition: true, edition: "first-edition", catalogId: "pkmnprices-112" }
            ] } });
            if (url.pathname === "/api/value/find" || url.pathname === "/api/value/printings") return route.fulfill({ json: { options: [printing] } });
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { zip, costUsd: 0, options: [printing] } });
            return route.continue();
        });
        // A busy computer can run a requested frame only after a quick search has already finished.
        if (lateFrames) await page.addInitScript(() => { const frame = window.requestAnimationFrame; window.requestAnimationFrame = work => setTimeout(() => frame(work), 700); });
        await page.goto(root);
        await page.evaluate(async () => {
            const { React, createRoot, CardSearch } = await import("/test/browser/raw-fixture.jsx");
            createRoot(document.getElementById("root")).render(React.createElement(CardSearch, { onShippingSettings() {} }));
        });
        page.field = page.getByRole("textbox", { name: "Card name" });
        page.link = page.getByRole("button", { name: "See its value" });
        if (search) {
            await page.field.fill("Ninetales");
            await page.field.press("Enter");
            await page.getByRole("heading", { name: "Best picks" }).waitFor();
        }
        page.shot = name => process.env.POKESCOUT_SHOTS && page.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/${name}-${width}.png` });
        page.clean = async box => {
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `sideways at ${width}`);
            assert.deepEqual(await box.evaluate(element => { const edge = element.getBoundingClientRect(); return [...element.querySelectorAll("button, h3, h4, p, select, svg")].filter(item => { const r = item.getBoundingClientRect(); return r.width && (r.left < edge.left - 1 || r.right > edge.right + 1); }).map(item => item.textContent.slice(0, 40)); }), []);
            assert.deepEqual(page.errors, []);
        };
        return page;
    };
    const focused = locator => locator.evaluate(element => element === document.activeElement);

    await t.test("the sticky progress controls stay above a graded stack while scrolling", async () => {
        const page = await start(390, false);
        await page.evaluate(body => {
            const real = window.fetch, stream = new TransformStream(), writer = stream.writable.getWriter();
            window.fetch = (input, init) => String(input).endsWith("/api/card-search/run") ? Promise.resolve(new Response(stream.readable)) : real(input, init);
            void writer.write(new TextEncoder().encode(body));
        }, run.slice(0, run.indexOf('{"type":"outcome"')) + JSON.stringify({ type: "preview", evaluation }) + "\n");
        await page.field.fill("Ninetales");
        await page.field.press("Enter");
        const stack = page.locator("[data-spots] [data-stack]").first();
        await stack.waitFor();
        await page.getByRole("heading", { name: "Card to beat" }).waitFor();
        const stop = page.getByRole("button", { name: "Stop checking" });
        await stop.waitFor();
        await stack.locator("[data-copy]").first().waitFor();
        await stack.evaluate(node => scrollBy({ top: node.getBoundingClientRect().top - 80, behavior: "instant" }));
        await page.waitForFunction(() => {
            const stack = document.querySelector("[data-spots] [data-stack]");
            const panel = document.querySelector("[data-follows]");
            if (stack.getBoundingClientRect().top > 100) scrollBy(0, stack.getBoundingClientRect().top - 80);
            return panel.getBoundingClientRect().top < 20 && stack.getBoundingClientRect().top < 100;
        });
        if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: process.env.POKESCOUT_SHOTS + "/stack.png", scale: "css" });
        assert.ok(await stack.evaluate(node => {
            const panel = document.querySelector("[data-follows]"), a = panel.getBoundingClientRect(), b = node.getBoundingClientRect();
            const x = b.left + b.width / 2, y = (a.bottom + b.top) / 2;
            return b.top < a.bottom && panel.contains(document.elementFromPoint(x, y));
        }));
        await stop.tap({ trial: true });
        await page.close();
    });

    await t.test("graded picks replace the live panel even when the search reaches its budget", () => Promise.all([390, 820, 1440].map(async width => {
        const page = await start(width, true, false, false, true);
        const results = page.getByRole("region", { name: "Search results" });
        await results.getByText("Search finished").waitFor();
        await results.getByText(/within the search budget/).waitFor();
        assert.equal(await page.getByRole("region", { name: /^Cards? to beat$/ }).count(), 0);
        const picks = results.getByRole("list", { name: "Best picks" });
        assert.equal(await picks.locator(":scope > li > article").count(), 3);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.POKESCOUT_SHOTS) await results.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/best-${width}.png`, scale: "css" });
        const second = picks.getByRole("button", { name: /^Copy 2:/ });
        await second.evaluate(node => node.scrollIntoView({ block: "center" }));
        if (width === 390) await second.tap(); else await second.press("Enter");
        assert.deepEqual(page.errors, []);
        await picks.locator('li:nth-child(2) > article[data-expanded="true"]').waitFor();
        assert.deepEqual(page.errors, []);
        await page.close();
    })));

    await t.test("on larger screens the card's box becomes the lookup and the deals stay in use below it", () => Promise.all([700, 820, 1180, 1440, 2560].map(async width => {
        const page = await start(width), before = await page.locator("section[aria-labelledby=your-card-name]").boundingBox();
        await page.link.click();
        const box = page.getByRole("region", { name: "Ninetales · Base Set 12/102" });
        await box.getByText("Buy It Now, today").waitFor();
        assert.equal(await page.getByRole("dialog").count(), 0);
        assert.equal(await page.link.count(), 0);
        const now = await box.boundingBox(), deals = await page.getByRole("heading", { name: "Best picks" }).boundingBox();
        assert.deepEqual([now.x, now.y, now.width].map(Math.round), [before.x, before.y, before.width].map(Math.round), `it moved at ${width}`);
        assert.ok(deals.y >= now.y + now.height, "the deals are under it");
        assert.equal(await page.evaluate(() => document.body.style.overflow), "");
        await page.clean(box);
        await page.shot("open");
        const sales = box.getByRole("button", { name: /behind this price/ });
        assert.match(await sales.textContent(), /^See the 56 sales behind this price/);
        assert.equal(await box.getByText("eBay sold listings").count(), 0);
        await sales.click();
        await box.getByText("eBay sold listings").waitFor();
        await page.clean(box);
        await page.shot("sales");
        await box.getByRole("button", { name: "Close price lookup" }).click();
        await page.link.waitFor();
        assert.ok(await focused(page.link), "focus goes back to the link");
        const y = (await page.link.boundingBox()).y;
        assert.ok(y >= 0 && y < 1300, "and the link is in view");
        await page.close();
    })));

    await t.test("Find resolves Base Set Squirtle 063/102 to the 1st Edition price record and retains PSA 8", async () => {
        const page = await start(390, false);
        const query = { ...criteria, name: "Squirtle", number: "063/102", edition: "first-edition", finish: "non-holo", grade: "8" };
        const choice = { ...card, name: query.name, number: query.number, finishes: [query.finish], catalogId: "pkmnprices-63" };
        await page.route("**/api/card-search/interpret", route => route.fulfill({ json: { input: query.name, criteria: query, choices: [choice], catalogStatus: "complete", requiresReview: false } }));
        const first = { ...printing, set: "Base Set (Shadowless)", name: query.name, number: "63/102", finish: query.finish, firstEdition: true, edition: query.edition, catalogId: "pkmnprices-163" };
        const lookups = [];
        await page.route("**/api/value/printings", route => {
            lookups.push(route.request().postDataJSON());
            return route.fulfill({ json: { options: [
            { ...first, firstEdition: false, edition: "shadowless", catalogId: "pkmnprices-263" },
            { ...first, number: "64/102", catalogId: "pkmnprices-164" }, first
            ] } });
        });
        await page.route("**/api/value", route => {
            const request = route.request().postDataJSON();
            page.asked.push(request);
            return route.fulfill({ json: { ...value(request.target), printing: first } });
        });
        await page.route("**/api/card-search/run", route => route.fulfill({ contentType: "application/x-ndjson", body: JSON.stringify({ type: "outcome", outcome: { status: "no-listings", criteria: query, groups: [], reviews: {}, note: "", evaluation: null } }) + "\n" }));
        await page.field.fill(query.name);
        await page.field.press("Enter");
        await page.link.tap();
        await page.getByText("Buy It Now, today").waitFor();
        assert.deepEqual(lookups, [{ name: "Squirtle", number: query.number, set: first.set }]);
        for (const request of page.asked) assert.deepEqual([request.catalogId, request.firstEdition, request.finish], [first.catalogId, true, query.finish]);
        assert.deepEqual(page.asked.find(request => request.target.kind === "graded")?.target,
            { kind: "graded", grader: "PSA", grade: "8", qualifier: null });
        await page.shot("squirtle");
        await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).first().tap();
        const count = page.asked.length;
        await page.route("**/api/value/printings", route => route.fulfill({ json: { options: [printing] } }));
        await page.link.tap();
        await page.getByText(/couldn’t match this edition/).waitFor();
        assert.equal(page.asked.length, count);
        assert.deepEqual(page.errors, []);
        await page.close();
    });

    await t.test("the value opens on the best pick's condition and printing", () => Promise.all([390, 1440].map(async width => {
        const page = await start(width, true, false, true);
        await page.link.click();
        await page.getByText("Lightly Played").first().waitFor();
        await page.getByText("Buy It Now, today").waitFor();
        assert.ok(page.asked.length > 0);
        for (const { target, firstEdition } of page.asked) assert.deepEqual([target, firstEdition], [{ kind: "raw", condition: "LP" }, true]);
        assert.deepEqual(page.errors, []);
        await page.shot("pick-value");
        await page.close();
    })));

    await t.test("a search that finishes before its first frame leaves the page where it was", async () => {
        const page = await start(820, true, true);
        await page.waitForTimeout(1200);
        assert.equal(await page.evaluate(() => scrollY), 0);
        await page.close();
    });

    await t.test("Escape closes one thing at a time, and never the lookup from the search box", async () => {
        const page = await start(1440);
        await page.link.click();
        const box = page.getByRole("region", { name: "Ninetales · Base Set 12/102" });
        await box.getByRole("button", { name: "In a store?" }).click();
        await box.getByRole("region", { name: /store|shop|offer/i }).first().waitFor();
        await page.keyboard.press("Escape");
        await box.getByRole("button", { name: "In a store?", expanded: false }).waitFor();
        await page.field.focus();
        await page.keyboard.press("Escape");
        await box.waitFor();
        await box.getByRole("button", { name: "CGC", exact: true }).focus();
        await page.keyboard.press("Escape");
        await page.link.waitFor();
        // A new search starts with the lookup closed.
        await page.link.click();
        await box.waitFor();
        await page.getByRole("button", { name: "New search" }).first().click();
        await box.waitFor({ state: "detached" });
        await page.field.fill("Ninetales");
        await page.field.press("Enter");
        await page.link.waitFor();
        assert.equal(await box.count(), 0);
        await page.close();
    });

    await t.test("a phone gets the whole screen", () => Promise.all([360, 390].map(async width => {
        const page = await start(width);
        await page.link.click();
        const panel = page.getByRole("dialog", { name: "Ninetales · Base Set 12/102" });
        await panel.getByText("Buy It Now, today").waitFor();
        await panel.getByText("eBay sold listings").waitFor();
        await page.waitForTimeout(400);
        assert.deepEqual(await panel.boundingBox(), { x: 0, y: 0, width, height: 844 });
        await page.clean(panel);
        await page.shot("open");
        await panel.getByRole("button", { name: "Close" }).first().click();
        await panel.waitFor({ state: "hidden" });
        assert.ok(await focused(page.link));
        await page.close();
    })));

    await t.test("a favorite's value opens under the favorites, and follows the one pressed", () => Promise.all([390, 820, 2560].map(async width => {
        const page = await start(width, false), values = page.getByRole("button", { name: /^See the value of/ });
        await values.first().click();
        const box = page.getByRole(width < 641 ? "dialog" : "region", { name: / · / });
        await box.getByText("Pokescout price").first().waitFor();
        await page.clean(box);
        await page.shot("favorite");
        if (width > 640) {
            const top = (await box.boundingBox()).y;
            assert.ok(top >= 0 && top <= 650, `it opened out of sight, at ${top}`);
            await values.nth(1).click();
            assert.equal(await values.nth(1).getAttribute("aria-expanded"), "true");
            assert.equal(await box.count(), 1);
            await values.nth(1).click();
            await box.waitFor({ state: "detached" });
        }
        await page.close();
    })));
});
