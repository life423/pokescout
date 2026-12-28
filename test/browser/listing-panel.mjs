import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { cutText, largestText } from "./cut-text.mjs";
import { fixtureServer } from "./fixture-server.mjs";

const photo = '<svg xmlns="http://www.w3.org/2000/svg" width="950" height="1300"><rect width="100%" height="100%" fill="#7a6a50"/></svg>';

async function openPanel(browser, origin, { width, height, zoom, best = false, covers = false }) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    page.setDefaultTimeout(15_000);
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.hostname === "i.ebayimg.com") return route.fulfill({ contentType: "image/svg+xml", body: photo });
        if (url.origin !== new URL(origin).origin) return route.abort();
        return url.pathname === "/" ? route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width"><main id="root" style="height: 2400px"></main>' }) : route.continue();
    });
    await page.goto(origin);
    if (zoom > 1) await largestText(page, zoom);
    // Where the keyboard only lies over the page (iPhone Safari, Android Chrome), the visual viewport alone gets shorter.
    if (covers) await page.evaluate(() => {
        const view = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0, scale: 1 });
        Object.defineProperty(window, "visualViewport", { configurable: true, value: view });
    });
    await page.evaluate(async best => {
        const { React, createRoot, flushSync, SearchListingCard } = await import("/test/browser/raw-fixture.jsx"), { Drawer } = await import("/client/src/components/common/Drawer.tsx"), { watchKeyboard } = await import("/client/src/keyboard.ts");
        watchKeyboard();
        const h = React.createElement, checkedAt = "2026-12-24T12:00:00Z", images = [1, 2, 3, 4].map(name => `https://i.ebayimg.com/images/g/${name}/s-l1600.jpg`);
        const listing = { id: "v1|223456789012|0", title: "Pokemon Dark Gengar 6/105 Neo Destiny Holo", url: "https://www.ebay.com/itm/223456789012", price: 860, shipping: 5, total: 865, condition: "Ungraded", images, reasons: [], match: "candidate", checkedAt, sourceFingerprint: "f",
            seller: { username: "a-seller", feedbackPercentage: 100, feedbackScore: 3081 }, arrives: { from: "2099-01-04", to: "2099-01-09" }, returnDays: 0 };
        const findings = ["front", "back", "corners", "edges", "surface", "centering"].map((area, index) => ({ area, severity: index % 2 ? "minor" : "none-visible", photoIndices: [index % 2 + 1], detail: `A note about the ${area} that runs on for a while.` }));
        const result = { listingId: listing.id, sourceFingerprint: "f", checkedAt, verdict: "likely-match", identityStatus: "confirmed", analysisOutcome: "assessed", mode: "deep", reviewStage: "condition", reviewStatus: "complete", printingStatus: "not-required", summary: "", limitations: "",
            observations: [], warnings: [], remainingQuestions: [], unresolvedFields: [], resolvedIdentity: [], photos: images.map((url, index) => ({ url, index: index + 1 })), reviewedPhotoCount: 4, availablePhotoCount: 4, photoCoverage: { attempted: 4, failed: 0, omitted: 0, duplicates: 0 },
            eligibleForComparison: true, conditionStatus: "complete", conditionAssessment: { condition: "near-mint", grade: 7, summary: "Light wear on the back.", findings } };
        flushSync(() => createRoot(document.getElementById("root")).render(h(Drawer, { wide: true, open: true, title: "Listing details", onClose() {} },
            h(SearchListingCard, { listing, framed: true, onClose() {}, onAsk: async () => (await window.slow, { answer: "The corners have a little wear. ".repeat(20), photoIndices: [] }), review: { state: { screened: true, result }, onStop() {} }, recommendation: best ? "best-overall" : "good-deal", provisional: !best }))));
    }, best);
    await page.waitForFunction(() => [...document.querySelectorAll("[data-photo-stage] img")].every(image => image.complete && image.naturalWidth));
    return page;
}

test("a phone's listing panel scrolls to its end by touch, from edge to edge, also at the largest text", async t => {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    for (const [width, height] of [[360, 640], [390, 800]]) for (const zoom of [1, 2]) for (const best of [false, true]) {
        const at = `${width}, text x${zoom}, ${best ? "best pick" : "passed"}`;
        const page = await openPanel(browser, origin, { width, height, zoom, best });
        const card = page.getByRole("dialog", { name: "Listing details" }).locator("article"), end = card.getByRole("button", { name: /Hide listing details/ });
        await page.waitForFunction(() => [...document.querySelectorAll("[data-photo-stage] img")].every(image => image.complete && image.naturalWidth));
        assert.ok(await card.evaluate(el => el.scrollHeight <= el.clientHeight + 1), `${at}: the card is as tall as what is in it`);
        assert.deepEqual(await card.evaluate(el => { const { left, right } = el.getBoundingClientRect(); return [left, right]; }), [0, width], `${at}: no box inside the panel`);
        assert.ok(await card.evaluate(el => el.parentElement.scrollWidth <= el.parentElement.clientWidth), `${at}: no sideways scroll`);
        const row = await card.getByRole("button", { name: "Next seller photo" }).evaluateHandle(el => el.parentElement);
        assert.deepEqual(await page.evaluate(`(${cutText})([...document.querySelectorAll("article")])`), [], `${at}: every word fits`);
        const [first, count, last] = await row.evaluate(el => [...el.children].map(each => each.getBoundingClientRect().toJSON()));
        assert.ok(first.right <= last.left && last.right <= width && (zoom > 1 ? count.bottom <= first.top + 1 : first.right <= count.left && count.right <= last.left), `${at}: Previous, the count and Next stand apart`);
        if (zoom === 1) {
            const price = await card.getByText("$865.00", { exact: true }).boundingBox();
            if (height === 800) assert.ok(price.y + price.height <= height, `${at}: the whole price shows before scrolling: ${JSON.stringify(price)}`);
            const [checks, kind] = await card.evaluate(el => [el.querySelector('[role="status"]'), [...el.querySelectorAll("p")].find(each => each.textContent === "BUY IT NOW")].map(each => each.getBoundingClientRect().toJSON()));
            assert.ok(checks.right <= kind.left && checks.top < kind.bottom && kind.top < checks.bottom, `${at}: what was checked and how it sells share a line`);
        }
        if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: `output/panel-${width}-${zoom}x${best ? "-best" : ""}.png` });
        // A finger, not a script: the panel moves and the page behind it doesn't.
        const touch = await page.context().newCDPSession(page);
        const finger = (type, y) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: y === undefined ? [] : [{ x: width / 2, y }] });
        for (let i = 0; i < 40 && await end.evaluate(el => el.getBoundingClientRect().bottom > innerHeight); i++) {
            await finger("touchStart", height * .85);
            for (let step = 1; step <= 6; step++) await finger("touchMove", height * (.85 - step * .1));
            await finger("touchEnd");
        }
        const seen = await end.boundingBox();
        assert.ok(seen.y > 0 && seen.y + seen.height <= height, `${at}: the end comes into view: ${JSON.stringify(seen)}`);
        assert.equal(await page.evaluate(() => scrollY), 0, `${at}: the page behind stays`);
        // Android shrinks the page when its keyboard opens. A shorter window stands in for that here, with the question box low enough to be covered.
        const question = card.getByLabel("Your question about this copy");
        await question.evaluate(el => { const panel = el.closest("article").parentElement; panel.scrollTop += el.getBoundingClientRect().top - innerHeight * .8; el.focus({ preventScroll: true }); });
        await page.setViewportSize({ width, height: Math.round(height * .55) });
        await page.waitForFunction(() => document.documentElement.hasAttribute("data-keyboard"));
        await page.waitForTimeout(700);
        const typed = await question.evaluate(el => { const { top, bottom } = el.getBoundingClientRect(), panel = el.closest("article").parentElement.getBoundingClientRect(); return { top, bottom, from: panel.top, to: panel.bottom }; });
        assert.ok(typed.top >= typed.from && typed.bottom <= typed.to, `${at}: the keyboard leaves the whole question box in view: ${JSON.stringify(typed)}`);
        assert.ok(await question.evaluate(el => el === document.activeElement), `${at}: typing goes on`);
        await page.close();
    }
});

test("a keyboard that lies over the page leaves the question box whole above it, and doesn't pull back someone who scrolls", async t => {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    for (const [width, height] of [[360, 640], [390, 800]]) for (const zoom of [1, 2]) {
        const at = `${width}, text x${zoom}`;
        const page = await openPanel(browser, server.resolvedUrls.local[0], { width, height, zoom, covers: true });
        const question = page.getByLabel("Your question about this copy");
        const keyboard = tall => page.evaluate(tall => { visualViewport.height = tall; visualViewport.dispatchEvent(new Event("resize")); }, tall);
        const whole = async (visible, what) => {
            await page.waitForTimeout(700);
            const { top, bottom } = await question.evaluate(el => el.getBoundingClientRect().toJSON());
            assert.ok(top > 60 && bottom <= visible, `${at}: ${what}: ${JSON.stringify({ top, bottom, visible })}`);
        };
        await question.evaluate(el => { const panel = el.closest("article").parentElement; panel.scrollTop += el.getBoundingClientRect().top - innerHeight * .8; el.focus({ preventScroll: true }); });
        const covered = Math.round(height * .55);
        await keyboard(covered);
        await whole(covered, "the whole box is above the keyboard");
        assert.ok(await question.evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 16), `${at}: an iPhone won't zoom in`);
        // A suggestion row makes the keyboard taller.
        // The browser's own scroll to the typed line can carry the top of the box out of sight. That gets put right too.
        await question.evaluate(el => { const panel = el.closest("article").parentElement; panel.scrollTop += el.getBoundingClientRect().top - panel.getBoundingClientRect().top + 40; });
        await keyboard(covered - 50);
        await whole(covered - 50, "it moves up when the keyboard grows");
        assert.equal(await page.evaluate(() => scrollY), 0, `${at}: the page behind stays`);
        // Closing and reopening, with a finger on the panel as it opens: it stays where they put it.
        await keyboard(height);
        await keyboard(covered);
        const left = await question.evaluate(el => { const panel = el.closest("article").parentElement; el.dispatchEvent(new Event("touchmove", { bubbles: true })); panel.scrollTop -= 200; return panel.scrollTop; });
        await page.waitForTimeout(700);
        assert.equal(await question.evaluate(el => el.closest("article").parentElement.scrollTop), left, `${at}: nothing pulls them back`);
        // Nor when the keyboard or the browser's bar changes the height again.
        await keyboard(covered - 40);
        await page.waitForTimeout(700);
        assert.equal(await question.evaluate(el => el.closest("article").parentElement.scrollTop), left, `${at}: nor a taller keyboard`);
        // Back at the box and asking: the answer pushes it down, and it stays above the keyboard.
        await question.evaluate(el => { el.dispatchEvent(new Event("pointerdown", { bubbles: true })); el.blur(); el.focus({ preventScroll: true }); el.closest("article").parentElement.scrollTop += el.getBoundingClientRect().bottom - visualViewport.height + 12; });
        // A longer question makes the box taller as it wraps.
        // Safari doesn't hold the page in place as content grows, so neither does this.
        await question.evaluate(el => { el.closest("article").parentElement.style.overflowAnchor = "none"; });
        // Past the retries that follow the keyboard's opening, which would hide a fault here.
        await page.waitForTimeout(700);
        const short = (await question.boundingBox()).height;
        await question.fill("Are there any creases, dents or whitening on the back that the photos show? ".repeat(3));
        // At the largest text it may already stand at its tallest.
        const long = (await question.boundingBox()).height;
        assert.ok(zoom > 1 ? long >= short : long > short, `${at}: the box grew: ${short} to ${long}`);
        await whole(covered - 40, "it stays above the keyboard as it grows");
        await question.press("Enter");
        await page.getByText(/The corners have a little wear/).waitFor();
        await whole(covered - 40, "the answer doesn't push it behind the keyboard");
        // Someone who scrolls up to look at the listing while a reply is on its way stays there when it arrives.
        await page.evaluate(() => { window.slow = new Promise(resolve => { window.reply = resolve; }); });
        await question.fill("And the corners?");
        await question.press("Enter");
        await page.waitForTimeout(700);
        const panel = () => question.evaluate(el => el.closest("article").parentElement.scrollTop);
        await question.evaluate(el => { el.dispatchEvent(new Event("touchmove", { bubbles: true })); el.closest("article").parentElement.scrollTop -= 300; });
        const looking = await panel();
        await page.evaluate(() => window.reply());
        await page.waitForFunction(() => document.querySelectorAll('[role="log"] > div').length === 4);
        await page.waitForTimeout(700);
        assert.equal(await panel(), looking, `${at}: the reply doesn't pull them back`);
        // Back at the box and typing the next question as a reply lands: the line stays above the keyboard.
        await page.evaluate(() => { window.slow = new Promise(resolve => { window.reply = resolve; }); });
        await question.fill("And the edges?");
        await question.press("Enter");
        await page.waitForTimeout(700);
        await question.evaluate(el => { el.dispatchEvent(new Event("touchmove", { bubbles: true })); el.closest("article").parentElement.scrollTop -= 300; });
        await question.fill("One more");
        await page.evaluate(() => window.reply());
        await page.waitForFunction(() => document.querySelectorAll('[role="log"] > div').length === 6);
        await whole(covered - 40, "a reply landing as they type leaves the box above the keyboard");
        // Tapping something else takes the keyboard's focus first. What is under the finger stays there.
        const end = page.getByRole("button", { name: /Hide listing details/ });
        await end.evaluate(el => { el.closest("article").parentElement.scrollTop = 1e6; });
        const before = await end.boundingBox();
        await question.evaluate(el => el.blur());
        await page.waitForTimeout(200);
        assert.deepEqual(await end.boundingBox(), before, `${at}: nothing moves out from under a tap`);
        // A box too tall for the space, its top out of sight and the typed line above the keyboard: typing doesn't move it.
        await question.evaluate(el => { el.style.minHeight = el.style.maxHeight = "500px"; el.focus({ preventScroll: true }); });
        await page.waitForTimeout(700);
        const tall = await question.evaluate(el => {
            const panel = el.closest("article").parentElement;
            panel.scrollTop += el.getBoundingClientRect().bottom - visualViewport.height + 12;
            const at = () => [panel.scrollTop, el.getBoundingClientRect().top < panel.getBoundingClientRect().top];
            const set = at();
            el.dispatchEvent(new Event("input", { bubbles: true }));
            return { set, typed: at() };
        });
        assert.ok(tall.set[1], `${at}: the tall box starts above the panel`);
        assert.deepEqual(tall.typed, tall.set, `${at}: typing doesn't move a box too tall to fit`);
        await page.close();
    }
});
