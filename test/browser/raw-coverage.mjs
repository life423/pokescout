import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

test("Find filters fit without sideways scrolling and keep the selections reachable", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ hasTouch: true, reducedMotion: "reduce", serviceWorkers: "block" });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin || route.request().method() !== "GET") {
            errors.push(url.pathname);
            return route.abort();
        }
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
            body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="padding:16px 16px 96px"></main>' });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { zip: "12345" } });
        if (url.pathname === "/favorites/catalog.json") return route.fulfill({ json: [] });
        if (url.pathname.startsWith("/favorites/")) return route.fulfill({ path: "client/public/favorites/base1-4.png" });
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot, CardSearch } = await import("/test/browser/raw-fixture.jsx");
        createRoot(document.getElementById("root")).render(React.createElement(CardSearch, { onShippingSettings() {} }));
    });
    const form = page.locator("form").filter({ has: page.locator("#card-name") });
    const filter = label => form.getByRole("button", { name: new RegExp("^" + label) }).first();
    const panel = page.locator("#search-option-panel");
    await form.getByRole("button", { name: /Ships to 12345/ }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    async function layout(width, state, expected = 6) {
        await page.setViewportSize({ width, height: state === "landscape" ? 390 : 852 });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        if (process.env.POKESCOUT_UI_AUDIT === "1")
            await form.screenshot({ path: "output/find-" + state + "-" + width + ".png", animations: "disabled" });
        const controls = form.locator('button[aria-controls="search-option-panel"], button[aria-label*="ZIP"]');
        assert.equal(await controls.count(), expected + 1);
        const clipped = await controls.evaluateAll(buttons => buttons.flatMap(button => {
            const box = button.getBoundingClientRect();
            const dock = button.form.getBoundingClientRect();
            // Measure real content. The decorative focus halo extends 10px beyond each button.
            const content = document.createRange();
            content.selectNodeContents(button);
            const text = content.getBoundingClientRect();
            const strip = button.parentElement;
            const sideways = /auto|scroll/.test(getComputedStyle(strip).overflowX) && strip.scrollWidth > strip.clientWidth;
            return box.x < dock.x || box.right > dock.right || box.height < 44 || box.width < 44 ||
                text.left < box.left - 1 || text.right > box.right + 1 || sideways ? [button.textContent] : [];
        }));
        assert.deepEqual(clipped, [], state + " at " + width + "px");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    for (const width of [393, 320, 360, 390, 430, 480, 640, 820, 1440]) await layout(width, "initial");
    await page.setViewportSize({ width: 393, height: 852 });
    await page.locator("#card-name").fill("Alakazam");
    for (const [label, choice] of [["Condition", "Mint"], ["Finish", "Reverse holo"], ["Edition", "1st Edition"]]) {
        await filter(label).tap();
        if (label === "Condition") {
            // Test before Playwright scrolls an offscreen option into view for the next tap.
            await panel.waitFor();
            const visible = await panel.evaluate(el => {
                const rect = el.getBoundingClientRect();
                return rect.top >= 0 && rect.bottom <= innerHeight - 76;
            });
            assert.equal(visible, true, "opening Condition should show choices above the mobile navigation");
        }
        await panel.getByRole("button", { name: choice, exact: true }).tap();
        if (label === "Condition") await layout(393, "open");
        await panel.getByRole("button", { name: "Close options" }).tap();
        assert.ok((await filter(label).textContent()).includes(choice));
    }
    await filter("Price").tap();
    await page.locator("#card-max-price").fill("100");
    await page.locator("#card-min-price").fill("200");
    await form.locator("#price-range-error").waitFor();
    await layout(320, "price-error");
    await page.locator("#card-min-price").fill("");
    assert.equal(await form.locator("#price-range-error").count(), 0);
    await filter("Printing").tap();
    await page.locator('input[name="card-set"]').fill("Base Set");
    await page.locator('input[name="card-number"]').fill("1/102");
    await filter("Printing").tap();
    for (const width of [320, 360, 393, 430, 480, 820, 1440]) await layout(width, "selected");
    await page.setViewportSize({ width: 393, height: 852 });
    await filter("Condition").tap();
    await panel.getByRole("button", { name: "Moderately played" }).tap();
    await filter("Condition").tap();
    await filter("Printing").tap();
    await page.locator('input[name="card-set"]').fill("Scarlet & Violet 151");
    await filter("Printing").tap();
    await layout(360, "long");
    await layout(844, "landscape");
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await layout(360, "larger-text");
    const auction = form.getByRole("button", { name: "Auctions", exact: true });
    assert.equal(await auction.evaluate(button => {
        const range = document.createRange();
        range.selectNodeContents(button.lastChild);
        return range.getClientRects().length;
    }), 1, "Auctions must not break midword when text doubles");
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    await page.setViewportSize({ width: 393, height: 852 });
    await filter("Condition").focus();
    await page.keyboard.press("Enter");
    const selected = panel.getByRole("button", { name: "Moderately played" });
    await selected.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-pressed") === "true");
    assert.equal(await selected.evaluate(el => el === document.activeElement), true);
    await page.keyboard.press("Escape");
    assert.equal(await filter("Condition").getAttribute("aria-expanded"), "false");
    assert.equal(await filter("Condition").evaluate(el => el === document.activeElement), true);
    await form.getByRole("button", { name: "Auctions", exact: true }).tap();
    await filter("Card type").focus();
    await page.keyboard.press("Enter");
    await panel.getByRole("button", { name: "PSA", exact: true }).tap();
    await panel.getByRole("button", { name: "Close options" }).tap();
    await layout(393, "graded", 5);
    assert.equal(await form.getByRole("button", { name: "Auctions", exact: true }).getAttribute("aria-pressed"), "true");
    assert.deepEqual(errors, []);
});

test("Mint search waits for one photographed printing before reporting a result", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const criteria = { name: "Alakazam", number: "", set: "", edition: "any", finish: "any", grader: "raw",
        condition: "mint", year: 0, grade: "", minPrice: null, maxPrice: null };
    const data = { searchId: "offline", shippingDestination: "12345", query: "Alakazam", searched: 596,
        detailChecks: 158, verified: [], candidates: [], checkedAt: new Date().toISOString() };
    const group = (set, number, finish, count) => ({
        key: JSON.stringify([criteria.name, set, number, finish]),
        card: { catalogId: set, name: criteria.name, set, number, year: null, finishes: [finish] },
        criteria: { ...criteria, set, number, finish }, listingIds: Array.from({ length: count }, (_, i) => set + i)
    });
    const base = group("Base Set", "001/102", "holo", 11);
    const expedition = group("Expedition", "033/165", "reverse-holo", 5);
    const outcome = { criteria, evaluation: null, reviews: {}, status: "needs-selection", groups: [base, expedition], note: "Choose a printing." };
    for (const width of [320, 448, 820, 1440]) {
        const page = await browser.newPage({ viewport: { width, height: 832 }, hasTouch: true, serviceWorkers: "block",
            reducedMotion: width === 448 ? "no-preference" : "reduce" });
        page.setDefaultTimeout(6000);
        const errors = [], searches = [], selections = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
                body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="padding:16px 16px 96px"></main>' });
            if (url.pathname === "/api/card-search/interpret") return route.fulfill({ json: { input: criteria.name,
                criteria, year: null, source: "ai", catalogStatus: "unavailable", choices: [], requiresReview: false, notes: [] } });
            const stream = events => route.fulfill({ contentType: "application/x-ndjson", body: events.map(event => JSON.stringify(event) + "\n").join("") });
            if (url.pathname === "/api/card-search/run") {
                searches.push(route.request().postDataJSON().condition);
                return stream([{ type: "batch", criteria, data }, { type: "outcome", outcome }]);
            }
            if (url.pathname === "/api/card-search/run/continue") {
                const body = route.request().postDataJSON();
                selections.push(body);
                // Lost request before the server received a choice. Reattaching
                // should replay the picker on the same run, never start another.
                if (width === 448 && selections.length === 1) return route.abort();
                if (body.selected === undefined)
                    return stream([{ type: "batch", criteria, data }, { type: "outcome", outcome }]);
                const selected = outcome.groups.find(g => g.key === body.selected);
                if (!selected) return route.abort();
                return stream([{ type: "batch", criteria, data }, { type: "resolved", group: selected },
                    { type: "outcome", outcome: { ...outcome, criteria: selected.criteria, status: "no-eligible", groups: [], note: "" } }]);
            }
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { zip: "12345", costUsd: 0 } });
            if (url.pathname === "/favorites/catalog.json") return route.fulfill({ json: [] });
            return route.continue();
        });
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot, CardSearch } = await import("/test/browser/raw-fixture.jsx");
            createRoot(document.getElementById("root")).render(React.createElement(CardSearch, { onShippingSettings() {} }));
        });
        const button = name => page.getByRole("button", { name, exact: typeof name === "string" });
        await button(/Ships to 12345/).waitFor();
        await page.locator("#card-name").fill("Alakazam");
        await button(/^Condition/).tap();
        await button("Mint").tap();
        await button("Close options").tap();
        await button("Find deals").tap();
        const picker = page.getByRole("region", { name: "Choose a photographed printing" });
        await picker.waitFor();
        await page.getByText("Choose a version to continue").waitFor();
        assert.equal(await page.getByText(/No Mint copy|No matching offers|search a shorter card name|No recommendation/).count(), 0);
        assert.equal(await page.getByRole("region", { name: "Search results" }).count(), 0);
        const title = picker.getByRole("heading");
        async function checkPicker() {
            await page.waitForFunction(() => document.activeElement?.textContent === "Which version are you looking for?");
            assert.ok(await title.evaluate(el => el.getBoundingClientRect().top >= 0));
            const first = picker.getByRole("button").first();
            assert.ok(await first.evaluate(el => {
                const box = el.getBoundingClientRect();
                return box.height >= 44 && box.top >= 0 && box.bottom <= innerHeight - 76;
            }), "first printing is above the mobile dock before any touch or automated scrolling");
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        }
        await checkPicker();
        if (process.env.POKESCOUT_UI_AUDIT === "1")
            await page.screenshot({ path: "output/find-printing-" + width + ".png", animations: "disabled" });
        const choice = width === 820 ? expedition : base;
        const option = picker.getByRole("button", { name: new RegExp(choice.card.set) });
        if (width === 1440) {
            await page.keyboard.press("Tab");
            assert.ok(await option.evaluate(el => el === document.activeElement));
            await page.keyboard.press("Enter");
        } else await option.tap();
        if (width === 448) {
            await button("Resume search").tap();
            await checkPicker();
            assert.equal(await page.getByRole("region", { name: "Search results" }).count(), 0);
            await option.tap();
        }
        await page.getByText("No Mint copy passed the checks").waitFor();
        assert.equal(await picker.count(), 0);
        await button(new RegExp("^Printing " + choice.card.set + " " + choice.card.number)).waitFor();
        await button("Condition Mint").waitFor();
        await button(choice === base ? "Finish Holo" : "Finish Reverse holo").waitFor();
        assert.deepEqual(searches, ["mint"]);
        const request = { searchId: data.searchId, selected: choice.key };
        assert.deepEqual(selections, width === 448 ? [request, { searchId: data.searchId }, request] : [request]);
        assert.deepEqual(errors, []);
        await page.close();
    }
});

test("responsive raw results show seller risk, readable shipping prices, safe status inset, stopped and partial outcomes", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    for (const [width, timedOut, disconnect, stop] of [[412, true, false, "manual"], [412, true, false, "server"],
        [360, false], [820, false, true], [1440, false, true], [2560, false], [360, true], [390, false, true]]) {
        const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: width < 1000 });
        const errors = [], stopRequests = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", async route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
                body: '<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>' });
            if (url.pathname === "/api/card-search/run/stop") {
                stopRequests.push(route.request().postDataJSON().searchId);
                return route.fulfill({ status: 204 });
            }
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { zip: "12345", costUsd: 0 } });
            return route.continue();
        });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(origin);
        await page.addStyleTag({ content: ":root { --status-inset: 32px; }" });
        await page.evaluate(async () => {
            const { React, createRoot, SearchListingCard, PriceRail } = await import("/test/browser/raw-fixture.jsx");
            const listing = { id: "v1|123456789012|0", title: "Raichu 14/102 Damaged", price: 19.99, total: 19.99,
                shipping: 0, condition: "Ungraded", images: [], reasons: [], match: "candidate" };
            const result = { listingId: listing.id, photos: [], warnings: [], observations: [], remainingQuestions: [],
                conditionStatus: "complete", reviewStage: "condition", conditionAssessment: { condition: "moderately-played",
                grade: 5, confidence: "medium", findings: [], coverage: { front: true, back: true } } };
            createRoot(document.getElementById("root")).render(React.createElement(SearchListingCard, {
                listing, review: { state: { result } }, onShowListing() {} }));
            const rail = document.body.appendChild(document.createElement("aside"));
            rail.style.margin = "0 16px";
            const listings = Array.from({ length: 50 }, (_, n) => ({ id: String(n), price: 13.95 + n / 10, delivered: false }));
            const railRoot = createRoot(rail);
            // The first result can arrive before any prices are known.
            railRoot.render(React.createElement(PriceRail, { listings: [], photos: [], finished: false, remaining: 50 }));
            window.showPrices = () => railRoot.render(React.createElement(PriceRail, { listings, photos: listings.map(row => ({ ...row, verdict: "pass" })),
                finished: false, remaining: 3 }));
            document.body.style.minHeight = "200vh";
        });
        await page.locator("#root").getByText(/Seller’s title says “Damaged”/).waitFor({ timeout: 5000 });
        await page.evaluate(() => window.showPrices());
        assert.deepEqual(errors, []);
        await page.locator("aside").getByText(/\+ ship/).first().waitFor({ timeout: 3000 });
        await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
        const boxes = await page.locator("aside [role=img]").getByText(/\+ ship/).evaluateAll(labels =>
            labels.map(label => label.getBoundingClientRect().toJSON()));
        assert.ok(boxes.length > 1);
        // With reduced motion even sub-millisecond transitions can interpolate
        // a reused point's width, height and transform for a whole frame.
        const moving = await page.locator("aside [role=img]").getByText(/\+ ship/).evaluateAll(labels =>
            labels.some(label => getComputedStyle(label.parentElement).transitionProperty !== "none" &&
                parseFloat(getComputedStyle(label.parentElement).transitionDuration) > 0));
        assert.equal(moving, false, "reduced-motion labels should be positioned immediately");
        for (const a of boxes) for (const b of boxes) if (a !== b && Math.abs(a.top - b.top) < a.height)
            assert.ok(a.right <= b.left || b.right <= a.left, "shipping labels overlap at " + width);
        if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: "output/raw-warning-" + width + ".png" });
        await page.evaluate(() => scrollTo(0, 100));
        const layout = await page.evaluate(() => {
            const strip = getComputedStyle(document.body, "::before");
            return [strip.position, strip.height, strip.pointerEvents, strip.backgroundColor !== "rgba(0, 0, 0, 0)",
                document.documentElement.scrollWidth <= innerWidth];
        });
        assert.deepEqual(layout, ["fixed", "32px", "none", true, true]);
        if (width === 390 || width === 1440) {
            await page.evaluate(async () => {
                const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
                const { SearchProgress } = await import("/client/src/components/SearchProgress.tsx");
                const photos = ["busy", "busy", "pass", "unchecked", "fail"].map((verdict, i) => ({
                    id: String(i), image: "/client/public/favorites/base1-4.png", verdict, look: i ? "condition" : "identity",
                }));
                const progress = document.body.appendChild(document.createElement("div"));
                progress.id = "progressFixture";
                const root = createRoot(progress);
                window.removeProgress = () => { root.unmount(); progress.remove(); };
                root.render(React.createElement(SearchProgress, { stage: "assessing", graded: false, found: 10, planned: 10,
                    identified: 4, matched: 2, assessed: 1, photos, listings: [], onStop() {} }));
            });
            const progress = page.locator("#progressFixture");
            await progress.getByText("Unsure", { exact: true }).first().waitFor({ timeout: 3000 });
            const areas = progress.getByRole("complementary", { name: "Inspection lens" }).getByRole("list");
            assert.equal(await areas.locator('li[aria-current="step"]').count(), 1, "one current scan area");
            assert.equal(await areas.locator("small").count(), 0, "scan labels stay on a single row without reading subtitles");
            // Resolve OKLCH and color-mix through the browser. Verify meaning, not exact shades.
            const colors = await progress.evaluate(el => {
                const ctx = document.createElement("canvas").getContext("2d");
                const rgb = (selector, property = "color") => {
                    ctx.fillStyle = getComputedStyle(el.querySelector(selector))[property];
                    ctx.fillRect(0, 0, 1, 1);
                    return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
                };
                const label = state => rgb('li' + state + ' > span:last-child');
                return {
                    identity: label('[data-verdict="busy"][data-look="identity"]'),
                    condition: label('[data-verdict="busy"][data-look="condition"]'),
                    lens: rgb('aside[aria-label="Inspection lens"]', "backgroundColor"),
                    sweep: rgb('aside[aria-label="Inspection lens"] img + span', "backgroundColor"),
                    pass: label('[data-verdict="pass"]'),
                    unsure: label('[data-verdict="unchecked"]'),
                };
            });
            for (const key of ["identity", "condition", "lens", "sweep"]) {
                const [r, g, b] = colors[key];
                assert.ok(b > r && g > r, key + " should use blue or cyan during scanning");
            }
            const { pass, unsure } = colors;
            assert.ok(pass[1] > Math.max(pass[0], pass[2]), "accepted copies use green");
            assert.ok(unsure[0] >= unsure[1] && unsure[1] > unsure[2], "uncertain copies use amber");
            await progress.getByRole("button", { name: /Ruled out/ }).click({ timeout: 3000 });
            await progress.getByRole("list", { name: "Listings ruled out" }).waitFor({ timeout: 3000 });
            await page.evaluate(() => window.removeProgress());
        }
        // Reattach to a partial run with picks. A populated shortlist must
        // never turn a timed-out review into a complete comparison.
        await page.evaluate(async ({ timedOut, disconnect, stop }) => {
            const { dealCriteriaKey, dealEvidenceKey } = await import("/shared/deals.ts");
            const criteria = { name: "Raichu", number: "14/102", set: "Base Set", edition: "unlimited",
                finish: "holo", grader: "raw", condition: "any", year: 1999, grade: "", minPrice: null, maxPrice: null };
            const id = "v1|123456789012|0", checkedAt = new Date().toISOString(), searchId = "offline";
            const listing = { id, title: "Raichu 14/102", condition: "Ungraded", image: "/client/public/favorites/base1-4.png", images: [], reasons: [],
                match: "candidate", price: 19.99, shipping: 0, total: 19.99, checkedAt, detailStatus: "refreshed" };
            const data = { searchId, shippingDestination: "12345", query: "Raichu", searched: 595,
                detailChecks: 158, verified: [], candidates: [listing], checkedAt };
            const review = { listingId: id, checkedAt, sourceFingerprint: "fixture", mode: "deep",
                verdict: "likely-match", analysisOutcome: "assessed", reviewStatus: "complete", identityStatus: "confirmed",
                eligibleForComparison: true, printingAssessment: { release: "original-base-set", edition: "unlimited", confidence: "high",
                    observations: [{ feature: "variant-stamp", value: "absent", evidence: "Clear view", photoIndices: [1] }] }, printingStatus: "supported", unresolvedFields: [], observations: [],
                warnings: [], remainingQuestions: [], reviewStage: "condition", conditionStatus: "complete",
                photos: [{ index: 1, url: "https://i.ebayimg.com/images/g/fixture/s-l1600.jpg" }],
                reviewedPhotoCount: 1, availablePhotoCount: 1, photoCoverage: { attempted: 1, failed: 0, omitted: 0, duplicates: 0 },
                conditionAssessment: { condition: "moderately-played", grade: 5, cgcGrade: 5.5, confidence: "medium",
                    summary: "Edge wear.", findings: [{ area: "edges", severity: "moderate", detail: "Edge wear.", photoIndices: [1] }],
                    coverage: { front: true, back: true, surface: true } },
                refreshedTerms: { price: 19.99, shipping: 0, total: 19.99, shippingDestination: "12345", checkedAt, availability: "ACTIVE" } };
            const evaluation = { status: "complete", searchId, criteriaKey: dealCriteriaKey(criteria), shippingDestination: "12345",
                recommendations: [{ listingId: id, label: "best-overall", reason: "Edge wear", total: 19.99,
                    sellerCondition: "Heavily played (Poor)", sourceFingerprint: "fixture" }], evaluatedListingIds: [id],
                evidence: [{ listingId: id, key: dealEvidenceKey(review) }], marketComparisons: [], excludedListingIds: [] };
            const outcome = { criteria, evaluation, reviews: { [id]: { result: review, offerChecked: true } },
                groups: [], status: "partial", note: "Review window ended." };
            // A time-limited result still uses one expandable row per runner-up.
            if (!timedOut) {
                const second = "v1|987654321012|0";
                const photos = Array.from({ length: 6 }, (_, i) => ({ index: i + 1, url: `https://i.ebayimg.com/images/g/detail${i}/s-l1600.jpg` }));
                data.candidates.push({ ...listing, id: second, title: "Raichu 14/102 Base Set", images: photos.map(p => p.url), total: 21, price: 21 });
                const other = { ...review, listingId: second, photos, reviewedPhotoCount: 6, availablePhotoCount: 6,
                    refreshedTerms: { ...review.refreshedTerms, price: 21, total: 21 },
                    conditionAssessment: { ...review.conditionAssessment, grade: 4, cgcGrade: 4.5, condition: "heavily-played",
                        findings: [{ area: "edges", severity: "major", detail: "Extensive whitening and small chips along the back edges.", photoIndices: [1, 2, 3, 4, 5, 6] }] } };
                outcome.reviews[second] = { result: other, offerChecked: true };
                evaluation.recommendations.push({ listingId: second, label: "good-deal", reason: "Wear on back edges", total: 21, sourceFingerprint: "fixture" });
                evaluation.evaluatedListingIds.push(second);
                evaluation.evidence.push({ listingId: second, key: dealEvidenceKey(other) });
            }
            if (timedOut) {
                outcome.evaluation = { ...evaluation, status: "insufficient-evidence", recommendations: [], evaluatedListingIds: [], evidence: [] };
                outcome.reviews = Object.fromEntries(Array.from({ length: 189 }, (_, index) => {
                    const listingId = String(index);
                    return [listingId, { result: { ...review, listingId, reviewStage: "identity", identityStatus: "unconfirmed",
                        analysisOutcome: index ? "invalid-response" : "no-usable-photos" } }];
                }));
            }
            const original = window.fetch;
            window.searchRequests = [];
            window.fetch = (url, options) => url !== "/api/card-search/run/continue" ? original(url, options) :
                Promise.resolve(new Response(new ReadableStream({ start(controller) {
                    window.searchRequests.push(JSON.parse(options.body).searchId);
                    const send = event => controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
                    const batch = count => send({ type: "batch", criteria, data: { ...data,
                        identityCandidateIds: Array.from({ length: count }, (_, i) => i ? String(i) : id) } });
                    batch(187);
                    send({ type: "phase", phase: "reviewing", total: 187 });
                    batch(stop ? 475 : 549);
                    window.startCopyCheck = () => send({ type: "started", listingId: id });
                    window.reportCopy = stage => {
                        const result = stage === "identity" ? { ...review, reviewStage: "identity", conditionStatus: "pending", conditionAssessment: undefined }
                            : stage === "rejected" ? { ...review, identityStatus: "conflicting" } : review;
                        send({ type: "reviewed", listingId: id, entry: { result }, completed: 1 });
                    };
                    if (stop && window.searchRequests.length === 1) {
                        let completed = 0;
                        for (const [listingId, entry] of Object.entries(outcome.reviews).slice(0, 52))
                            send({ type: "reviewed", listingId, entry, completed: ++completed });
                        window.finishFixture = () => { send({ type: "stopped" }); controller.close(); };
                        return;
                    }
                    window.finishFixture = () => {
                        if (disconnect) {
                            disconnect = false;
                            controller.error(new TypeError("network error"));
                            return;
                        }
                        send({ type: "outcome", outcome }); controller.close();
                    };
                } })));
            sessionStorage.setItem("pokescout.pendingSearch", "offline");
            const { React, createRoot, CardSearch } = await import("/test/browser/raw-fixture.jsx");
            const main = document.body.appendChild(document.createElement("main"));
            main.style.cssText = "max-width: 1080px; margin-inline: auto";
            createRoot(main).render(
                React.createElement(CardSearch, { onShippingSettings() {} }));
        }, { timedOut, disconnect, stop });
        await page.getByRole("button", { name: "Resume search" }).click({ timeout: 3000 });
        if (stop) {
            await page.getByText(/52 of 475 listings checked/).first().waitFor({ timeout: 3000 });
            if (stop === "manual") await page.getByRole("button", { name: "Stop and show what's found" }).first().tap({ timeout: 3000 });
            else await page.evaluate(() => window.finishFixture());
            const heading = page.getByRole("region", { name: "Search results" }).getByRole("heading", { level: 2 });
            await page.getByRole("heading", { name: "Comparing current listings" }).waitFor({ state: "hidden", timeout: 3000 });
            assert.equal(await heading.innerText(), "Search incomplete", stop + " stop");
            await page.getByText(/Search stopped. Completed analysis is retained/).waitFor({ timeout: 3000 });
            assert.equal(await page.getByText(/No matching listing|No matching offers passed/).count(), 0);
            await page.getByText("What was checked").click({ timeout: 3000 });
            await page.getByText(/52 photo checks · 0 possible matches · 0 condition reviews/).waitFor({ timeout: 3000 });
            await page.getByRole("button", { name: "Finish checking" }).tap({ timeout: 3000 });
            await page.waitForFunction(() => window.searchRequests.length === 2, null, { timeout: 3000 });
            assert.deepEqual(await page.evaluate(() => window.searchRequests), ["offline", "offline"]);
            assert.deepEqual(stopRequests, stop === "manual" ? ["offline"] : []);
            await page.evaluate(() => window.finishFixture());
            await page.getByText(/No recommendation from this search/).waitFor({ timeout: 3000 });
            assert.deepEqual(errors, []);
            await page.close();
            continue;
        }
        await page.getByText(/0 of 549 listings checked/).first().waitFor({ timeout: 3000 });
        assert.equal(await page.locator("#card-name").inputValue(), "Raichu Base Set 14/102 1999 Unlimited Holo", "a reattached search names its card");
        if (!timedOut && !disconnect) {
            const panel = page.locator("main [data-state=running]");
            await page.evaluate(() => window.startCopyCheck());
            await panel.locator('[data-photo-id][data-look="identity"]').waitFor();
            const axis = panel.getByRole("img", { name: /^Price rail:/ }).locator(":scope > span").first();
            const baseline = await axis.boundingBox();
            await page.evaluate(() => window.reportCopy("identity"));
            const photo = panel.locator("[data-kept-id] img");
            const landed = await photo.elementHandle();
            await page.evaluate(() => window.startCopyCheck());
            await panel.locator('[data-verdict="busy"][data-look="condition"]').waitFor();
            assert.ok(await landed.isVisible(), "the same landed photo remains while condition is being checked");
            await page.evaluate(() => window.reportCopy("condition"));
            await panel.locator('[data-verdict="pass"][data-look="condition"]').waitFor();
            assert.ok(await landed.isVisible());
            await page.evaluate(() => window.reportCopy("rejected"));
            await photo.waitFor({ state: "detached" });
            assert.deepEqual(await axis.boundingBox(), baseline, "even the last photo being ruled out leaves the axis in place");
        }
        await page.evaluate(() => window.finishFixture());
        if (disconnect) {
            const alert = page.getByRole("alert");
            await alert.waitFor({ timeout: 3000 });
            assert.match(await alert.innerText(), /Connection lost/);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            assert.equal(await page.getByText(/No matching listing|No matching offers passed|Try search again/).count(), 0);
            const resume = alert.getByRole("button", { name: "Resume search" });
            if (width < 500) await resume.tap({ timeout: 3000 });
            else await resume.press("Enter", { timeout: 3000 });
            await page.getByText(/0 of 549 listings checked/).first().waitFor({ timeout: 3000 });
            assert.deepEqual(await page.evaluate(() => window.searchRequests), ["offline", "offline"]);
            await page.evaluate(() => window.finishFixture());
        }
        await page.getByText(/^(Search finished|No recommendation from this search)$/).waitFor({ timeout: 3000 });
        if (timedOut) {
            await page.getByRole("heading", { name: "Search incomplete" }).waitFor({ timeout: 3000 });
            await page.getByText("What was checked").click({ timeout: 3000 });
            await page.getByText(/189 photo checks · 0 possible matches · 0 condition reviews/).waitFor({ timeout: 3000 });
            assert.equal(await page.getByText(/No matching listing/).count(), 0);
            await page.getByRole("button", { name: "Finish checking" }).tap({ timeout: 3000 });
            await page.waitForFunction(() => window.searchRequests.length === 2, null, { timeout: 3000 });
            assert.deepEqual(await page.evaluate(() => window.searchRequests), ["offline", "offline"]);
            await page.evaluate(() => window.finishFixture());
            await page.getByRole("heading", { name: "Search incomplete" }).waitFor();
            assert.deepEqual(errors, []);
            await page.close();
            continue;
        }
        await page.locator("main").getByText(/Seller’s condition is “Heavily played \(Poor\)”/).first().waitFor({ timeout: 3000 });
        if (width === 2560) {
            // The area far to the left of the actual article must stay the same
            // page color as the far right, including once preview popovers can open.
            const pick = page.locator("main article[data-why]").first();
            await pick.scrollIntoViewIfNeeded({ timeout: 4000 });
            const box = await pick.boundingBox();
            assert.ok(box.x > 500);
            const y = Math.round(box.y + box.height / 2);
            const margin = x => page.screenshot({ clip: { x, y, width: 220, height: 8 }, animations: "disabled" });
            assert.ok((await margin(4)).equals(await margin(width - 240)), "a result painted a stripe in the left margin");
        }
        await page.getByText("Photo estimates", { exact: true }).first().waitFor({ timeout: 3000 });
        await page.getByText("PSA 5", { exact: true }).first().waitFor({ timeout: 3000 });
        await page.getByText("CGC 5.5", { exact: true }).first().waitFor({ timeout: 3000 });
        assert.equal(await page.getByText(/about a PSA/i).count(), 0);
        const row = page.getByRole("button", { name: /^Copy 2:.*PSA 4.*CGC 4\.5/ });
        await row.waitFor({ timeout: 3000 });
        const best = page.locator("main article[data-why]").first();
        assert.ok((await row.boundingBox()).y >= (await best.boundingBox()).y + (await best.boundingBox()).height - 1);
        if (width < 500) await row.tap();
        else await row.press("Enter");
        const expanded = page.locator('main article[data-expanded="true"]');
        await expanded.getByText("Seller photos", { exact: true }).first().waitFor({ timeout: 3000 });
        assert.equal(await expanded.getByText("Why this pick").count(), 0);
        const note = expanded.getByText(/Extensive whitening/).first();
        const pictures = expanded.getByLabel("Photo evidence for edges finding");
        await pictures.waitFor({ timeout: 3000 });
        const a = await note.boundingBox(), b = await pictures.boundingBox();
        assert.ok(a.x + a.width <= b.x + 1 || a.y + a.height <= b.y + 1, "photos overlap the condition note");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.POKESCOUT_UI_AUDIT === "1") await expanded.screenshot({ path: "output/raw-open-" + width + ".png" });
        await expanded.getByRole("button", { name: /Hide listing details/ }).click();
        await row.waitFor({ timeout: 3000 });
        assert.ok(await row.evaluate(button => document.activeElement === button));
        const jump = page.getByRole("button", { name: "See 2 checked offers" });
        // Enter in the search box does what the button does: it shows the offers and never starts a paid search.
        const sent = [], watch = request => { if (/interpret|\/run/.test(request.url())) sent.push(request.url()); };
        page.on("request", watch);
        const handled = await page.evaluate(() => window.searchRequests.length);
        await page.locator("#card-name").press("Enter");
        await page.waitForFunction(() => document.activeElement?.tagName === "H2", null, { timeout: 3000 });
        await page.waitForTimeout(100);
        assert.deepEqual([sent, await page.evaluate(() => window.searchRequests.length)], [[], handled]);
        page.off("request", watch);
        await jump.click({ timeout: 3000 });
        const heading = page.getByRole("heading", { name: "Copies that passed" });
        // The jump focuses the heading below the status inset; give layout a moment to settle before reading it.
        await heading.evaluate(el => new Promise((resolve, reject) => { const start = performance.now();
            const check = () => el === document.activeElement && el.getBoundingClientRect().top >= 31 ? resolve() : performance.now() - start > 2000 ? reject(new Error(`heading not focused below the inset: ${innerWidth} focused=${el === document.activeElement} active=${document.activeElement?.tagName}.${document.activeElement?.className} top=${el.getBoundingClientRect().top} scrollY=${scrollY}`)) : requestAnimationFrame(check);
            check(); }));
        await page.getByText("Search finished", { exact: true }).evaluate(el => el.scrollIntoView({ block: "center" }));
        assert.equal(await page.getByText("Deal comparison complete").count(), 0);
        if (process.env.POKESCOUT_UI_AUDIT === "1")
            await page.locator("main ol").filter({ has: row }).screenshot({ path: "output/raw-rows-" + width + ".png" });
        const chip = page.getByRole("button", { name: /^Condition.*Any$/ });
        await chip.click({ timeout: 3000 });
        const panel = page.locator("#search-option-panel");
        await panel.getByText(/PSA 9–10/).waitFor({ timeout: 3000 });
        if (process.env.POKESCOUT_UI_AUDIT === "1") await panel.screenshot({ path: "output/raw-choices-" + width + ".png" });
        for (const name of ["Mint", "Near mint", "Mint or near mint", "Exclude damaged", "Any condition"]) {
            const option = panel.getByRole("button", { name, exact: true });
            if (width < 500) await option.tap({ timeout: 2000 });
            else await option.press("Enter", { timeout: 2000 });
            assert.equal(await option.getAttribute("aria-pressed"), "true");
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        }
        await panel.getByRole("button", { name: "Close options" }).click();
        // A reattached card's title follows the filters and keeps its year.
        for (const [chip, choice, title] of [["Edition", "1st Edition", "1999 1st Edition Holo"], ["Finish", "Reverse holo", "1999 1st Edition Reverse holo"]]) {
            await page.getByRole("button", { name: new RegExp("^" + chip) }).first().click({ timeout: 3000 });
            await panel.getByRole("button", { name: choice, exact: true }).click({ timeout: 3000 });
            assert.equal(await page.locator("#card-name").inputValue(), "Raichu Base Set 14/102 " + title);
        }
        await panel.getByRole("button", { name: "Close options" }).click();

        if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: "output/raw-partial-" + width + ".png" });
        assert.deepEqual(errors, []);
        await page.close();
    }
});

test("Find only warns about a different seller set, retaining other corrections", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage();
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin || url.pathname.startsWith("/api/")) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
            body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main></main>' });
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot, SearchListingCard } = await import("/test/browser/raw-fixture.jsx");
        const cases = [
            ["BS2", "Base Set 2"], ["", ""], ["", "Unknown"], ["Base Set", "Base Set 2"],
            ["BS2", "Jungle"], ["BS2", "Base Set 2", true],
        ];
        const cards = cases.map(([titleSet, specific, wrongFinish], index) => {
            const listing = { id: String(index), title: ["Alakazam", titleSet, "1/130", wrongFinish ? "Non-holo" : "Holo"].filter(Boolean).join(" "),
                sourceFingerprint: "fixture", price: 12, shipping: 0, total: 12, images: [], reasons: [], condition: "Ungraded" };
            const observations = [titleSet, specific].flatMap((value, i) => !value ? [] : [{
                field: "set", value, source: i ? "item-specifics" : "title", photoIndex: null,
                evidence: i ? "Set: " + value : listing.title, supersededByPhoto: value !== "Base Set 2",
                relation: value === "Base Set 2" ? "supports" : "inconclusive",
            }]);
            const fact = (field, value, sellerCorrections = []) => ({ field, value, sellerCorrections,
                source: "photo", photoIndices: [1], evidence: "Synthetic front" });
            const result = { listingId: listing.id, sourceFingerprint: "fixture", identityStatus: "confirmed", verdict: "likely-match",
                photos: [], warnings: [], observations, remainingQuestions: [], resolvedIdentity: [
                    fact("name", "Alakazam"), fact("number", "1/130"),
                    fact("set", "Base Set 2", observations.filter(o => o.supersededByPhoto).map(o => o.evidence)),
                    fact("finish", "holo", wrongFinish ? ["Non-holo"] : []),
                ] };
            return React.createElement("section", { key: index }, React.createElement(SearchListingCard, {
                listing, review: { state: { result } }, onShowListing() {} }));
        });
        createRoot(document.querySelector("main")).render(cards);
    });
    const rows = page.locator("main > section");
    await rows.last().waitFor({ timeout: 5000 });
    for (const width of [412, 820, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const warnings = await rows.evaluateAll(nodes => nodes.map(row =>
            row.textContent.match(/Photo identification differs from the listing’s ([^.]+)/)?.[1] ?? ""));
        assert.deepEqual(warnings, ["", "", "", "set", "set", "finish"]);
        assert.equal(await rows.first().locator("h3").innerText(), "Alakazam BS2 1/130 Holo");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    for (const index of [0, 3]) {
        const row = rows.nth(index);
        await row.locator("h3 button").click({ timeout: 3000 });
        await row.getByText("Card details and sources").click({ timeout: 3000 });
        assert.equal(await row.getByText("Seller detail corrected by photo evidence").count(), index === 3 ? 1 : 0);
    }
});
