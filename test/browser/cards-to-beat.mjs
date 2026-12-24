import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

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
            const { SearchProgress } = await import("/client/src/components/SearchProgress.tsx");
            const { CardsToBeat } = await import("/client/src/components/CardsToBeat.tsx");
            const { startCheck } = await import("/client/src/search-progress-view.ts");
            const { searchSpots } = await import("/client/src/cards-to-beat.ts");
            const root = createRoot(document.getElementById("root")), spots = searchSpots(filter, slab);
            const conditions = filter === "near-mint" ? ["near-mint"] : filter === "mint-or-near-mint" ? ["mint", "near-mint"] : ["near-mint", "lightly-played", "moderately-played", "heavily-played"];
            const prices = [1035, 12.5, 90, 24, 36, 55, 210, 34, 18, 37, 14480, 70, 33, 140, 26, 1260.75];
            let listings = prices.map((price, i) => ({ id: "v" + i, image: "/favorites/base1-4.png", price, delivered: i % 5 !== 4 }));
            let photos = [], identified = 0, assessed = 0, matched = 0, stage = "reviewing";
            const frames = [], clipped = [], wait = ms => new Promise(resolve => setTimeout(resolve, ms));
            // Words must stay inside their spot; pictures may lean out of the stack.
            const inspect = step => {
                const places = [...document.querySelectorAll('[aria-label="Cards to beat"] li')];
                places.forEach((place, i) => {
                    const box = place.getBoundingClientRect();
                    for (const text of place.querySelectorAll("h5, strong, small, article > div > span, article > span:first-child")) {
                        const range = document.createRange(); range.selectNodeContents(text);
                        for (const line of range.getClientRects()) if (line.width && (line.left < box.left - 1 || line.right > box.right + 1 || line.bottom > box.bottom + 1)) clipped.push(`${step}, spot ${i}: ${text.textContent}`);
                    }
                });
                return places;
            };
            const draw = async (step, ms = 50) => {
                root.render(React.createElement(SearchProgress, { stage, graded: Boolean(slab), found: 200, planned: prices.length, identified, matched, assessed, photos, listings, spots, onStop() {} }));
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
                    finish(earlier, earlier === 5 ? { verdict: "unchecked", note: "Not confirmed" } : { verdict: "pass", note: "Checked", condition: conditions[earlier % conditions.length] });
                    // eBay's shipping quote arrives with the check for most copies.
                    if (earlier !== 4) listings = listings.map(row => row.id === "v" + earlier ? { ...row, delivered: true } : row);
                    await draw("assessed " + earlier);
                }
            }
            window.finishSearch = async () => {
                stage = "comparing"; await draw("choosing", 1500);
                // A search that ran out of time says how many listings it never reached.
                identified -= 3; await draw("out of time");
                if (!/3\s*not checked/.test(document.querySelector('[aria-label="Cards to beat"] p').innerText)) clipped.push("the unchecked count is missing");
                root.render(React.createElement(CardsToBeat, { spots, listings, photos, bestId: "v12" }));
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
        const winner = page.locator("li[data-won]");
        assert.equal(await winner.count(), 1);
        assert.match(await winner.innerText(), /Best deal[\s\S]*\$33/);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll at the finish");
        await page.close();
        assert.deepEqual(errors, []);
        assert.deepEqual(clipped, []);
        // A rounded line height can shift the page by one pixel; anything more counts as a move.
        const far = (a, b) => a.length !== b.length || a.some((value, i) => Math.abs(value - b[i]) > 1.5);
        const moved = frames.filter((frame, i) => i && far(frame.boxes, frames[i - 1].boxes)).map(frame => frame.step);
        assert.deepEqual(moved, [], "spots hold their place and size");
    };
    const runs = [...SIZES.map(size => [size, "any"]), ...[SIZES[0], SIZES[2], SIZES[5], SIZES[9], SIZES[11]].flatMap(size => [[size, "mint-or-near-mint"], [size, "any", "PSA 10"]])];
    const failures = [];
    while (runs.length) await Promise.all(runs.splice(0, 4).map(async run => {
        try { await check(...run); } catch (error) { failures.push(`${run[0].join("×")} ${run[2] ?? run[1]}: ${error.message}`); }
    }));
    assert.deepEqual(failures, []);
});
