// The best copy so far, shown while an ungraded search still runs. No logins or provider requests.
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { dealCriteriaKey, dealEvidenceKey } from "../../shared/deals.ts";
import { SELLER_CREASE } from "../../shared/condition-wording.ts";
import { clearStampArea } from "../search/printing-fixture.ts";
import { fixtureServer } from "./fixture-server.mjs";
import { cutText, largestText } from "./cut-text.mjs";
const searchId = "a23e726a-0323-442a-bd36-e57d5bed6015", zip = "60601", at = new Date().toISOString(),
    inDays = days => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const criteria = { name: "Erika's Clefable", number: "3/132", set: "Gym Heroes", condition: "any", grader: "raw", grade: "", finish: "holo", edition: "any", maxPrice: null, minPrice: null };
const art = "https://i.ebayimg.com/images/g/x/s-l1600.jpg";
/** Total with shipping, and our grade. */
const COPIES = [[55.33, 8], [64.99, 9], [38.5, 6], [21, 4], [72, 8], [30, 5], [44, 5], [48, 5]];
const conditionFor = grade => grade >= 9 ? "mint" : grade >= 7 ? "near-mint" : grade >= 6 ? "lightly-played" : grade >= 4 ? "moderately-played" : "damaged";
const listings = COPIES.map(([total, g], i) => ({ id: `v1|1200000000${10 + i}|0`, title: `Erika's Clefable 3/132 Gym Heroes Holo Rare Pokemon Card`, url: `https://www.ebay.com/itm/1`, image: art, images: [art, art], sourceFingerprint: String(i % 10).repeat(64), price: total - 5, shipping: 5, total,
  seller: { username: "sample", feedbackPercentage: 99.8, feedbackScore: 1200 }, condition: "Ungraded", checkedAt: at, detailStatus: "refreshed", match: "candidate", reasons: [], arrives: { from: inDays(4), to: inDays(8) }, returnDays: 30 }));
// The best pick's seller is new.
listings[1].seller = { username: "newer", feedbackPercentage: 100, feedbackScore: 5 };
const review = i => { const row = listings[i], g = COPIES[i][1]; return { listingId: row.id, checkedAt: at, sourceFingerprint: row.sourceFingerprint, verdict: "likely-match", identityStatus: "confirmed", analysisOutcome: "assessed", mode: "deep", reviewStage: "condition", conditionStatus: "complete", reviewStatus: "complete", printingStatus: "not-required", summary: "Light wear on the back corners. The front is clean.", observations: [], warnings: [], remainingQuestions: [], unresolvedFields: [],
  photos: [{ url: art, index: 1 }, { url: art, index: 2 }], limitations: "", reviewedPhotoCount: 2, availablePhotoCount: 2, photoCoverage: { attempted: 2, failed: 0, omitted: 0, duplicates: 0 }, eligibleForComparison: true, printingAssessment: clearStampArea(), identityAnalysis: "full-photo-assessment",
  conditionAssessment: { condition: conditionFor(g), grade: g, cgcGrade: g + .5, summary: "Light wear on the back corners. The front is clean.", confidence: "high", coverage: { front: true, back: true, surface: true }, findings: ["front", "back", "corners", "edges", "surface"].map(area => ({ area, severity: area === "corners" ? "minor" : "none-visible", detail: area === "corners" ? "Slight whitening on two back corners." : "Clean.", photoIndices: [1] })) },
  refreshedTerms: { price: row.price, shipping: row.shipping, total: row.total, shippingDestination: zip, checkedAt: at, availability: "ACTIVE" } }; };
const entries = listings.map((_, i) => ({ result: review(i) }));
// The second of the two finished picks is a 1st Edition.
for (const [i, value] of [[0, "first-edition"], [1, "unlimited"]]) entries[i].result.resolvedIdentity =
    [...(entries[i].result.resolvedIdentity ?? []).filter(fact => fact.field !== "edition"), { field: "edition", value, source: "photo", photoIndices: [1], evidence: "The stamp area.", sellerCorrections: [] }];
// The third's seller calls it heavily played, which lowers the name of its condition and not its PSA 4.
listings[3].condition = "Heavily played (Poor)";
Object.assign(entries[3].result, { photoAssessment: entries[3].result.conditionAssessment, conditionAssessment: { ...entries[3].result.conditionAssessment, condition: "heavily-played" } });
// The first's seller mentions a crease that its photo grade didn't find.
entries[0].result.conditionAssessment.summary += ` ${SELLER_CREASE}`;
const evaluation = ids => ({ status: "complete", searchId, criteriaKey: dealCriteriaKey(criteria), shippingDestination: zip, checkedAt: at, basis: "current-offer-comparison", recommendations: ids.map((i, n) => ({ listingId: listings[i].id, label: n ? "good-deal" : "best-overall", reason: "Clean front and light corner wear.", sourceFingerprint: listings[i].sourceFingerprint, total: listings[i].total })),
  evaluatedListingIds: ids.map(i => listings[i].id), excludedListingIds: [], evidence: ids.map(i => ({ listingId: listings[i].id, key: dealEvidenceKey(entries[i].result) })), marketComparisons: [], notice: "" });
// Recorded sales in several conditions. The best pick is a Near Mint Unlimited copy.
const sale = (id, price, condition) => ({ id, price, condition, title: `Erika's Clefable 3/132 sale ${id}`, currency: "USD", soldAt: at, url: `https://www.ebay.com/itm/13000000000${id}`, saleType: "fixed_price" });
const recorded = [{ source: "PKMNPrices", basis: "recorded-sales", identity: { name: criteria.name, number: criteria.number, set: criteria.set, finish: "holo", edition: "unlimited" }, attribution: "exact", applicability: "reference-only",
    label: "Ungraded sales · condition unverified", grader: "raw", grade: null, condition: null, gradeQualifier: null, currency: "USD", median: 60, sampleSize: 6, periodDays: 90, checkedAt: at, note: "Mixed.",
    sales: [sale(1, 80, "NM"), sale(2, 20, "DMG"), sale(3, 84, "NM"), sale(4, 40, null), sale(5, 90, "NM"), sale(6, 30, "HP")] }];
test("an ungraded search shows its best copy so far, keeps it when stopped, and gives way to the finished picks", async t => {
    const server = await fixtureServer(t), root = server.resolvedUrls.local[0], origin = new URL(root).origin;
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const picture = '<svg xmlns="http://www.w3.org/2000/svg" width="250" height="350"><rect width="250" height="350" fill="#b8522e"/></svg>';
    // `stays`: the copy that led while it ran is still the best pick at the end.
    await Promise.all([[360], [390], [820], [834], [1440], [2560], [390, true], [1440, true]].map(async ([width, stays = false]) => {
        const page = await browser.newPage({ viewport: { width, height: 1000 }, hasTouch: width < 1000, isMobile: width < 640, reducedMotion: "reduce" }), errors = [];
        page.setDefaultTimeout(8000);
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.href === art) return route.fulfill({ contentType: "image/svg+xml", body: picture });
            if (url.origin !== origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="max-width:1576px;margin:auto;padding:16px"></main>' });
            if (url.pathname === "/api/card-search/interpret") return route.fulfill({ json: { input: criteria.name, criteria, choices: [], catalogStatus: "skipped", requiresReview: false } });
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { zip, costUsd: 0 } });
            return route.continue();
        });
        await page.goto(root);
        await page.evaluate(async () => {
            // The test sends the run's events one at a time.
            const real = window.fetch, stream = new TransformStream(), writer = stream.writable.getWriter();
            window.send = events => { for (const event of events) writer.write(new TextEncoder().encode(JSON.stringify(event) + "\n")); };
            window.fetch = (input, init) => String(input).endsWith("/api/card-search/run") ? Promise.resolve(new Response(stream.readable)) : real(input, init);
            const { React, createRoot, CardSearch } = await import("/test/browser/raw-fixture.jsx");
            createRoot(document.getElementById("root")).render(React.createElement(CardSearch, { onShippingSettings() {} }));
        });
        const field = page.getByRole("textbox", { name: "Card name" });
        await field.fill(criteria.name);
        // Someone who scrolls down before the search's first frame is not pulled back to the progress. The frame is held until the scroll is in.
        await page.evaluate(() => {
            const space = document.createElement("div"); space.id = "space"; space.style.height = "3000px"; document.body.append(space);
            const real = window.requestAnimationFrame; window.held = [];
            window.requestAnimationFrame = run => window.held.push(run);
            window.release = () => { window.requestAnimationFrame = real; for (const run of window.held) real(run); };
        });
        await field.press("Enter");
        await page.getByRole("list", { name: "Search progress" }).waitFor();
        await page.evaluate(() => { window.scrollTo(0, 1500); window.release(); });
        await page.waitForTimeout(150);
        assert.ok(await page.evaluate(() => scrollY) > 1000, "the page stays where they scrolled");
        await page.evaluate(() => { document.getElementById("space").remove(); window.scrollTo(0, 0); });
        const send = events => page.evaluate(list => window.send(list), events), reviewed = (i, completed) => ({ type: "reviewed", listingId: listings[i].id, entry: entries[i], completed });
        const preview = ids => ({ type: "preview", evaluation: ids && evaluation(ids) });
        const results = page.getByRole("region", { name: "Search results" }), heading = results.getByRole("heading", { name: "Leading", exact: true }), card = results.getByRole("article");
        await send([{ type: "batch", criteria, data: { searchId, query: criteria.name, checkedAt: at, shippingDestination: zip, totalFound: 8, searched: 8, detailChecks: 8, excluded: 0, verified: [], candidates: listings,
            identityCandidateIds: listings.map(row => row.id), best: null, notice: "" } }, { type: "phase", phase: "assessing", total: 8 }, ...listings.map(row => ({ type: "started", listingId: row.id })), reviewed(3, 1)]);
        await results.getByText("Your best deals appear here once the matching copies are checked.").waitFor();
        assert.equal(await heading.count(), 0, "nothing graded yet");
        // Before a copy passes, a phone's panel follows and minimizes the same way.
        const minimize = page.getByRole("button", { name: "Minimize progress" }), slim = page.getByRole("button", { name: /Show cards/ });
        if (width < 640) {
            await page.getByRole("complementary", { name: "Inspection lens" }).evaluate(node => window.scrollTo(0, node.getBoundingClientRect().top + scrollY - 60));
            await page.waitForTimeout(150);
            assert.ok(Math.abs((await minimize.locator("..").boundingBox()).y - 8) <= 1, "it is pinned to the top");
            process.env.POKESCOUT_SHOTS && await page.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/early-${width}.png` });
            await minimize.click();
            await page.waitForTimeout(700);
            assert.ok((await slim.boundingBox()).y >= 0 && (await slim.boundingBox()).height <= 74);
            process.env.POKESCOUT_SHOTS && await page.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/early-minimized-${width}.png` });
            await slim.click();
            await page.evaluate(() => window.scrollTo(0, 0));
        }
        await send([preview([3])]);
        await heading.waitFor();
        await page.getByText("The leading copy is below · still checking the rest").first().waitFor();
        await results.getByText("Still checking 7 more copies, so a better one may take its place.").waitFor();
        await send([reviewed(0, 2), preview([0])]);
        await card.getByText("$55.33", { exact: true }).first().waitFor();
        // A listing its first look finds to be another card has nothing left to check. Feraligatr, December 25: "248 more copies" stayed to the end.
        await send([{ type: "reviewed", listingId: listings[7].id, entry: { screened: true, otherCard: true }, completed: 3 }]);
        await results.getByText("Still checking 5 more copies, so a better one may take its place.").waitFor();
        // Gengar, December 25: 276 copies priced too high to win stayed "still to check" to the end, then "not checked" under "Deal comparison complete".
        await send([{ type: "skipped", looks: 3, checks: 0 }]);
        await results.getByText("Still checking 2 more copies, so a better one may take its place.").waitFor();
        assert.equal(await card.count(), 1, "one copy, not a list");
        assert.equal(await page.getByText(/✓ Best pick|Your best deals/).count(), 0, "nothing is called a deal yet");
        const [top, spots] = await Promise.all([card.boundingBox(), page.getByRole("region", { name: "Cards to beat" }).boundingBox()]);
        assert.ok(top.y + top.height <= spots.y, "it comes before the other conditions");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the page scrolls sideways");
        // The panel and its moving cards follow over the copy at every width. A phone can minimize it into a slim bar and bring it back.
        const stages = page.getByRole("list", { name: "Search progress" }), photos = page.getByRole("list", { name: "Seller photos being checked" }), stop = page.getByRole("button", { name: "Stop checking" });
        const shot = name => process.env.POKESCOUT_SHOTS && page.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/${name}-${width}.png` });
        await shot("top");
        await card.evaluate(node => window.scrollTo(0, node.getBoundingClientRect().top + scrollY - 90));
        await page.waitForTimeout(150);
        await shot("scrolled");
        if (width < 640) {
            const panel = minimize.locator(".."), box = await panel.boundingBox();
            assert.ok(box.y >= 0 && box.y <= 16 && box.height <= 200, `at ${box.y}, ${box.height} px tall`);
            assert.ok(await photos.evaluate(node => { const { top, bottom } = node.getBoundingClientRect(); return top >= 0 && bottom <= innerHeight && node.children.length > 0; }), "the cards are in view");
            for (const button of [minimize, stop]) assert.ok((await button.boundingBox()).height >= 44);
            const fits = (node, share) => page.waitForFunction(([node, share]) => node.scrollWidth <= node.clientWidth && node.offsetHeight < innerHeight * share, [node, share]);
            const large = on => largestText(page, on ? 2 : 1);
            const tall = await page.evaluate(() => document.documentElement.scrollHeight);
            await large(true);
            await fits(await panel.elementHandle(), .37);
            await large(false);
            // A busy computer can take a while to draw the page at its usual size again. Until then the copy isn't where it will be.
            await page.waitForFunction(tall => document.documentElement.scrollHeight === tall, tall);
            await page.evaluate(() => new Promise(done => { window.scrollBy(0, 100); requestAnimationFrame(() => requestAnimationFrame(done)); }));
            const before = await card.boundingBox();
            await minimize.click();
            assert.ok(Math.abs((await card.boundingBox()).y - before.y) <= 1, "the copy stays where it was");
            assert.ok(await slim.evaluate(node => node === document.activeElement), "focus moves to the slim bar");
            assert.equal(await photos.count(), 0);
            const bar = await slim.boundingBox();
            await shot("minimized");
            assert.ok(bar.y >= 0 && bar.height >= 44 && bar.y + bar.height <= 82, `at ${bar.y}, ${bar.height} px tall`);
            await large(true);
            await fits(await slim.elementHandle(), .2);
            await large(false);
            // It stays minimized as the search moves on, and still counts.
            await send([{ type: "phase", phase: "refreshing" }]);
            await slim.getByText("Pick deals").waitFor();
            await page.waitForTimeout(150);
            const held = await card.boundingBox();
            await slim.click();
            assert.ok(Math.abs((await card.boundingBox()).y - held.y) <= 1, "the copy stays where it was");
            assert.ok(await minimize.evaluate(node => node === document.activeElement), "focus moves back");
            await photos.waitFor();
        } else assert.equal(await minimize.count() + await slim.count(), 0);
        assert.ok(await stages.evaluate(node => { const { top, bottom } = node.getBoundingClientRect(); return bottom > 0 && top < innerHeight; }), "the panel is in view");
        if (width === 820) {
            await page.getByRole("button", { name: "Stop checking" }).click();
            await page.getByText("Search stopped.").waitFor();
            assert.equal(await results.getByText("Estimated sale price", { exact: false }).count(), 0);
            await card.getByText("$55.33", { exact: true }).first().waitFor();
            assert.equal(await heading.count(), 0);
            assert.equal(await page.getByText(/rechecked these prices/).count(), 0, "its price wasn't checked again");
        } else {
            const reviews = Object.fromEntries([0, 1, 3].map(i => [listings[i].id, { ...entries[i], offerChecked: true }]));
            // Someone who has scrolled down to the results keeps them where they are when the search ends.
            const first = page.locator("li[data-key]").first(), room = await page.addStyleTag({ content: "#root { padding-bottom: 1500px !important; }" });
            await first.evaluate(node => window.scrollBy({ top: node.getBoundingClientRect().top - innerHeight * .25, behavior: "instant" }));
            await page.waitForTimeout(150);
            // With motion on, as on most phones: a card sliding to its new place must not hide how far it moved.
            await page.emulateMedia({ reducedMotion: "no-preference" });
            if (stays && width === 1440) {
                // December 26: with the leading copy on the page, cards rose out of their own stacks instead of coming down from the row.
                await send([reviewed(1, 3)]);
                const from = await page.waitForFunction(() => {
                    const flight = document.getAnimations().find(a => a.id === "card-landing" && a.effect.target.dataset.flight), photo = document.querySelector("[data-inspection-row] [data-dealt] img");
                    if (!flight || !photo) return false;
                    flight.pause(); flight.currentTime = 0;
                    const [card, own] = [flight.effect.target, photo].map(node => node.getBoundingClientRect());
                    // Its first frame can be drawn just before the clock starts.
                    flight.currentTime = -1;
                    const early = flight.effect.target.getBoundingClientRect();
                    if (Math.abs(early.left - card.left) > 1 || Math.abs(early.top - card.top) > 1) throw new Error("the card blinks away as it lifts off");
                    flight.play();
                    return { x: card.left + card.width / 2 - own.left - own.width / 2, y: card.top + card.height / 2 - own.top - own.height / 2 };
                }).then(handle => handle.jsonValue());
                assert.ok(Math.abs(from.x) < 4 && Math.abs(from.y) < 6, `the card leaves its own photo, off by ${from.x}, ${from.y}`);
                // Leaving for another page mid-flight takes the card along; it is on its stack on the way back.
                const left = await page.evaluate(async () => {
                    const root = document.getElementById("root"), y = scrollY, flying = document.querySelectorAll("[data-flight]").length;
                    root.hidden = true;
                    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done))));
                    const after = document.querySelectorAll("[data-flight]").length;
                    root.hidden = false; scrollTo(0, y);
                    return { flying, after, placed: document.querySelectorAll('[data-spots] [data-copy]').length };
                });
                assert.deepEqual([left.flying, left.after], [1, 0], "nothing flies over another page");
                assert.ok(left.placed > 1, "and the copy is on its stack");
            }
            const reading = (await first.boundingBox()).y;
            await send([reviewed(1, 3), { type: "outcome", outcome: { status: "complete", note: "", criteria, reviews, groups: [], evaluation: { ...evaluation(stays ? [0, 1, 3] : [1, 0, 3]), marketComparisons: recorded } } }]);
            await results.getByRole("heading", { name: "Your best deals" }).waitFor();
            await card.getByText(stays ? "$55.33" : "$64.99", { exact: true }).first().waitFor();
            await page.waitForTimeout(1200);
            const moved = (await first.boundingBox()).y - reading;
            assert.ok(Math.abs(moved) <= 2, `the best pick stays put at ${width}${stays ? ", still leading" : ""}, moved ${moved} from ${reading}, page at ${await page.evaluate(() => scrollY)}`);
            const beat = page.getByRole("region", { name: "Cards to beat" }), [best, under] = await Promise.all([card.first().boundingBox(), beat.boundingBox()]);
            assert.ok(best.y + best.height <= under.y, "the best pick is still above the other conditions");
            assert.ok(await page.evaluate(() => document.querySelector("li[data-key]").compareDocumentPosition(document.querySelector("[data-spots]")) & Node.DOCUMENT_POSITION_FOLLOWING), "and the keyboard reaches it first");
            const down = page.getByRole("button", { name: "Compare copies by condition" });
            assert.equal(await down.count(), width < 640 ? 1 : 0, "only a phone needs a way down to them");
            if (stays) {
                if (width < 640) {
                    await down.click();
                    await page.waitForFunction(() => { const { top } = document.querySelector('[aria-label="Cards to beat"]').getBoundingClientRect(); return top >= 0 && top < innerHeight / 2; });
                }
                assert.deepEqual(errors, []); return;
            }
            await page.emulateMedia({ reducedMotion: "reduce" });
            await room.evaluate(node => node.remove());
            if (width < 640) {
                await largestText(page);
                const cutWords = () => page.locator("article, [aria-label='Cards to beat']").evaluateAll(cutText);
                // A price still sliding into its place is not cut.
                for (let i = 0; i < 20 && (await cutWords()).length; i++) await page.waitForTimeout(100);
                assert.deepEqual(await cutWords(), [], `words cut or run together at the largest text, ${width}`);
                const cut = await page.evaluate(() => [...document.querySelectorAll("strong, h4")].filter(node => node.offsetWidth && !node.closest("[inert]") && /^\$|Cards to beat/.test(node.textContent))
                    .filter(node => { const range = document.createRange(); range.selectNodeContents(node); const { left, right } = range.getBoundingClientRect(); return left < 0 || right > innerWidth - 16; }).map(node => node.textContent));
                assert.deepEqual(cut, [], "prices run off the screen");
                const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
                if (process.env.POKESCOUT_SHOTS) await page.screenshot({ fullPage: true, path: `${process.env.POKESCOUT_SHOTS}/finished-large-${width}.png` });
                await largestText(page, 1);
                assert.ok(wide <= 0, `the results are ${wide} px too wide at twice the text size`);
            }
            // A 100% seller comes with how few buyers that is, on the closed card.
            await card.getByText("newer · 100% positive · 5 feedback").waitFor();
            // Sales in other conditions don't set the price shown for a Near Mint pick.
            const estimate = results.locator("summary").filter({ hasText: "Estimated sale price" });
            await estimate.getByText("$84.00", { exact: true }).waitFor();
            assert.equal(await estimate.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
            if (process.env.ESTIMATE_SHOTS) {
                await estimate.evaluate(node => node.scrollIntoView({ block: "center" }));
                await page.screenshot({ path: process.env.ESTIMATE_SHOTS + "/context-" + width + ".png" });
            }
            await estimate.getByText("3 Near Mint sales", { exact: true }).waitFor();
            await estimate.focus();
            await page.keyboard.press("Enter");
            assert.equal(await estimate.evaluate(el => el.parentElement.open), true);
            await results.getByRole("heading", { name: "Near Mint · $84.00 median" }).waitFor();
            await results.getByText("3 recorded sales").waitFor();
            // Feraligatr, December 25: a $656.85 1st Edition sat above cheaper, cleaner Unlimited copies with no word why.
            await card.getByText("1st Edition · More wear than the best pick, for $9.66 less").waitFor();
            // A condition that only repeats the seller's own word is said calmly, not as a warning.
            await card.getByText("The seller calls it heavily played.").waitFor();
            await card.getByText("Seller mentions a crease.").first().waitFor();
            await page.getByRole("region", { name: "Cards to beat" }).getByText("5 weren’t worth opening").waitFor();
            assert.equal(await page.getByText("not checked").count(), 0);
            await results.getByText("What was checked").click();
            await results.getByText("We left 5 listings unopened. Going by the price, delivery and title, they couldn’t beat the copies here.").waitFor();
            assert.equal(await heading.count(), 0);
            // The pick has one button. The two quieter ways to look closer share one line, each tall enough to tap.
            const [details, question] = await Promise.all(["Listing details", "Ask a question"].map(name => card.first().getByRole("button", { name, exact: true }).boundingBox()));
            assert.ok(Math.abs(details.y - question.y) <= 1 && details.x + details.width <= question.x, `they share a line at ${width}`);
            assert.ok(Math.min(details.height, question.height) >= 44, `they can be tapped at ${width}`);
            await page.evaluate(() => window.scrollTo(0, 0));
            await shot("finished");
            process.env.POKESCOUT_SHOTS && await card.first().screenshot({ path: `${process.env.POKESCOUT_SHOTS}/pick-${width}.png` });
        }
        assert.deepEqual(errors, []);
        await page.close();
    }));
});
