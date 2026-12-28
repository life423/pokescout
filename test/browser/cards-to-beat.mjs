import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";
import { cutText, largestText } from "./cut-text.mjs";

const SIZES = [[320, 640], [360, 780], [390, 844], [430, 932], [600, 960], [820, 1180], [844, 390], [1024, 768], [1180, 820], [1440, 900], [1920, 1080], [2560, 1440]];

// Replays a raw search: a first look at every listing, then a condition check of each match while first looks continue.
test("cards to beat fits every screen, never moves while the search runs and crowns the search's winner", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const check = async ([width, height], filter, slab) => {
        const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 1000 });
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            // The app's own gutters, so the panel gets the room it has on the Find page.
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
                body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="max-width:1880px;margin:auto;padding:16px clamp(12px,2.5vw,40px)"></main>' });
            if (url.pathname.startsWith("/favorites/")) return route.fulfill({ path: "client/public/favorites/base1-4.png" });
            if (url.pathname === "/card-back.webp") return route.fulfill({ path: "client/public/card-back.webp" });
            return route.continue();
        });
        await page.goto(origin);
        const shot = name => process.env.POKESCOUT_UI_AUDIT === "1" && page.screenshot({ path: `output/cards-to-beat-${filter}${slab ? "-slab" : ""}-${name}-${width}.png`, fullPage: true });
        const { frames, clipped } = await page.evaluate(async ({ filter, slab }) => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { SearchProgress } = await import("/client/src/components/find/SearchProgress.tsx");
            const { CardsToBeat } = await import("/client/src/components/find/CardsToBeat.tsx");
            const { startCheck } = await import("/client/src/components/find/search-progress-view.ts");
            const { searchSpots } = await import("/client/src/components/find/cards-to-beat.ts");
            const root = createRoot(document.getElementById("root")), spots = searchSpots(filter, slab);
            const conditions = filter === "near-mint" ? ["near-mint"] : filter === "mint-or-near-mint" ? ["mint", "near-mint"] : ["near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"];
            const prices = [1035, 12.5, 90, 24, 36, 55, 210, 34, 18, 37, 14480, 70, 33, 140, 26, 1260.75];
            let listings = prices.map((price, i) => ({ id: "v" + i, image: "/favorites/base1-4.png", price, delivered: i % 5 !== 4 }));
            let photos = [], identified = 0, assessed = 0, matched = 0, stage = "reviewing";
            const frames = [], clipped = [], wait = ms => new Promise(resolve => setTimeout(resolve, ms));
            // Words must stay inside their spot; pictures may lean out of the stack.
            const sectionSelector = spots.length === 1 ? '[aria-label="Card to beat"]' : '[aria-label="Cards to beat"]';
            const inspect = step => {
                const places = [...document.querySelectorAll(sectionSelector + ' li')];
                places.forEach((place, i) => {
                    const box = place.getBoundingClientRect();
                    for (const text of place.querySelectorAll("h5, strong, small, button span, article > div > span, article > span:first-child")) {
                        const range = document.createRange(); range.selectNodeContents(text);
                        for (const line of range.getClientRects()) if (line.width && (line.left < box.left - 1 || line.right > box.right + 1 || line.bottom > box.bottom + 1)) clipped.push(`${step}, spot ${i}: ${text.textContent}`);
                    }
                });
                // The phone ring's words sit under the cards; they get the section's width.
                const section = document.querySelector(sectionSelector), edge = section?.getBoundingClientRect();
                for (const line of section?.querySelector("[data-stage]") ? section.querySelectorAll("p > *") : []) { const box = line.getBoundingClientRect(); if (box.left < edge.left - 1 || box.right > edge.right + 1) clipped.push(`${step}: ${line.textContent}`); }
                for (const line of section?.querySelector("[data-stage]") ? section.querySelectorAll("p") : []) if (line.scrollWidth > section.clientWidth + 1) clipped.push(`${step}: ${line.textContent}`);
                return section ? [section, ...places] : places;
            };
            const draw = async (step, ms = 50) => {
                root.render(React.createElement(SearchProgress, { stage, graded: Boolean(slab), found: 200, planned: prices.length, identified, matched, assessed, photos, listings, spots, onStop() {}, onOpen() {} }));
                await wait(ms);
                frames.push({ step, boxes: inspect(step).map(place => { const box = place.getBoundingClientRect(); return [box.left, box.top + scrollY, box.width, box.height]; }).flat() });
            };
            const start = (i, look) => { photos = startCheck(photos, { id: "v" + i, image: "/favorites/base1-4.png", title: "Alakazam 1/102 Base Set Holo", look }); };
            const finish = (i, change) => { photos = photos.map(photo => photo.id === "v" + i ? { ...photo, ...change } : photo); };
            start(0, "identity"); await draw("first look", 300);
            if (!slab) stage = "assessing";
            for (let i = 0; i < prices.length; i++) {
                if (i + 1 < prices.length) start(i + 1, "identity");
                const out = i % 5 === 1;
                identified++; if (!out) matched++;
                finish(i, out ? { verdict: "fail", note: "Different card" } : { verdict: "pass", note: "Your card" });
                if (!out) start(i, "condition");
                await draw("identified " + i);
                const earlier = i - 2;
                if (earlier >= 0 && earlier % 5 !== 1) {
                    assessed++;
                    finish(earlier, earlier === 5 ? { verdict: "unchecked", note: "Printing marks hidden" } : { verdict: "pass", note: "Checked", condition: conditions[earlier % conditions.length] });
                    // eBay's shipping quote arrives with the check for most copies.
                    if (earlier !== 4) listings = listings.map(row => row.id === "v" + earlier ? { ...row, delivered: true } : row);
                    await draw("assessed " + earlier);
                }
            }
            window.finishSearch = async () => {
                stage = "comparing"; await draw("choosing", 1500);
                // A search that ran out of time says how many listings it never reached.
                identified -= 3; await draw("out of time");
                if (!/3\s*not checked/.test(document.querySelector(sectionSelector + ' p').innerText)) clipped.push("the unchecked count is missing");
                root.render(React.createElement(CardsToBeat, { spots, listings, photos, bestId: "v12", onOpen() {} }));
                await wait(1300); inspect("finished"); return clipped;
            };
            await draw("rests", 1000);
            return { frames, clipped };
        }, { filter, slab });
        await shot("running");
        if (!slab) assert.ok(await page.locator('img[src="/card-back.webp"]').evaluateAll(backs => backs.length > 0 && backs.every(back => back.naturalWidth > 0)), "the card back loads");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
        clipped.push(...await page.evaluate(() => window.finishSearch()));
        await shot("finished");
        assert.equal(await page.locator("li[data-won]").count(), 1);
        const ring = width <= 640 && !slab, winner = ring ? page.locator('[data-seat="0"][data-won]') : page.locator("li[data-won]");
        assert.equal(await winner.count(), 1, "the winner is in front");
        assert.match(await (ring ? page.getByRole("region", { name: "Cards to beat" }) : winner).innerText(), ring ? /\$33[\s\S]*Best pick/ : /Best pick[\s\S]*\$33/);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll at the finish");
        await page.close();
        assert.deepEqual(errors, []);
        assert.deepEqual(clipped, []);
        // A rounded line height can shift the page by one pixel; anything more counts as a move.
        const far = (a, b) => a.length !== b.length || a.some((value, i) => Math.abs(value - b[i]) > 1.5);
        const moved = frames.filter((frame, i) => i && far(frame.boxes, frames[i - 1].boxes)).map(frame => `${frame.step}: ${frame.boxes.slice(0, 4).map(Math.round)} after ${frames[frames.indexOf(frame) - 1].boxes.slice(0, 4).map(Math.round)}`);
        assert.deepEqual(moved, [], "spots hold their place and size");
    };
    const runs = [...SIZES.map(size => [size, "any"]), ...[SIZES[0], SIZES[2], SIZES[5], SIZES[9], SIZES[11]].flatMap(size => [[size, "mint-or-near-mint"], [size, "any", "PSA 10"]])];
    const failures = [];
    while (runs.length) await Promise.all(runs.splice(0, 4).map(async run => {
        try { await check(...run); } catch (error) { failures.push(`${run[0].join("×")} ${run[2] ?? run[1]}: ${error.message}`); }
    }));
    assert.deepEqual(failures, []);
});

test("on a phone the ring turns to a new leader, to a tap and to a swipe", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width: 390, height: 1400 }, hasTouch: true });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(5000);
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="padding:12px"></main>' });
        if (url.pathname.startsWith("/favorites/")) return route.fulfill({ path: "client/public/favorites/base1-4.png" });
        if (url.pathname === "/card-back.webp") return route.fulfill({ path: "client/public/card-back.webp" });
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { SearchProgress } = await import("/client/src/components/find/SearchProgress.tsx");
        const { CardsToBeat } = await import("/client/src/components/find/CardsToBeat.tsx");
        const { searchSpots } = await import("/client/src/components/find/cards-to-beat.ts");
        const root = createRoot(document.getElementById("root")), spots = searchSpots("any"), image = "/favorites/base1-4.png";
        const cards = [["near-mint", 90], ["lightly-played", 60], ["lightly-played", 50], ["lightly-played", 70], ["moderately-played", 40], ["damaged", 30]];
        const listings = cards.map(([, price], i) => ({ id: "v" + i, image, price, delivered: true }));
        // kept: which cards have passed. Two more are always ruled out.
        const photos = kept => [...cards.map(([condition], i) => ({ id: "v" + i, image, look: "condition", ...kept.includes(i) ? { verdict: "pass", condition } : { verdict: "busy" } })),
            ...["Different card", "Different printing"].map((note, i) => ({ id: "x" + i, image, look: "identity", verdict: "fail", note }))];
        window.opened = []; const open = id => window.opened.push(id);
        window.search = kept => root.render(React.createElement(SearchProgress, { stage: "assessing", graded: false, found: 8, planned: 8, identified: 8, matched: 6, assessed: kept.length, photos: photos(kept), listings, spots, onStop() {}, onOpen: open }));
        window.finish = bestId => root.render(React.createElement(CardsToBeat, { spots, listings, photos: photos([0, 1, 2, 3, 4, 5]), bestId, onOpen: open }));
    });
    const front = page.locator('[aria-label="Cards to beat"] button[aria-pressed="true"]');
    const facing = async (name, step) => { try { await page.waitForFunction(name => document.querySelector('[aria-label="Cards to beat"] button[aria-pressed="true"]')?.ariaLabel.startsWith(name) && !document.getAnimations().some(a => a.id === "card-landing"), name); } catch { assert.fail(`${step}: expected ${name}, got ${await front.getAttribute("aria-label")}`); } };
    const search = kept => page.evaluate(kept => window.search(kept), kept);
    await search([]); await search([0]); await facing("Near mint or better, $90", "first copy");
    await search([0, 1]); await facing("Lightly played, $60", "a new leader turns the ring");
    await search([0, 1, 4]); await facing("Moderately played, $40", "and the next");
    await search([0, 1, 4, 2]); await facing("Lightly played, $50", "a cheaper copy takes the top");
    await page.getByRole("button", { name: /^Near mint or better/ }).tap(); await facing("Near mint or better", "tap");
    await search([0, 1, 4, 2, 5]); await page.getByRole("button", { name: /^Damaged, \$30/ }).waitFor(); await facing("Near mint or better", "a stack turned to by hand stays in front");
    const stage = await page.locator("[data-stage]").boundingBox();
    const swipe = async by => { await page.mouse.move(stage.x + 180, stage.y + 90); await page.mouse.down(); await page.mouse.move(stage.x + 180 + by, stage.y + 95, { steps: 4 }); await page.mouse.up(); };
    await swipe(-90); await facing("Lightly played", "swipe left");
    await swipe(90); await swipe(90); await facing("Damaged", "swipe right wraps round");
    await swipe(10); await facing("Damaged", "a nudge is not a swipe");
    await page.touchscreen.tap(stage.x + stage.width - 24, stage.y + 100); await facing("Near mint or better", "a tap on the card to the right");
    await page.touchscreen.tap(stage.x + 24, stage.y + 100); await facing("Damaged", "a tap on the card to the left");
    // A swipe that ends on the card it began on, by mouse or by finger, never opens it. A tap or a key press does.
    const middle = { x: stage.x + stage.width / 2, y: stage.y + 100 }, touch = await page.context().newCDPSession(page);
    const drag = async path => {
        await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [middle] });
        // At a finger's pace: after moves with no time between them, Chrome can ignore the next tap.
        for (const by of path) { await page.waitForTimeout(30); await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: middle.x + by, y: middle.y }] }); }
        await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    await drag([-15, -30, -45]); await facing("Near mint or better", "finger swipe left");
    await drag([15, 30, 45]); await facing("Damaged", "finger swipe right");
    await drag([20, 40, 20, 0]); await facing("Damaged", "there and back");
    await page.waitForTimeout(400);
    assert.deepEqual(await page.evaluate(() => window.opened), [], "swipes open nothing");
    const card = page.getByRole("button", { name: "Open the listing: Damaged, $30" });
    await card.tap(); await card.press("Enter"); await card.click();
    assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), ["v5", "v5", "v5"]);
    // A mouse resting on the page never spoils a finger's tap, whether it moves before the finger lifts or just after.
    await page.evaluate(() => { for (const type of ["pointerdown", "pointerup"]) document.addEventListener(type, event => {
        if (event.pointerType === "touch") event.target.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, pointerType: "mouse", clientX: event.clientX + 60, clientY: event.clientY }));
    }); });
    await card.tap();
    await page.waitForFunction(() => window.opened.length === 1);
    await page.waitForTimeout(400);
    // Nor does a finger that drifts a little.
    await drag([12]);
    await page.waitForFunction(() => window.opened.length === 2);
    assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), ["v5", "v5"]);

    assert.equal(await page.getByText(/ruled out/).filter({ visible: true }).count(), 0, "a phone gives ruled-out copies no space of their own");

    await page.evaluate(() => window.finish("v2")); await facing("Lightly played, $50, best pick", "the winner comes to the front");
    await page.getByRole("button", { name: /^Damaged/ }).tap(); await facing("Damaged", "other stacks can still be looked at");
    await card.tap();
    assert.deepEqual(await page.evaluate(() => window.opened), ["v5"], "still opens once the search is over");
    await page.getByText("$20 less, more wear").waitFor();
    // The winner keeps its mark while another stack is in front, and only the stack in front is filled.
    const fill = name => page.getByRole("button", { name }).evaluate(el => getComputedStyle(el).backgroundColor);
    await page.waitForTimeout(400);
    assert.notEqual(await fill(/^Damaged/), await fill(/^Lightly played/));
    assert.match(await page.getByRole("button", { name: /^Lightly played/ }).innerText(), /✓/);
    assert.deepEqual(errors, []);
});
test("five piles on a phone hold four-figure prices, at normal and the largest text", async t => {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    for (const width of [360, 390, 448]) {
        const page = await browser.newPage({ viewport: { width, height: 700 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
        await page.route("**/*", route => new URL(route.request().url()).pathname === "/" ? route.fulfill({ contentType: "text/html",
            body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="padding:12px 32px"></main>' }) : route.continue());
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { CardsToBeat } = await import("/client/src/components/find/CardsToBeat.tsx"), { searchSpots } = await import("/client/src/components/find/cards-to-beat.ts");
            const image = "/favorites/base1-4.png", root = createRoot(document.getElementById("root"));
            const cards = [["near-mint", 1148.5], ["lightly-played", 1060.25], ["moderately-played", 1040], ["heavily-played", 1022.75], ["damaged", 1010.1]];
            window.show = done => root.render(React.createElement(CardsToBeat, { spots: searchSpots("any"), listings: cards.map(([, price], i) => ({ id: "v" + i, image, price, delivered: i % 2 === 0 })),
                photos: cards.map(([condition], i) => ({ id: "v" + i, image, look: "condition", verdict: "pass", condition })), onOpen() {}, ...done ? { bestId: "v0" } : { left: { count: 12, label: "to check" } } }));
        });
        for (const done of [false, true]) {
            await page.evaluate(done => window.show(done), done);
            await page.getByRole("button", { name: /^Damaged, \$1,010.10/ }).waitFor();
            for (const large of [false, true]) {
                await largestText(page, large ? 2 : 1);
                await page.waitForTimeout(100);
                if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/piles-${width}-${done}-${large}.png` });
                const where = `at ${width}, ${done ? "finished" : "running"}, ${large ? "largest" : "normal"} text`;
                assert.deepEqual(await page.getByRole("region", { name: "Cards to beat" }).evaluateAll(cutText), [], where);
                const boxes = await page.locator('[aria-label="Cards to beat"] li button').evaluateAll(nodes => nodes.map(node => [node.getBoundingClientRect(), node.scrollWidth - node.clientWidth]).map(([{ top, width }, over]) => ({ top, width, over })));
                assert.equal(boxes.length, 5);
                for (const { top, width, over } of boxes) assert.ok(top === boxes[0].top && Math.abs(width - boxes[0].width) < 1 && over <= 0, `five equal piles in one row ${where}`);
                assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `sideways scroll ${where}`);
            }
        }
        await page.close();
    }
});
test("a stack on the phone ring stays small and always says how many copies it holds", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    await Promise.all([320, 390].map(async width => {
        const page = await browser.newPage({ viewport: { width, height: 700 }, hasTouch: true, reducedMotion: "reduce" });
        page.setDefaultTimeout(5000);
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="padding:28px"></main>' });
            if (url.pathname.startsWith("/favorites/")) return route.fulfill({ path: "client/public/favorites/base1-4.png" });
            return route.continue();
        });
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { CardsToBeat } = await import("/client/src/components/find/CardsToBeat.tsx");
            const { searchSpots } = await import("/client/src/components/find/cards-to-beat.ts");
            const root = createRoot(document.getElementById("root")), image = "/favorites/base1-4.png";
            // The first copy is a cheap Near mint one; every other copy is Lightly played and costs more.
            window.show = (count, filter = "any") => {
                const ids = Array.from({ length: count + 1 }, (_, i) => "v" + i);
                root.render(React.createElement(CardsToBeat, { key: filter, onOpen() {}, spots: searchSpots(filter), left: { count: 0, label: "left to check" },
                    listings: ids.map((id, i) => ({ id, image, price: i ? 1000 + i : 5, delivered: true })),
                    photos: ids.map((id, i) => ({ id, image, look: "condition", verdict: "pass", condition: i ? "lightly-played" : "near-mint" })).reverse() }));
            };
            window.show(1);
        });
        const played = page.getByRole("button", { name: /^Lightly played/ }), words = page.getByRole("region", { name: "Cards to beat" }).locator("p").last();
        await played.tap();
        const reach = [];
        for (const count of [1, 2, 5, 6, 12, 20, 31]) {
            await page.evaluate(count => window.show(count), count);
            await words.getByText(count === 1 ? "1 copy" : count + " copies", { exact: true }).waitFor();
            assert.match(await words.innerText(), /Better condition costs less/);
            assert.ok(await words.evaluate(el => el.scrollWidth <= el.clientWidth + 1), width + ": the words fit");
            reach.push(await page.locator('[data-seat="0"] img').evaluateAll(cards => Math.max(...cards.map(card => card.getBoundingClientRect().right))));
        }
        assert.ok(reach[1] > reach[0] && reach[2] > reach[1], `${width}: the first copies show: ${reach}`);
        assert.ok(reach.slice(3).every(right => right === reach[2]) && reach[2] - reach[0] < 14, `${width}: a tall stack stays small: ${reach}`);
        assert.match(await page.getByRole("button", { name: /^Heavily played/ }).innerText(), /^HP/);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: `output/tall-stack-${width}.png` });
        assert.match(await page.getByRole("button", { name: /^Damaged/ }).innerText(), /^DMG/);
        // Every stack in a search has its own short name.
        for (const filter of ["any", "exclude-damaged", "lightly-played-or-better", "moderately-played-or-better", "mint-or-near-mint"]) {
            await page.evaluate(filter => window.show(1, filter), filter);
            await page.waitForFunction(async filter => { const { searchSpots } = await import("/client/src/components/find/cards-to-beat.ts"); return document.querySelectorAll("[data-seat]").length === searchSpots(filter).length; }, filter);
            const labels = await page.locator('[aria-label="Cards to beat"] li button span').allInnerTexts();
            assert.equal(new Set(labels).size, labels.length, `${filter}: ${labels}`);
        }
        await page.close();
    }));
});
