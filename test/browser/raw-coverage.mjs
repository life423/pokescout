import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";
import { PHOTO_GRADES_SHOWN } from "../../shared/photo-grades.ts";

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
    const filter = label => form.getByRole("button", { name: new RegExp("^(?:any )?" + label, "i") }).first();
    const panel = page.locator("#search-option-panel");
    const open = async label => { const button = filter(label); if (await button.getAttribute("data-written")) await button.press("Enter"); else await button.tap(); };
    await form.getByRole("button", { name: /Ships to 12345/ }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    async function layout(width, state) {
        await page.setViewportSize({ width, height: state === "landscape" ? 390 : 852 });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        // A button is drawn slightly smaller while it is pressed. Measure once the last tap is over.
        await page.waitForFunction(() => [...document.querySelectorAll("form button")].every(button =>
            !button.matches(":active") && ["none", "1"].includes(getComputedStyle(button).scale) && getComputedStyle(button).transform === "none"));
        if (process.env.POKESCOUT_UI_AUDIT === "1")
            await form.screenshot({ path: "output/find-" + state + "-" + width + ".png", animations: "disabled" });
        // A detail written in the box has its lit word to tap; its own button only shows itself to the keyboard.
        const controls = form.locator('button[aria-controls="search-option-panel"]:not([data-written]), button[aria-label*="ZIP"]');
        assert.ok(await controls.count() >= 2);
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
    await form.getByRole("button", { name: "Add a detail" }).tap();
    for (const [label, choice] of [["Condition", "Mint"], ["Finish", "Reverse holo"], ["Edition", "1st Edition"]]) {
        await open(label);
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
        assert.equal(await filter(label).getAttribute("aria-label"), label + " " + choice);
    }
    assert.equal(await page.locator("#card-name").inputValue(), "Alakazam Mint Reverse holo 1st Edition", "each choice becomes a word in the box");
    await open("Price");
    await page.locator("#card-max-price").fill("100");
    await page.locator("#card-min-price").fill("200");
    await form.locator("#price-range-error").waitFor();
    await layout(320, "price-error");
    await page.locator("#card-min-price").fill("");
    assert.equal(await form.locator("#price-range-error").count(), 0);
    await open("Set");
    await page.locator('input[name="card-set"]').fill("1/102");
    await panel.getByRole("button", { name: "Use “1/102”" }).tap();
    await open("Printing");
    await page.locator('input[name="card-set"]').fill("Base Set");
    await page.locator('input[name="card-set"]').press("Enter");
    await open("Printing");
    for (const width of [320, 360, 393, 430, 480, 820, 1440]) await layout(width, "selected");
    await page.setViewportSize({ width: 393, height: 852 });
    await open("Condition");
    await panel.getByRole("button", { name: "Moderately played" }).tap();
    await open("Printing");
    await page.locator('input[name="card-set"]').fill("Scarlet & Violet 151");
    await page.locator('input[name="card-set"]').press("Enter");
    await open("Printing");
    await layout(360, "long");
    await layout(844, "landscape");
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await layout(360, "larger-text");
    const auction = panel.getByRole("button", { name: "Auctions", exact: true });
    await form.getByRole("button", { name: "Buy now, change listing type", exact: true }).tap();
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
    await form.getByRole("button", { name: "Buy now, change listing type", exact: true }).tap();
    await panel.getByRole("button", { name: "Auctions", exact: true }).tap();
    await filter("Condition").focus();
    await page.keyboard.press("Enter");
    await panel.getByRole("button", { name: "PSA", exact: true }).tap();
    await panel.getByRole("button", { name: "Close options" }).tap();
    await layout(393, "graded");
    assert.equal(await filter("Condition").getAttribute("aria-label"), "Condition PSA 9");
    assert.equal(await form.getByRole("button", { name: "Auctions, change listing type", exact: true }).count(), 1);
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
                const { page: _page, turn, ...body } = route.request().postDataJSON();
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
        await page.locator("form button[data-kind=condition]").tap();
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
            // The page looks for its search again by itself.
            while (selections.length < 2) await page.waitForTimeout(50);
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
        assert.deepEqual(selections, width === 448 ? [request, { searchId: data.searchId, follow: true }, request] : [request]);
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
        const errors = [], stopRequests = [], galleryRequests = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", async route => {
            const url = new URL(route.request().url());
            if (url.hostname === "i.ebayimg.com") return route.fulfill({ path: "client/public/favorites/base1-4.png" });
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
                body: '<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>' });
            if (url.pathname === "/api/card-search/run/stop") {
                stopRequests.push(route.request().postDataJSON().turn);
                return route.fulfill({ status: 204 });
            }
            if (url.pathname === "/api/card-search/details") galleryRequests.push(route.request().postDataJSON().listingId);
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { zip: "12345", costUsd: 0 } });
            return route.continue();
        });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(origin);
        await page.addStyleTag({ content: ":root { --status-inset: 32px; }" });
        await page.evaluate(async () => {
            const { React, createRoot, SearchListingCard } = await import("/test/browser/raw-fixture.jsx");
            const listing = { id: "v1|123456789012|0", title: "Raichu 14/102 Damaged", price: 19.99, total: 19.99,
                shipping: 0, condition: "Ungraded", images: [], reasons: [], match: "candidate" };
            const result = { listingId: listing.id, photos: [], warnings: [], observations: [], remainingQuestions: [],
                conditionStatus: "complete", reviewStage: "condition", conditionAssessment: { condition: "moderately-played",
                grade: 5, confidence: "medium", findings: [], coverage: { front: true, back: true } } };
            createRoot(document.getElementById("root")).render(React.createElement(SearchListingCard, {
                listing, review: { state: { result } }, onShowListing() {} }));
            document.body.style.minHeight = "200vh";
        });
        await page.locator("#root").getByText(/Seller’s title says “Damaged”/).waitFor({ timeout: 5000 });
        assert.deepEqual(errors, []);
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
                const { SearchProgress } = await import("/client/src/components/find/SearchProgress.tsx");
                const photos = ["busy", "busy", "pass", "unchecked", "fail"].map((verdict, i) => ({
                    id: String(i), image: "/client/public/favorites/base1-4.png", verdict, look: i ? "condition" : "identity",
                }));
                const progress = document.body.appendChild(document.createElement("div"));
                progress.id = "progressFixture";
                const root = createRoot(progress);
                window.removeProgress = () => { root.unmount(); progress.remove(); };
                root.render(React.createElement(SearchProgress, { stage: "assessing", graded: false, found: 10, planned: 10,
                    identified: 4, matched: 2, assessed: 1, photos, listings: [], spots: [], onStop() {} }));
            });
            const progress = page.locator("#progressFixture");
            await progress.getByText("Checked", { exact: true }).first().waitFor({ state: "attached", timeout: 3000 });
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
                    open: label('[data-verdict="unchecked"]'),
                };
            });
            for (const key of ["identity", "condition", "lens", "sweep"]) {
                const [r, g, b] = colors[key];
                assert.ok(b > r && g > r, key + " should use blue or cyan during scanning");
            }
            const { pass, open } = colors;
            assert.ok(pass[1] > Math.max(pass[0], pass[2]), "accepted copies use green");
            assert.ok(Math.max(...open) - Math.min(...open) < 60, "copies still open use a neutral color");
            assert.equal(await progress.getByText(/unsure|not confirmed/i).count(), 0, "uncertainty is never shown");
            await page.evaluate(() => window.removeProgress());
        }
        // Reattach to a partial run with picks. A populated shortlist must
        // never turn a timed-out review into a complete comparison.
        await page.evaluate(async ({ timedOut, disconnect, stop }) => {
            const { dealCriteriaKey, dealEvidenceKey } = await import("/shared/deals.ts");
            const criteria = { name: "Raichu", number: "14/102", set: "Base Set", edition: "unlimited",
                finish: "holo", grader: "raw", condition: "any", year: 1999, grade: "", minPrice: null, maxPrice: null };
            const id = "v1|123456789012|0", checkedAt = new Date().toISOString(), searchId = "offline";
            const listing = { id, title: "Raichu 14/102", condition: "Ungraded", image: "/client/public/favorites/base1-4.png", images: ["https://i.ebayimg.com/images/g/fixture/s-l500.jpg"], reasons: [],
                match: "candidate", price: 19.99, shipping: 0, total: 19.99, checkedAt, detailStatus: "refreshed" };
            const data = { searchId, shippingDestination: "12345", query: "Raichu", searched: 595,
                detailChecks: 158, verified: [], candidates: [listing], checkedAt };
            const review = { listingId: id, checkedAt, sourceFingerprint: "fixture", mode: "deep",
                verdict: "likely-match", analysisOutcome: "assessed", reviewStatus: "complete", identityStatus: "confirmed",
                eligibleForComparison: true, printingAssessment: { release: "original-base-set", edition: "unlimited", confidence: "high",
                    observations: [{ feature: "variant-stamp", value: "absent", evidence: "Clear view", photoIndices: [1] }] }, printingStatus: "supported", unresolvedFields: [], observations: [],
                warnings: [], remainingQuestions: [], reviewStage: "condition", conditionStatus: "complete",
                photos: [{ index: 1, url: "https://i.ebayimg.com/images/g/fixture/s-l1600.jpg" }, { index: 2, url: "/favorites/base1-4.png?reverse" }],
                reviewedPhotoCount: 2, availablePhotoCount: 2, photoCoverage: { attempted: 2, failed: 0, omitted: 0, duplicates: 0 },
                conditionAssessment: { condition: "moderately-played", grade: 5, cgcGrade: 5.5, confidence: "medium",
                    summary: "Edge wear.", findings: [{ area: "edges", severity: "moderate", detail: "Edge wear.", photoIndices: [1] }, { area: "front", severity: "none-visible", photoIndices: [1], detail: "Front visible." }, { area: "back", severity: "none-visible", photoIndices: [2], detail: "Back visible." }],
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
                        findings: [{ area: "edges", severity: "major", detail: "Extensive whitening and small chips along the back edges.", photoIndices: [1, 2, 3, 4, 5, 6] }, { area: "front", severity: "none-visible", photoIndices: [1], detail: "Front visible." }, { area: "back", severity: "none-visible", photoIndices: [2], detail: "Back visible." }] } };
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
            window.searchRequests = []; window.attempts = [];
            // The server lost the search, so the page can't pick it up again by itself.
            window.fetch = (url, options) => url !== "/api/card-search/run/continue" ? original(url, options) :
                JSON.parse(options.body).follow ? Promise.resolve(new Response("{}", { status: 409 })) :
                Promise.resolve(new Response(new ReadableStream({ start(controller) {
                    window.searchRequests.push(JSON.parse(options.body).searchId); window.attempts.push(JSON.parse(options.body).turn);
                    const send = event => controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
                    const batch = count => send({ type: "batch", criteria, data: { ...data,
                        identityCandidateIds: Array.from({ length: count }, (_, i) => i ? String(i) : id) } });
                    batch(187);
                    send({ type: "phase", phase: "reviewing", total: 187 });
                    batch(stop ? 475 : 549);
                    if (stop && window.searchRequests.length === 1) {
                        let completed = 0;
                        for (const [listingId, entry] of Object.entries(outcome.reviews).slice(0, 52))
                            send({ type: "reviewed", listingId, entry, completed: ++completed });
                        window.finishFixture = () => { send({ type: "stopped" }); controller.close(); };
                        return;
                    }
                    window.reviewFixture = () => Object.entries(outcome.reviews).forEach(([listingId, entry], i) => send({ type: "reviewed", listingId, entry, completed: i + 1 }));
                    window.finishFixture = () => {
                        if (disconnect) {
                            disconnect = false; window.reviewFixture();
                            controller.error(new TypeError("network error"));
                            return;
                        }
                        if (!timedOut) Object.entries(outcome.reviews).forEach(([listingId, entry], i) => send({ type: "reviewed", listingId, entry, completed: i + 1 }));
                        send({ type: "outcome", outcome }); controller.close();
                    };
                } })));
            sessionStorage.setItem("pokescout.pendingSearch", "offline");
            const { React, createRoot, CardSearch } = await import("/test/browser/raw-fixture.jsx");
            const main = document.body.appendChild(document.createElement("main"));
            main.style.cssText = "max-width: 1080px; margin-inline: auto; padding-inline: 16px";
            createRoot(main).render(
                React.createElement(CardSearch, { onShippingSettings() {} }));
        }, { timedOut, disconnect, stop });
        await page.getByRole("button", { name: "Resume search" }).click({ timeout: 3000 });
        if (stop) {
            await page.getByText(/52 of 475 listings/).first().waitFor({ timeout: 3000 });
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
            assert.deepEqual(stopRequests, stop === "manual" ? await page.evaluate(() => [window.attempts[0]]) : []);
            await page.evaluate(() => window.finishFixture());
            await page.getByText(/No recommendation from this search/).waitFor({ timeout: 3000 });
            assert.deepEqual(errors, []);
            await page.close();
            continue;
        }
        await page.getByText(/0 of 549 listings/).first().waitFor({ timeout: 3000 });
        assert.equal(await page.locator("#card-name").inputValue(), "Raichu Base Set 14/102 1999 Unlimited Holo", "a reattached search names its card");
        if (!timedOut && !disconnect) {
            // Opened while the search runs, a listing leaves eBay's calls to the search; the rest of its photos load once it is over.
            await page.evaluate(() => window.reviewFixture());
            // On a phone it opens over the page; elsewhere on the page, moving to its place in the list once it is a pick.
            const early = width <= 640 ? page.getByRole("dialog", { name: "Listing details" }) : page.locator("main");
            await page.getByRole("button", { name: "Open the listing: Moderately played, $19.99" }).press("Enter", { timeout: 3000 });
            await early.locator('article[data-expanded="true"]').waitFor({ timeout: 3000 });
            await page.waitForTimeout(300);
            assert.deepEqual(galleryRequests, []);
            // Read halfway down on a phone, the panel keeps its place while results come in and the search ends.
            const reading = width <= 640 && early.getByRole("heading", { name: "Ask about this copy" });
            const place = () => reading.evaluate(el => ({ top: el.getBoundingClientRect().top, page: scrollY }));
            let before;
            if (reading) {
                await reading.evaluate(el => el.scrollIntoView({ block: "center" }));
                before = await place();
                assert.ok(before.top > 0 && before.top < await page.evaluate(() => innerHeight), `${width}: the questions can be reached: ${before.top}`);
                await page.evaluate(() => window.reviewFixture());
                await page.waitForTimeout(300);
                const during = await place();
                assert.ok(Math.abs(during.top - before.top) < 4 && during.page === before.page, `${width}: results move it from ${JSON.stringify(before)} to ${JSON.stringify(during)}`);
            }
            await page.evaluate(() => window.finishFixture());
            await early.locator('article[data-expanded="true"]').getByText("Best pick").waitFor({ timeout: 3000 });
            assert.equal(await page.locator('article[data-expanded="true"]').count(), 1);
            await page.waitForTimeout(300);
            if (reading) {
                const after = await place();
                assert.ok(Math.abs(after.top - before.top) < 4 && after.page === before.page, `${width}: the end of the search moves it from ${JSON.stringify(before)} to ${JSON.stringify(after)}`);
            }
            assert.deepEqual(galleryRequests, ["v1|123456789012|0"]);
            await page.keyboard.press("Escape");
            await page.locator('article[data-expanded="true"]').waitFor({ state: "detached", timeout: 3000 });
        } else await page.evaluate(() => window.finishFixture());
        if (disconnect) {
            const alert = page.getByRole("alert");
            await alert.waitFor({ timeout: 3000 });
            assert.match(await alert.innerText(), /Connection lost/);
            // The copies found before the connection dropped stay in view, and nothing is called a deal.
            await page.getByRole("button", { name: "Open the listing: Moderately played, $19.99" }).waitFor({ timeout: 3000 });
            assert.equal(await page.getByText("✓ Best pick").count(), 0);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            assert.equal(await page.getByText(/No matching listing|No matching offers passed|Try search again/).count(), 0);
            const resume = alert.getByRole("button", { name: /^Resume .*search$/ });
            if (width < 500) await resume.tap({ timeout: 3000 });
            else await resume.press("Enter", { timeout: 3000 });
            // The drop can swallow the last check sent before it.
            await page.getByText(/[12] of 549 listings/).first().waitFor({ timeout: 3000 });
            assert.deepEqual(await page.evaluate(() => window.searchRequests), ["offline", "offline"]);
            await page.evaluate(() => window.finishFixture());
        }
        await page.locator("[data-rail] > [role=status]").getByText(/^(Search finished|No recommendation from this search)$/).waitFor({ timeout: 3000 });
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
        // A search that ended early still crowns its pick, and says how many listings it never reached.
        assert.equal(await page.getByRole("region", { name: "Cards to beat" }).count(), 0);
        await page.getByText("Compare copies by condition").click({ timeout: 3000 });
        const beat = page.getByRole("region", { name: "Lowest prices by condition" });
        await beat.getByText("✓ Best pick").waitFor({ timeout: 3000 });
        await beat.getByText("547 not checked").waitFor({ timeout: 3000 });
        // The front card opens its own listing: over the page on a phone (by touch and the app's Back), in the list on larger screens (by keyboard).
        const front = beat.getByRole("button", { name: "Open the listing: Moderately played, $19.99" }), small = width <= 640;
        const details = small ? page.getByRole("dialog", { name: "Listing details" }) : page.locator('main article[data-expanded="true"]');
        await front.scrollIntoViewIfNeeded();
        if (width < 500) await front.tap(); else await front.press("Enter");
        if (small) await details.getByRole("article", { name: /Raichu 14\/102/ }).waitFor({ timeout: 3000 });
        else assert.equal(await page.getByRole("dialog").count(), 0, "nothing covers the page");
        await details.getByRole("heading", { name: "Seller photos" }).waitFor({ timeout: 3000 });
        // Opening rearranges the card, so give a slow machine time to finish before measuring.
        const fits = () => details.evaluate(el => [el.scrollWidth <= el.clientWidth, el.getBoundingClientRect().width <= innerWidth, document.documentElement.scrollWidth <= innerWidth]);
        for (let tries = 0; tries < 30 && (await fits()).includes(false); tries++) await page.waitForTimeout(100);
        assert.deepEqual(await fits(), [true, true, true], width + ": the listing fits");
        if (small) assert.equal(await details.locator("article").getAttribute("id"), null, "the listing in the results is the only one with its id");
        else {
            await page.waitForFunction(() => { const top = document.querySelector('main article[data-expanded="true"]').getBoundingClientRect().top; return top >= 0 && top < innerHeight / 2; }, null, { timeout: 3000 });
            // The open listing takes the whole width, so the summary beside the results must be out of its way.
            assert.ok(await page.evaluate(() => {
                const listing = document.querySelector('main article[data-expanded="true"]').getBoundingClientRect(), summary = document.querySelector('[data-rail] > [role="status"]')?.getBoundingClientRect();
                return !summary || summary.bottom <= listing.top || summary.top >= listing.bottom || summary.left >= listing.right;
            }), width + ": the summary covers the open listing");
        }
        await page.waitForTimeout(300);
        if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: "output/front-card-listing-" + width + ".png" });
        const leave = () => width < 500 ? page.evaluate(() => window.__pokescoutBack()) : page.keyboard.press("Escape");
        await details.getByRole("button", { name: /Enlarge seller photo/ }).click({ timeout: 3000 });
        const enlarged = page.locator("dialog[open]");
        await enlarged.waitFor({ timeout: 3000 });
        await leave(); await enlarged.waitFor({ state: "detached", timeout: 3000 });
        assert.equal(await details.count(), 1, "leaving a photo stays on its listing");
        await leave(); await details.waitFor({ state: "detached", timeout: 3000 });
        if (small) assert.ok(await front.evaluate(button => document.activeElement === button), "back on the card that was opened");
        else assert.ok(await page.evaluate(() => document.activeElement?.closest("main article") !== null), width + ": back on the listing in the list");
        await page.locator("main").getByText(/Seller’s condition is “Heavily played \(Poor\)”/).first().waitFor({ timeout: 3000 });
        if (width === 2560) {
            // The area far to the left of the actual article must stay the same
            // page color as the far right, including once preview popovers can open.
            const pick = page.locator("main article[data-why]").first();
            await pick.evaluate(el => el.scrollIntoView({ block: "end" })); // away from the glow at the top of the page
            const box = await pick.boundingBox();
            assert.ok(box.x > 500);
            const y = Math.round(box.y + box.height / 2);
            const margin = x => page.screenshot({ clip: { x, y, width: 220, height: 8 }, animations: "disabled" });
            assert.ok((await margin(4)).equals(await margin(width - 240)), "a result painted a stripe in the left margin");
        }
        if (PHOTO_GRADES_SHOWN) for (const text of ["Our photo grade", "PSA 5", "CGC 5.5"]) await page.getByText(text, { exact: true }).first().waitFor({ timeout: 3000 });
        else assert.equal(await page.locator("main").getByText(/\b(?:PSA|CGC) ?\d|photo grade/i).count(), 0, "an ungraded copy shows its condition only");
        assert.equal(await page.getByText(/about a PSA/i).count(), 0);
        const row = page.getByRole("button", { name: PHOTO_GRADES_SHOWN ? /^Copy 2:.*PSA 4.*CGC 4\.5/ : /^Copy 2:(?!.*(?:PSA|CGC))/ });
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
        // The expanded row scrolls into view. Measure both boxes in the same frame.
        const [a, b] = await pictures.evaluate((photos, text) =>
            [text, photos].map(element => element.getBoundingClientRect().toJSON()), await note.elementHandle());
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
        const heading = page.getByRole("heading", { name: "Best picks" });
        // The jump focuses the heading below the status inset; give layout a moment to settle before reading it.
        await heading.evaluate(el => new Promise((resolve, reject) => { const start = performance.now();
            const check = () => el === document.activeElement && el.getBoundingClientRect().top >= 31 ? resolve() : performance.now() - start > 2000 ? reject(new Error(`heading not focused below the inset: ${innerWidth} focused=${el === document.activeElement} active=${document.activeElement?.tagName}.${document.activeElement?.className} top=${el.getBoundingClientRect().top} scrollY=${scrollY}`)) : requestAnimationFrame(check);
            check(); }));
        await page.locator("[data-rail] > [role=status]").getByText("Search finished", { exact: true }).evaluate(el => el.scrollIntoView({ block: "center" }));
        assert.equal(await page.getByText("Deal comparison complete").count(), 0);
        if (process.env.POKESCOUT_UI_AUDIT === "1")
            await page.locator("main ol").filter({ has: row }).screenshot({ path: "output/raw-rows-" + width + ".png" });
        const chip = page.locator("form button[data-kind=condition]");
        await chip.click({ timeout: 3000 });
        const panel = page.locator("#search-option-panel");
        await panel.getByText(PHOTO_GRADES_SHOWN ? /PSA 9–10/ : "Like new").waitFor({ timeout: 3000 });
        if (process.env.POKESCOUT_UI_AUDIT === "1") await panel.screenshot({ path: "output/raw-choices-" + width + ".png" });
        for (const name of ["Mint", "Near mint", "Mint or near mint", "Any but damaged"]) {
            const option = panel.getByRole("button", { name, exact: true });
            if (width < 500) await option.tap({ timeout: 2000 });
            else await option.press("Enter", { timeout: 2000 });
            assert.equal(await option.getAttribute("aria-pressed"), "true");
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        }
        await panel.getByRole("button", { name: "Any condition", exact: true }).click();
        assert.equal(await chip.getAttribute("aria-expanded"), "false", "Any condition is an answer, so the choices close");
        // A reattached card's title follows the filters and keeps its year.
        for (const [chip, choice, title] of [["Edition", "1st Edition", "1999 1st Edition Holo"], ["Finish", "Reverse holo", "1999 1st Edition Reverse holo"]]) {
            await page.getByRole("button", { name: new RegExp("^" + chip) }).first().press("Enter", { timeout: 3000 });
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
            ["BS2", "Jungle"], ["BS2", "Base Set 2", true], ["", "2000 Pokemon Base Set 2 Unlimited"], ["", "1st Edition"],
        ];
        const cards = cases.map(([titleSet, specific, wrongFinish], index) => {
            const listing = { id: String(index), title: ["Alakazam", titleSet, "1/130", wrongFinish ? "Non-holo" : "Holo"].filter(Boolean).join(" "),
                sourceFingerprint: "fixture", price: 12, shipping: 0, total: 12, images: [], reasons: [], condition: "Ungraded" };
            const observations = [titleSet, specific].flatMap((value, i) => !value ? [] : [{
                field: "set", value, source: i ? "item-specifics" : "title", photoIndex: null,
                evidence: i ? "Set: " + value : listing.title, supersededByPhoto: value !== "Base Set 2",
                relation: value === "Base Set 2" ? "supports" : "inconclusive",
            }]).concat(["1/130", "001/130"].map(value => ({ field: "number", value, source: value === "1/130" ? "title" : "item-specifics", photoIndex: null, evidence: value, relation: "supports" })));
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
        assert.deepEqual(warnings, ["", "", "", "set", "set", "finish", "", ""]);
        assert.equal(await rows.first().locator("h3").innerText(), "Alakazam BS2 1/130 Holo");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    for (const index of [0, 3]) {
        const row = rows.nth(index);
        await row.locator("h3 button").click({ timeout: 3000 });
        await row.getByText("Card details and sources").click({ timeout: 3000 });
        assert.equal(await row.getByText("Seller detail corrected by photo evidence").count(), index === 3 ? 1 : 0);
        assert.equal(await row.locator("li").filter({ has: page.getByText("Card number", { exact: true }) }).count(), 1, "1/130 and 001/130 are one number");
    }
});
