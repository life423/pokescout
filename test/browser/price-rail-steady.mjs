import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// Replays a raw search: a first look at every listing, then a condition check of each match while first looks continue.
test("the price rail stays put and keeps its pictures while kept copies get their condition check", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const check = async width => {
        const page = await browser.newPage({ viewport: { width, height: 1100 }, hasTouch: width < 1000 });
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
                body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="max-width:1440px;margin:auto"></main>' });
            if (url.pathname.startsWith("/favorites/")) return route.fulfill({ path: "client/public/favorites/base1-4.png" });
            return route.continue();
        });
        await page.goto(origin);
        const { frames, lost } = await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { SearchProgress } = await import("/client/src/components/SearchProgress.tsx");
            const { startCheck } = await import("/client/src/search-progress-view.ts");
            const root = createRoot(document.getElementById("root"));
            const prices = [35, 12, 90, 24, 36, 55, 210, 34, 18, 37, 480, 70, 33, 140, 26, 60];
            let listings = prices.map((price, i) => ({ id: "v" + i, image: "/favorites/base1-4.png", price, delivered: i % 5 !== 4 }));
            let photos = [], identified = 0, assessed = 0, matched = 0;
            const frames = [], lost = [];
            const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
            let had = new Set();
            const draw = async (step, ms = 60) => {
                root.render(React.createElement(SearchProgress, { stage: identified < 3 ? "reviewing" : "assessing", graded: false, found: 200,
                    planned: prices.length, identified, matched, assessed, photos, listings, onStop() {} }));
                await wait(ms);
                const rail = document.querySelector('[role="img"][aria-label^="Price rail"]');
                if (!rail) return;
                const box = rail.getBoundingClientRect();
                frames.push({ step, top: box.top + scrollY, height: box.height, left: box.left, width: box.width });
                const pictured = new Set([...rail.querySelectorAll("[data-kept-id]")].filter(el => el.querySelector(':scope > img[width="30"]')).map(el => el.dataset.keptId));
                for (const id of had) if (!pictured.has(id) && !["fail", "unchecked"].includes(photos.find(p => p.id === id).verdict)) lost.push(step + ": " + id);
                had = pictured;
            };
            const start = (i, look) => { photos = startCheck(photos, { id: "v" + i, image: "/favorites/base1-4.png", title: i % 2 ? "Alakazam 1/102 Base Set Holo" : "Pokemon Alakazam 1/102 Base Set Unlimited Holo Rare WOTC 1999 vintage card, see photos", look }); };
            const finish = (i, change) => { photos = photos.map(p => p.id === "v" + i ? { ...p, ...change } : p); };
            start(0, "identity"); await draw("first look", 300);
            const findings = { corners: "Moderate wear", edges: "Moderate wear", centering: "None visible", surface: "Not clear in photos" };
            const reasons = ["Different card", "Anniversary reprint", "Different printing"];
            for (let i = 0; i < prices.length; i++) {
                if (i + 1 < prices.length) start(i + 1, "identity");
                const out = i % 5 === 1;
                identified++; if (!out) matched++;
                finish(i, out ? { verdict: "fail", note: reasons[(i - 1) / 5 % 3] } : { verdict: "pass", note: "Your card" });
                await draw("identified " + i);
                if (!out) { start(i, "condition"); await draw("condition check " + i); }
                // The condition check of an earlier copy returns; one is not confirmed.
                const earlier = i - 2;
                if (earlier >= 0 && earlier % 5 !== 1) {
                    assessed++;
                    finish(earlier, earlier === 5 ? { verdict: "unchecked", note: "Not confirmed" } : { verdict: "pass", note: "AI condition: Near mint", findings });
                    // eBay's shipping quote arrives with the check.
                    listings = listings.map(row => row.id === "v" + earlier ? { ...row, delivered: true } : row);
                    await draw("assessed " + earlier);
                }
            }
            await draw("rests", 1400);
            return { frames, lost };
        });
        const spread = key => { const values = frames.map(frame => frame[key]); return Math.max(...values) - Math.min(...values); };
        const moves = frames.filter((frame, i) => i && Math.abs(frame.top - frames[i - 1].top) > 1).map(frame => `${frame.step} → ${Math.round(frame.top)}`);
        if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: `output/price-rail-steady-${width}.png`, fullPage: true });
        await page.close();
        assert.deepEqual(errors, []);
        assert.deepEqual({ lost, moves, height: spread("height"), left: spread("left"), width: spread("width") },
            { lost: [], moves: [], height: 0, left: 0, width: 0 }, `${width}px`);
    };
    const results = await Promise.allSettled([360, 390, 820, 1440, 2560].map(check));
    for (const result of results) if (result.status === "rejected") throw result.reason;
});
