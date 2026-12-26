import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { fixtureServer } from "../browser/fixture-server.mjs";

test("separate listing facts, estimates and missing evidence across screen sizes", async t => {
    const server = await fixtureServer(t, { sniper: true });
    const origin = server.resolvedUrls.local[0];
    const browser = await chromium.launch({channel: "chrome", args: ["--disable-gpu", "--disable-background-networking"]});
    t.after(() => browser.close());
    const page = await browser.newPage({ hasTouch: true, reducedMotion: "reduce", serviceWorkers: "block" });
    page.setDefaultTimeout(3000);
    const errors = [], reminders = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
        const url = route.request().url();
        if (url === origin) return route.fulfill({ contentType:"text/html; charset=utf-8", body:
            '<meta name="viewport" content="width=device-width, initial-scale=1"><div style="max-width:1280px;margin:auto;padding:16px"><div style="color:var(--link);font-size:14px">Pokescout · Design preview · Sample listings</div><main id="app"></main></div>' });
        if (url === "https://fixture.invalid/card") return route.fulfill({contentType:"image/svg+xml", body:
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 85 120"><rect width="85" height="120" rx="6" fill="#ffe38d"/><rect x="5" y="6" width="75" height="108" fill="#be5b39"/><path d="M12 21h61v48H12z" fill="#193866"/><path d="M12 69l25-33 10 19 10-9 16 23z" fill="#53b3db"/><path d="M12 14h40m-40 68h61M12 94h56M12 101h40" stroke="#fff0cf" stroke-width="3"/></svg>' });
        if (url === origin + "api/sniper/preview") return route.fulfill({json: {quote: {url: "https://fixture.invalid/item"}}});
        if (url === origin + "api/sniper") {
            const { mode, maxBid } = route.request().postDataJSON();
            reminders.push([mode, maxBid]);
            return route.fulfill({json: {job: {}}});
        }
        if (url.startsWith(origin) && !url.includes("/api/") && route.request().method() === "GET") return route.continue();
        errors.push("Unexpected request");
        return route.abort();
    });
    await page.goto(origin);
    await page.evaluate(() => import("/test/auctions/results-fixture.jsx").then(() => null));
    const draw = mode => page.evaluate(m => window.draw(m), mode);
    const cards = page.getByRole("article");
    await cards.nth(1).waitFor();
    assert.equal(await page.getByText("Pokescout · Design preview · Sample listings", {exact:true}).count(), 1);
    const first = cards.first(), second = cards.nth(1);
    const visible = text => page.getByText(text, {exact:true}).first().waitFor();
    await visible("15 shortlisted · 12 photo-checked · 2 shown");
    const titles = () => cards.evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label")));
    // The second auction ends later but has more room below what it is worth.
    await draw("deal");
    assert.deepEqual(await titles(), ["1999 Charizard 4/102 · Holo Unlimited", "Charizard · Base Set 4/102 Holo Rare"]);
    await page.getByRole("button", { name: "Soonest first" }).click();
    assert.deepEqual(await titles(), ["Charizard · Base Set 4/102 Holo Rare", "1999 Charizard 4/102 · Holo Unlimited"]);
    await page.getByRole("button", { name: "Best first" }).click();
    // With every auction past its worth, the first one is not passed off as a bargain, and the page never doubts a grade.
    assert.equal(await page.getByText(/already costs more/).count(), 0);
    await draw("past");
    await visible("Every auction here already costs more than the card is worth, with shipping.");
    assert.doesNotMatch(await page.locator("#app").innerText(), /\bdeal\b|photo estimate|unsure|not sure|can miss/i);
    await draw("done");
    await visible("Moderately played");
    await visible("Heavily played");
    await visible("Lightly played");
    assert.equal(await page.getByText(/Unsubmitted edit|too few recent sales/i).count(),0);
    assert.match(await first.innerText(), /\$364/);
    assert.match(await first.innerText(), /\$325\.00/);
    assert.match(await second.innerText(), /No estimate/);
    assert.match(await second.innerText(), /Starting price/);
    assert.match(await second.innerText(), /\$249\.99/);
    assert.match(await second.innerText(), /No bids yet/);
    assert.doesNotMatch(await second.innerText(), /\$364|Free|\$499\.99|Opening bid/);
    assert.equal(await first.getByRole("link",{name:/Open on eBay .*Charizard/}).count(),1);
    assert.equal(await first.getByRole("button",{name:/Remind me .*Charizard/}).count(),1);
    assert.match(await second.innerText(), /Shipping Not listed/);
    // The second copy has a raw model price that its sales don't support, so its reminder uses the next bid.
    for (const card of [first, second]) {
        await card.getByRole("button",{name:/Remind me/}).click();
        await card.getByRole("button",{name:/Reminder set/}).waitFor();
    }
    assert.deepEqual(reminders, [["reminder", 364], ["reminder", 249.99]]);
    for (const width of [360, 390, 820, 1440, 2560]) {
        await page.setViewportSize({width, height:width < 800 ? 844 : 960});
        await first.locator("img").evaluate(img => img.decode());
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        assert.deepEqual(await page.locator("button,a,summary").evaluateAll(nodes => nodes.filter(node =>
            node.offsetHeight < 44 || node.offsetWidth < 44 || node.scrollWidth > node.clientWidth + 1).map(node=>node.textContent)),[],String(width));
        if (process.env.AUCTION_PREVIEW_DIR) await page.screenshot({path:process.env.AUCTION_PREVIEW_DIR+"/auction-"+width+".png", fullPage:true});
    }
    const toggle = h => page.getByRole("button",{name:"Next "+h+" hours"});
    await page.setViewportSize({width:390, height:844});
    assert.ok(await toggle(10).isDisabled());
    const current = await toggle(10).boundingBox();
    await page.touchscreen.tap(current.x + 10, current.y + 10);
    assert.deepEqual(await page.evaluate(()=>window.actions), []);
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("Tab");
    assert.equal(await toggle(12).evaluate(el=>el === document.activeElement && getComputedStyle(el).outlineStyle !== "none"),true);
    await page.keyboard.press("Enter");
    assert.deepEqual(await page.evaluate(()=>window.actions), [12]);
    // People can type their own number of hours. Only a whole number eBay can answer starts a search.
    const custom = page.getByRole("button",{name:"Custom hours"}), typed = page.getByLabel("Ending in the next");
    for (const width of [360, 390, 820, 2560]) {
        await page.setViewportSize({width, height:844});
        await custom.click();
        assert.equal(await typed.evaluate(el=>el === document.activeElement),true);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(width));
        assert.deepEqual(await page.locator("header button,header input").evaluateAll(nodes => nodes.filter(node =>
            node.offsetHeight < 44 || node.offsetWidth < 44 || node.scrollWidth > node.clientWidth + 1).map(node=>node.textContent)),[],String(width));
        await page.keyboard.press("Escape");
        await typed.waitFor({state:"detached"});
    }
    await page.setViewportSize({width:390, height:844});
    await custom.tap();
    for (const bad of ["", "0", "241", "1.5", "abc"]) {
        await typed.fill(bad);
        await page.keyboard.press("Enter");
        await page.getByText("Enter a whole number from 1 to 240.").waitFor();
    }
    assert.deepEqual(await page.evaluate(()=>window.actions), [12]);
    await typed.fill("36");
    await page.getByRole("button",{name:"Search",exact:true}).tap();
    assert.deepEqual(await page.evaluate(()=>window.actions), [12, 36]);
    await draw("custom");
    await page.getByRole("button",{name:"Next 36 hours. Change",pressed:true}).tap();
    assert.equal(await typed.inputValue(),"36");
    await toggle(10).tap();
    assert.deepEqual(await page.evaluate(()=>window.actions), [12, 36, 10]);
    await page.evaluate(() => { window.actions.length = 1; });
    await draw("done");
    await page.locator("summary").tap();
    await page.getByText(/individual copy/).first().waitFor();
    // More auctions than one search checks: the button goes on from there, and its progress stays beside it.
    await page.evaluate(() => { window.actions.length = 1; });
    const more = page.getByRole("button",{name:/^Check \d+ more$/});
    assert.equal(await more.count(), 0);
    await draw("more");
    await visible("24 more auctions end in the next 10 hours");
    for (const width of [360, 390, 820, 2560]) {
        await page.setViewportSize({width, height:844});
        // The cards settle a moment after the width changes, so measure once they have.
        await page.waitForFunction(([button, card]) => {
            const { top, height } = button.getBoundingClientRect();
            return height >= 44 && top > card.getBoundingClientRect().bottom;
        }, [await more.elementHandle(), await second.elementHandle()], { timeout: 3000 }).catch(() => assert.fail(String(width)));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(width));
    }
    await page.setViewportSize({width:390, height:844});
    assert.equal(await more.innerText(), "Check 16 more");
    await more.tap();
    await draw("adding");
    await visible("5 of 16 checked");
    assert.equal(await cards.count(), 2);
    assert.equal(await more.count(), 0);
    assert.ok((await page.getByRole("status").boundingBox()).y > (await second.boundingBox()).y);
    await draw("adding-failed");
    assert.equal(await cards.count(), 2);
    await page.getByRole("button",{name:"Try again"}).tap();
    assert.deepEqual(await page.evaluate(()=>window.actions), [12,"more","more"]);
    await draw("last");
    await visible("1 more auction ends in the next 10 hours");
    assert.equal(await more.innerText(), "Check 1 more");
    await draw("none-more");
    await more.waitFor();
    await page.evaluate(() => { window.actions.length = 1; });
    await draw("working");
    await page.getByRole("status").waitFor();
    await draw("interrupted");
    await page.getByRole("alert").waitFor();
    assert.equal(await cards.count(), 2);
    await page.getByRole("button",{name:"Try again"}).tap();
    assert.deepEqual(await page.evaluate(()=>window.actions), [12,"retry"]);
    await draw("exhausted");
    await visible("No searches remain.");
    assert.equal(await page.getByRole("button",{name:"Try again"}).count(),0);
    await draw("unpriced");
    await visible("No estimate");
    assert.doesNotMatch(await first.innerText(), /Lightly played|too few/i);
    for (const [cause, label] of [["printing", "Printing not stated"], ["unlinked", "No sales link for this printing"],
        ["lookup-failed", "Sales lookup failed"]]) {
        await draw(cause);
        await visible(label);
        assert.doesNotMatch(await first.innerText(), /\$364|too few/i);
    }
    await draw("passed");
    await visible("Estimated next bid exceeds forecast");
    await draw("stale");
    await page.getByText(/Bids may have changed/).first().waitFor();
    assert.doesNotMatch(await first.innerText(), /\$325\.00/);
    await visible("Free");
    await draw("count-missing");
    await visible("Minimum bid");
    assert.doesNotMatch(await first.innerText(), /unknown|\bbids?\b yet/i);
    await draw("none");
    await page.getByRole("button",{name:"See Buy now copies"}).waitFor();
    await draw("end");
    await first.waitFor();
    await first.waitFor({state:"detached"});
    await page.getByText(/shown here have ended/).waitFor();
    assert.deepEqual(errors,[]);
});

test("while the Sniper is hidden, an auction offers only Open on eBay", async t => {
    const server = await fixtureServer(t);
    const origin = server.resolvedUrls.local[0];
    const browser = await chromium.launch({channel: "chrome"});
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    page.setDefaultTimeout(5000);
    await page.route("**/*", route => {
        const url = route.request().url();
        if (url === origin) return route.fulfill({ contentType: "text/html; charset=utf-8", body: '<meta name="viewport" content="width=device-width, initial-scale=1"><main id="app"></main>' });
        return url.startsWith(origin) && !url.startsWith(origin + "api/") ? route.continue() : route.abort();
    });
    await page.goto(origin);
    await page.evaluate(() => import("/test/auctions/results-fixture.jsx").then(() => null));
    await page.evaluate(() => window.draw("done"));
    await page.getByRole("link", { name: /Open on eBay/ }).first().waitFor();
    assert.equal(await page.getByRole("button", { name: /remind/i }).count(), 0);
    assert.equal(await page.getByText(/snip/i).count(), 0);
    for (const width of [390, 820, 1440, 2560]) {
        await page.setViewportSize({ width, height: 960 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(width));
        if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/auctions-${width}.png` });
    }
});
