import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

const photo = (width, height) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#7a6a50"/></svg>`;

test("an open listing shows its photos side by side at every width, and closes back to where it was", async t => {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    await Promise.all([360, 390, 820, 1440, 2560].map(async width => {
        const height = width < 700 ? 800 : width < 1000 ? 1180 : width < 2000 ? 900 : 1416;
        const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
        page.setDefaultTimeout(15_000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            // Slabs are tall and narrow; one seller photo in "wide" is a landscape shot.
            if (url.hostname === "i.ebayimg.com") return route.fulfill({ contentType: "image/svg+xml", body: url.pathname.includes("wide") ? photo(1600, 1200) : url.pathname.includes("small") ? photo(127, 225) : photo(950, 1600) });
            if (url.origin !== new URL(origin).origin) return route.abort();
            return url.pathname === "/" ? route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width"><main id="root"></main>' }) : route.continue();
        });
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot, flushSync, SearchListingCard } = await import("/test/browser/raw-fixture.jsx");
            const root = createRoot(document.getElementById("root"));
            window.closes = 0;
            window.show = (names, slab, onPage) => {
                const images = names.map(name => `https://i.ebayimg.com/images/g/${name}/s-l1600.jpg`), at = "2026-12-24T12:00:00Z";
                const listing = { id: `v1|${names.length}${slab ? 1 : 2}3456789012|0`, title: "Growlithe 28/102", url: "https://www.ebay.com/itm/123456789012", price: 400, shipping: 7, total: 407, condition: "Graded", images, reasons: [], match: "candidate", checkedAt: at,
                    seller: { username: "a-seller-with-quite-a-long-name", feedbackPercentage: 100, feedbackScore: 3081 }, arrives: { from: "2099-01-04", to: "2099-01-09" }, returnDays: 0 };
                const finding = (area, severity, ...photoIndices) => ({ area, severity, photoIndices, detail: `A note about the ${area} that runs on for a while.` });
                const result = { listingId: listing.id, checkedAt: at, verdict: "likely-match", identityStatus: "confirmed", analysisOutcome: "assessed", mode: "deep", reviewStage: "condition", reviewStatus: "complete", printingStatus: "not-required", summary: "",
                    observations: [], warnings: [], remainingQuestions: [], unresolvedFields: [], resolvedIdentity: [], limitations: "", photos: images.map((url, index) => ({ url, index: index + 1 })), reviewedPhotoCount: images.length, availablePhotoCount: images.length,
                    photoCoverage: { attempted: images.length, failed: 0, omitted: 0, duplicates: 0 }, eligibleForComparison: true,
                    ...(slab ? { conditionStatus: "not-required", slabLabel: { grade: "9", grader: "PSA", edition: "first-edition", finish: "non-holo", photoIndex: 1, text: "GROWLITHE" }, certificate: { number: "73534937", source: "photo", status: "unavailable" } }
                        : { conditionStatus: "complete", conditionAssessment: { condition: "near-mint", grade: 7, summary: "Light wear on the back.", findings: [finding("front", "none-visible", 2), finding("back", "minor", 1), finding("corners", "minor", 1, 2), finding("edges", "minor", 1), finding("surface", "none-visible", 2), finding("centering", "none-visible", 2)] } }) };
                flushSync(() => root.render(React.createElement(SearchListingCard, { key: listing.id + onPage, listing, review: { state: { screened: true, result }, onStop() {} }, onAsk: async () => ({}), onShowListing() {}, ...(onPage && { openRequest: 0, onClose() { window.closes++; } }) })));
            };
        });
        const card = page.locator("article"), open = page.locator('article[data-expanded="true"]');
        for (const [names, slab] of [...(width === 2560 ? [[["small", "b"], true], [["b", "small"], true]] : []), [["a", "b"], true], [["a"], true], [["a", "wide", "c", "d", "e"], true], [["a", "b", "c", "small"], false]]) {
            const at = `${width}, ${names.length} photos, ${slab ? "slab" : "raw"}`;
            await page.evaluate(([names, slab]) => window.show(names, slab, false), [names, slab]);
            const opener = card.getByRole("button", { name: "Growlithe 28/102", exact: true });
            await opener.press("Enter");
            await open.waitFor();
            const photos = open.getByRole("button", { name: /^Enlarge seller photo/ });
            // Side by side only when it is the front and the back.
            assert.equal(await photos.count(), slab && names.length > 2 ? 1 : Math.min(2, names.length), at);
            await page.waitForFunction(() => [...document.querySelectorAll('article[data-expanded="true"] [data-photo-stage] img')].every(image => image.complete && image.naturalWidth));
            await page.waitForTimeout(100);
            // Nothing stays written over a loaded photo.
            await open.getByText("Loading photo…").first().waitFor({ state: "detached" });
            const boxes = await photos.evaluateAll(all => all.map(each => each.getBoundingClientRect().toJSON()));
            if (boxes.length > 1) assert.ok(boxes[0].x + boxes[0].width <= boxes[1].x && Math.abs(boxes[0].y - boxes[1].y) < 1, `${at}: side by side`);
            for (const box of boxes) assert.ok(box.width > 90 && box.height <= height, `${at}: a photo fits the screen: ${JSON.stringify(box)}`);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${at}: no sideways scroll`);
            assert.deepEqual(await open.evaluate(el => [...el.querySelectorAll("dd, h3, p, button, a")].filter(each => each.scrollWidth > each.clientWidth + 1 && each.clientWidth > 1 && getComputedStyle(each).display !== "inline").map(each => each.textContent)), [], `${at}: every word fits`);
            // A tall photo gives up at most three tenths of its height, also beside a tiny one.
            if (names.length === 2 && names.includes("small")) assert.ok(Math.max(...boxes.map(box => box.height)) >= 845 * .7 - 1, `${at}: ${JSON.stringify(boxes)}`);
            // Beside each other, neither column ends long before the other, whatever shape the photos have.
            if (width >= 820) {
                const { gap, order } = await open.evaluate(el => {
                    const end = name => el.querySelector(`[data-part="${name}"]`)?.getBoundingClientRect().bottom ?? 0, { fit, side } = el.querySelector("[data-fit]").dataset;
                    const right = Math.max(end("facts"), ...side.split(" ").filter(Boolean).map(end), fit === "beside" ? end("price") : 0);
                    const words = [...el.querySelectorAll('[data-part="findings"], [data-part="ask"]')].map(node => node.getBoundingClientRect());
                    return { gap: Math.abs((fit === "above" ? end("price") : end("photos")) - right), order: words.length < 2 || words[0].bottom <= words[1].top };
                });
                assert.ok(gap < 170, `${at}: ${gap}px stand empty under one column`);
                assert.ok(order, `${at}: the notes and the questions are reached in the order they are seen`);
            }
            for (const fact of ["Jan 4 to Jan 9", "Not accepted", ...(slab ? ["PSA certificate"] : ["Corners"])]) assert.equal(await open.getByText(fact, { exact: true }).count(), 1, `${at}: ${fact}`);
            // A raw card's front leads although the seller put its back first.
            if (!slab) assert.deepEqual(await open.locator("figcaption").allInnerTexts(), ["Front", "Back"], at);
            if (!slab) {
                const next = open.getByRole("button", { name: "Next seller photo" }), position = (await next.boundingBox()).y;
                await next.click();
                assert.equal(await photos.count(), 1, `${at}: any other photo stands alone`);
                await open.getByText("3 / 4", { exact: true }).waitFor();
                await next.click();
                await page.waitForFunction(() => document.querySelector('article[data-expanded="true"] [data-photo-stage] img')?.naturalWidth === 127);
                await page.waitForFunction(() => document.querySelector('article[data-expanded="true"] [data-photo-stage]').getBoundingClientRect().width <= 127.5);
                assert.equal((await next.boundingBox()).y, position, `${at}: Next stays under the finger`);
                // Another photo, chosen while enlarged, keeps the keyboard's place when it closes.
                await photos.click();
                await page.keyboard.press("ArrowLeft");
                await page.keyboard.press("Escape");
                await page.locator("dialog[open]").waitFor({ state: "detached" });
                assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Enlarge seller photo 3", at);
                await next.click();
                await next.click();
                assert.equal(await photos.count(), 2, `${at}: and it comes round to the pair`);
            }
            if (process.env.POKESCOUT_UI_AUDIT === "1") await open.screenshot({ path: `output/listing-${slab ? "slab" : "raw"}-${names.length}-${width}.png` });
            // Escape leaves an enlarged photo first, then the listing.
            await photos.last().click();
            await page.locator("dialog[open]").waitFor();
            await page.keyboard.press("Escape");
            await page.locator("dialog[open]").waitFor({ state: "detached" });
            assert.equal(await open.count(), 1, at);
            await page.keyboard.press("Escape");
            await open.waitFor({ state: "detached" });
            await page.waitForFunction(() => document.activeElement?.textContent === "Growlithe 28/102");
            // Opened with the mouse, Escape closes it straight away too.
            await opener.click();
            await open.waitFor();
            await page.keyboard.press("Escape");
            await open.waitFor({ state: "detached" });
            await opener.press("Enter");
            await open.getByRole("button", { name: "Close listing details" }).click();
            await open.waitFor({ state: "detached" });
        }
        // One opened low on the screen comes into view. As in the app, the page goes on below it.
        await page.evaluate(() => { window.show(["a", "b"], true, false); document.body.style.paddingTop = innerHeight - 150 + "px"; document.body.style.paddingBottom = innerHeight + "px"; scrollTo(0, 0); });
        await card.getByRole("button", { name: "Growlithe 28/102", exact: true }).click();
        await open.waitFor();
        await page.waitForFunction(() => document.querySelector("article").getBoundingClientRect().top < innerHeight / 2);
        await page.keyboard.press("Escape");
        await open.waitFor({ state: "detached" });
        await page.evaluate(() => { document.body.style.paddingTop = document.body.style.paddingBottom = ""; });
        // A copy opened from elsewhere on the page takes the focus, and hands closing back to the page.
        await page.evaluate(() => window.show(["a", "b"], true, true));
        await page.waitForFunction(() => document.activeElement?.tagName === "ARTICLE");
        await page.keyboard.press("Escape");
        assert.equal(await page.evaluate(() => window.closes), 1);
        assert.equal(await page.evaluate(() => window.__pokescoutBack()), true);
        assert.equal(await page.evaluate(() => window.closes), 2);
        assert.deepEqual(errors, []);
        await page.close();
    }));
});

test("the results list moves only when places change, not when a listing in it opens", async t => {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const page = await browser.newPage(), origin = server.resolvedUrls.local[0];
    await page.route("**/*", route => new URL(route.request().url()).origin !== new URL(origin).origin ? route.abort()
        : new URL(route.request().url()).pathname === "/" ? route.fulfill({ contentType: "text/html", body: '<main id="root"></main>' }) : route.continue());
    await page.goto(origin);
    const moving = await page.evaluate(async () => {
        const { React, createRoot, flushSync } = await import("/test/browser/raw-fixture.jsx"), { LiveRanking } = await import("/client/src/components/find/LiveRanking.tsx");
        const root = createRoot(document.getElementById("root")), frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        const show = keys => flushSync(() => root.render(React.createElement(LiveRanking, { live: false }, keys.map(key => React.createElement("div", { key, id: key, style: { minHeight: 80 } }, key)))));
        const count = () => [...document.querySelectorAll("li")].filter(item => item.getAnimations().length).length, seen = [];
        show(["a", "b"]); await frame();
        document.getElementById("a").style.paddingTop = "900px"; await frame(); show(["a", "b"]); seen.push(count());
        document.getElementById("a").style.paddingTop = ""; await frame(); show(["a", "b"]); seen.push(count());
        show(["b", "a"]); seen.push(count());
        return seen;
    });
    assert.deepEqual(moving, [0, 0, 2]);
});

test("opening a listing closes the one that was open, and stays where it was on screen", async t => {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    await Promise.all([390, 1440].map(async width => {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        page.setDefaultTimeout(15_000);
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.hostname === "i.ebayimg.com") return route.fulfill({ contentType: "image/svg+xml", body: photo(950, 1600) });
            if (url.origin !== new URL(origin).origin) return route.abort();
            return url.pathname === "/" ? route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width"><main id="root" style="padding: 900px 0"></main>' }) : route.continue();
        });
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot, flushSync, SearchListingCard } = await import("/test/browser/raw-fixture.jsx");
            const openOne = { current: null }, chats = new Map(), h = React.createElement, at = "2026-12-24T12:00:00Z";
            const review = id => ({ onStop() {}, state: { screened: true, result: { listingId: id, sourceFingerprint: "f", checkedAt: at, verdict: "likely-match", identityStatus: "confirmed", analysisOutcome: "assessed", mode: "deep", reviewStage: "condition", reviewStatus: "complete", conditionStatus: "complete", printingStatus: "not-required", summary: "", limitations: "",
                observations: [], warnings: [], remainingQuestions: [], unresolvedFields: [], resolvedIdentity: [], photos: [], reviewedPhotoCount: 1, availablePhotoCount: 1, photoCoverage: { attempted: 1, failed: 0, omitted: 0, duplicates: 0 }, eligibleForComparison: false } } });
            const listing = number => ({ id: `v1|${number}23456789012|0`, title: `Copy ${number}`, url: "https://www.ebay.com/itm/123456789012", price: 40, shipping: 0, total: 40, condition: "Ungraded", images: [`https://i.ebayimg.com/images/g/${number}/s-l1600.jpg`], reasons: [], match: "candidate", seller: null });
            flushSync(() => createRoot(document.getElementById("root")).render([1, 2, 3, 4].map(number => h(SearchListingCard, { key: number, listing: listing(number), review: review(listing(number).id), openOne, chats, compact: number > 2, rank: number,
                onAsk: () => new Promise(done => { window.answer = (answer = "The corners are clean.") => done({ answer, photoIndices: [] }); }), onShowListing() {} }))));
        });
        const card = number => page.locator("article").nth(number - 1), opener = number => card(number).getByRole("button", { name: `Copy ${number}`, exact: true });
        const open = page.locator('article[data-expanded="true"]');
        const top = number => card(number).evaluate(el => el.getBoundingClientRect().top);
        await opener(1).press("Enter");
        await open.waitFor();
        await page.waitForTimeout(500);
        // The next one, near the top of the screen, opens there although the one above it closes.
        await opener(2).evaluate(el => scrollBy(0, el.getBoundingClientRect().top - 200));
        const before = await top(2);
        await opener(2).press("Enter");
        const after = await page.evaluate(() => new Promise(done => { const seen = []; const look = () => { seen.push(document.querySelectorAll("article")[1].getBoundingClientRect().top); if (seen.length < 40) requestAnimationFrame(look); else done(seen); }; look(); }));
        assert.ok(after.every(at => Math.abs(at - before) <= 2), `${width}: it stays at ${before}: ${after}`);
        assert.equal(await open.count(), 1, `${width}: one is open`);
        assert.equal(await card(2).getAttribute("data-expanded"), "true");
        assert.ok(await card(2).evaluate(el => el.contains(document.activeElement)), `${width}: the keyboard is in it`);
        // One above it closes the one below, and Escape goes back to the one that was open last.
        await opener(1).evaluate(el => scrollBy(0, el.getBoundingClientRect().top - 200));
        await opener(1).press("Enter");
        await page.waitForFunction(() => document.querySelectorAll("article")[0].dataset.expanded === "true" && document.querySelectorAll('article[data-expanded="true"]').length === 1);
        await page.keyboard.press("Escape");
        await open.waitFor({ state: "detached" });
        assert.ok(await opener(1).evaluate(el => el === document.activeElement), `${width}: closing gives the keyboard back its place`);
        // What was asked, and what was being typed, is still there after another one opened in between. So is an answer that came meanwhile.
        const row = number => card(number).getByRole("button", { name: new RegExp(`^Copy ${number}: `) }), box = open.getByLabel("Your question about this copy");
        await row(3).press("Enter");
        await box.fill("How are the corners?");
        await box.press("Enter");
        await box.fill("And the back?");
        await row(4).press("Enter");
        // Switched away from in the middle of opening, the last one leaves nothing on the page.
        await row(3).press("Enter");
        await row(4).press("Enter");
        await page.waitForTimeout(60);
        assert.ok(await page.evaluate(() => document.querySelectorAll("body > img").length <= 1), `${width}: only the open one's photo is on its way`);
        assert.equal(await card(3).evaluate(el => el.getAnimations().filter(each => each.effect.getKeyframes().some(frame => frame.height)).length), 0, `${width}: the closed one is still`);
        await page.evaluate(() => window.answer());
        await row(3).press("Enter");
        await card(3).getByText("The corners are clean.").waitFor();
        assert.equal(await box.inputValue(), "And the back?", `${width}: the words being typed`);
        // A long answer makes the questions taller than the photo. They go below it, but not while someone is typing there.
        if (width === 1440) {
            const side = () => page.evaluate(() => document.querySelector('article[data-expanded="true"] [data-fit]').dataset.side);
            await box.press("Enter");
            await box.focus();
            assert.equal(await side(), "ask");
            await page.evaluate(() => window.answer("The back is clean. ".repeat(150)));
            await open.getByText(/^The back is clean/).waitFor();
            await page.waitForTimeout(500);
            assert.equal(await side(), "ask", "nothing moves under the typing");
            await box.evaluate(el => el.blur());
            await page.waitForFunction(() => document.querySelector('article[data-expanded="true"] [data-fit]').dataset.side === "");
        }
        // Turned to another width after a question, it is arranged for that width.
        await page.setViewportSize({ width: width === 390 ? 1200 : 390, height: 900 });
        await page.waitForFunction(wide => Boolean(document.querySelector('article[data-expanded="true"] [data-fit]')) === wide, width === 390);
        await page.close();
    }));
});
