import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

test("responsive raw results show seller risk, readable shipping prices, safe status inset and partial outcomes", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    for (const [width, timedOut, disconnect] of [[360, false], [820, false, true], [1440, false, true], [2560, false], [360, true], [390, false, true]]) {
        const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: width < 1000 });
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", async route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
                body: '<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>' });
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
        await page.locator("#root").getByText(/seller notes damage/i).waitFor({ timeout: 5000 });
        await page.evaluate(() => window.showPrices());
        assert.deepEqual(errors, []);
        await page.locator("aside").getByText(/\+ ship/).first().waitFor({ timeout: 3000 });
        await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
        const boxes = await page.locator("aside [role=img]").getByText(/\+ ship/).evaluateAll(labels =>
            labels.map(label => label.getBoundingClientRect().toJSON()));
        assert.ok(boxes.length > 1);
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
        // Reattach to a partial run with picks. A populated shortlist must
        // never turn a timed-out review into a complete comparison.
        await page.evaluate(async ({ timedOut, disconnect }) => {
            const { dealCriteriaKey, dealEvidenceKey } = await import("/shared/deals.ts");
            const criteria = { name: "Raichu", number: "14/102", set: "Base Set", edition: "unlimited",
                finish: "holo", grader: "raw", condition: "any", year: 1999, grade: "", minPrice: null, maxPrice: null };
            const id = "v1|123456789012|0", checkedAt = new Date().toISOString(), searchId = "offline";
            const listing = { id, title: "Raichu 14/102", condition: "Ungraded", images: [], reasons: [],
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
            if (timedOut) {
                delete outcome.evaluation;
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
                    batch(549);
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
        }, { timedOut, disconnect });
        await page.getByRole("button", { name: "Resume search" }).click({ timeout: 3000 });
        await page.getByText(/0 of 549 listings checked/).first().waitFor({ timeout: 3000 });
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
            assert.deepEqual(errors, []);
            await page.close();
            continue;
        }
        await page.locator("main").getByText(/seller notes damage/i).first().waitFor({ timeout: 3000 });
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
        const jump = page.getByRole("button", { name: "See 1 checked offer" });
        await jump.click({ timeout: 3000 });
        const heading = page.getByRole("heading", { name: "Copies that passed" });
        // The jump focuses the heading below the status inset; give layout a moment to settle before reading it.
        await heading.evaluate(el => new Promise((resolve, reject) => { const start = performance.now();
            const check = () => el === document.activeElement && el.getBoundingClientRect().top >= 31 ? resolve() : performance.now() - start > 2000 ? reject(new Error(`heading not focused below the inset: ${innerWidth} focused=${el === document.activeElement} active=${document.activeElement?.tagName}.${document.activeElement?.className} top=${el.getBoundingClientRect().top} scrollY=${scrollY}`)) : requestAnimationFrame(check);
            check(); }));
        await page.getByText("Search finished", { exact: true }).evaluate(el => el.scrollIntoView({ block: "center" }));
        assert.equal(await page.getByText("Deal comparison complete").count(), 0);
        if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: "output/raw-partial-" + width + ".png" });
        assert.deepEqual(errors, []);
        await page.close();
    }
});
