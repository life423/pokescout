import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// Flip a card, on its sample prices: search, open a card and come back, try a price, change the goals,
// and every state fits the phone, tablet, laptop and large screens.
test("Flip a card searches, opens cards, tries prices, keeps goals and fits every width", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(7000);
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main style="max-width:1880px;margin:auto;padding:16px"></main>' });
        if (url.pathname.startsWith("/favorites/")) return route.continue({ url: new URL("/client/public" + url.pathname, origin).href });
        return route.continue();
    });
    const open = async (search = "", failing = false) => {
        await page.goto(origin + search);
        await page.evaluate(async failing => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { FlipPage } = await import("/client/src/components/flips/FlipPage.tsx");
            const { sampleMarket } = await import("/client/src/components/flips/sample.ts");
            window.fail = failing;
            window.loads = [];
            const load = (query, _signal, options) => { window.loads.push({ query, ...options }); return window.fail ? Promise.reject(new Error("offline")) : sampleMarket(query, options); };
            createRoot(document.querySelector("main")).render(React.createElement(FlipPage, { load }));
        }, failing);
        await page.locator("h1").waitFor();
    };
    const heading = text => page.getByRole("heading", { level: 1, name: text }).waitFor();

    // The start page lists what the watch found; a card opens and Back returns to the start.
    await open();
    const fresh = page.getByRole("region", { name: "New flips" });
    await fresh.getByText("Watching 110 fast-selling cards for new listings. Last checked 12 minutes ago.").waitFor();
    await fresh.getByText("Listed 25 minutes ago").waitFor();
    await fresh.locator('button[data-card="me6-117"]').click();
    await heading("Kecleon");
    assert.match(page.url(), /q=New\+listings&card=me6-117/);
    await page.getByRole("button", { name: "All flips" }).click();
    await fresh.waitFor();

    // On a laptop start screen the tall Fees popover stays inside the viewport instead of clipping off the bottom.
    await page.setViewportSize({ width: 1280, height: 850 });
    await open();
    await page.getByRole("group", { name: "What counts as a flip" }).getByRole("button", { name: "Fees" }).click();
    const feesPanel = page.getByRole("group", { name: "Taxes, fees and postage" });
    await feesPanel.waitFor();
    const feesBox = await feesPanel.boundingBox();
    assert.ok(feesBox && feesBox.y >= 0 && feesBox.y + feesBox.height <= 850, `Fees popover clipped: ${JSON.stringify(feesBox)}`);
    await feesPanel.getByLabel("Promoted listing").scrollIntoViewIfNeeded();
    assert.equal(await feesPanel.getByLabel("Promoted listing").isVisible(), true);
    await page.keyboard.press("Escape");
    await feesPanel.waitFor({ state: "detached" });
    await page.setViewportSize({ width: 1440, height: 900 });

    // No card in mind: start from what sells fastest, then check the next batch.
    await open();
    await page.getByRole("button", { name: "Check fast-selling cards", exact: true }).click();
    await page.getByRole("heading", { level: 1, name: /popular cards/ }).waitFor();
    await page.getByRole("button", { name: "Check more fast-selling cards" }).click();
    await page.waitForURL(/q=Popular\+cards\+2/);

    await open();
    // An empty box says what it needs, until something is typed.
    const needed = page.getByText("Type a set or a card first.");
    await page.getByRole("button", { name: "Find flips" }).click({ force: true });
    await needed.waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("name")), "flip-search");
    await page.getByLabel("Set or card name").fill("Delta Reign");
    assert.equal(await needed.count(), 0);
    await page.getByRole("button", { name: "Find flips" }).click();
    await heading("7 flips in Delta Reign");
    await page.getByText("Sample prices.").waitFor();
    assert.match(page.url(), /view=flip&q=Delta\+Reign/);

    // Sorting reorders the whole list, best flip included.
    await page.getByRole("button", { name: "Best return" }).click();
    await page.getByRole("region", { name: "Best flip" }).getByRole("heading", { name: "Groudon" }).waitFor();

    // A row opens its card, and Back returns to the list with that row focused.
    await page.locator('button[data-card="me6-117"]').click();
    await heading("Kecleon");
    assert.match(page.url(), /card=me6-117/);
    const field = page.getByLabel("If you pay, with shipping");
    assert.equal(await field.inputValue(), "$51.50");
    await page.getByRole("button", { name: /^No profit/ }).click();
    await page.getByText(/under your goals/).waitFor();
    await field.fill("90");
    await page.getByText("You lose").first().waitFor();
    await field.fill("lots");
    await page.getByText("Enter a price like 57.50.").waitFor();
    await field.blur();
    assert.equal(await field.inputValue(), "$90");
    await page.getByRole("slider").press("Home");
    await page.getByText("You make").first().waitFor();
    await page.goBack();
    await heading("7 flips in Delta Reign");
    await page.waitForFunction(() => document.activeElement?.getAttribute("data-card") === "me6-117");

    // Goals open under their own words and count as they're made: a bad amount changes nothing, a good one lasts through a refresh.
    const goals = page.getByRole("group", { name: "What counts as a flip" });
    const loads = () => page.evaluate(() => window.loads.length);
    const before = await loads();
    await goals.getByRole("button", { name: "Make $20+" }).click();
    const profit = page.getByLabel("Make at least, another amount");
    await profit.fill("a lot");
    assert.equal(await profit.getAttribute("aria-invalid"), "true");
    await page.getByText("Enter an amount like $20.").waitFor();
    await heading("7 flips in Delta Reign");
    await profit.fill("$30");
    await heading("3 flips in Delta Reign");
    await page.keyboard.press("Escape");
    await profit.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.textContent === "Make $30+");
    // Fees say what's wrong until it's corrected, count the last good value meanwhile, and can be put back to the usual ones.
    await goals.getByRole("button", { name: "Fees" }).click();
    const fee = page.getByLabel("eBay fee");
    await fee.fill("a lot");
    await page.getByText("Enter a percent from 0 to 99").waitFor();
    await fee.blur();
    assert.deepEqual([await fee.inputValue(), await fee.getAttribute("aria-invalid")], ["a lot", "true"]);
    await heading("3 flips in Delta Reign");
    await fee.fill("50%");
    await heading("No flips in Delta Reign today");
    await page.getByRole("button", { name: "Use the usual costs" }).click();
    await heading("3 flips in Delta Reign");
    await page.locator("h1").click();
    await fee.waitFor({ state: "detached" });
    // Conditions: several at once, slabs always stay, and all four are the same as any.
    await goals.getByRole("button", { name: "Lightly Played" }).click();
    await heading("2 flips in Delta Reign");
    assert.equal(await loads(), before, "no choice searches again");
    await open("?view=flip&q=Delta+Reign");
    await heading("2 flips in Delta Reign");
    assert.deepEqual(await page.evaluate(() => window.loads[0].conditions), ["LP"]);
    for (const name of ["Near Mint", "Moderately Played", "Heavily Played"]) await goals.getByRole("button", { name }).click();
    assert.equal(await goals.getByRole("button", { name: /^Any/ }).getAttribute("aria-pressed"), "true");
    await goals.getByRole("button", { name: "Heavily Played" }).click();
    await goals.getByRole("button", { name: /^Any/ }).click();

    // On a phone the same choices are in a sheet: only Apply changes anything, and the app's Back, Escape or a pull down closes it.
    await page.setViewportSize({ width: 390, height: 844 });
    const pill = page.getByRole("button", { name: /^Change what counts as a flip/ }), sheet = page.getByRole("dialog", { name: "What counts as a flip" });
    assert.equal(await pill.textContent(), "$30+20%+3 moAny");
    const closings = {
        back: () => page.evaluate(() => window.__pokescoutBack()), escape: () => page.keyboard.press("Escape"),
        pull: async () => { const box = await sheet.getByRole("heading").boundingBox(); await page.mouse.move(box.x + 20, box.y + 8); await page.mouse.down(); await page.mouse.move(box.x + 20, box.y + 160, { steps: 4 }); await page.mouse.up(); },
    };
    for (const close of Object.values(closings)) {
        await pill.click();
        await sheet.getByRole("button", { name: "$50+" }).click();
        await close();
        await sheet.waitFor({ state: "detached" });
        await heading("3 flips in Delta Reign");
        assert.match(page.url(), /q=Delta\+Reign$/);
    }
    await pill.click();
    await sheet.getByRole("button", { name: "$20+" }).click();
    await sheet.getByRole("button", { name: "Near Mint" }).click();
    await sheet.getByText("Taxes, fees and postage").click();
    await sheet.getByLabel("Send a raw card").fill("$7");
    await sheet.getByRole("button", { name: "Apply" }).click();
    await sheet.waitFor({ state: "detached" });
    assert.equal(await pill.textContent(), "$20+20%+3 moNM");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("pokescout:flip-settings")).costs.shipOutCents.raw), 700);
    // A card's own page leads to the costs too, already open.
    await page.locator('button[data-card="me6-117"]').click();
    await page.getByRole("button", { name: "Change your costs" }).click();
    await sheet.getByRole("button", { name: "Use the usual costs" }).click();
    await sheet.getByRole("button", { name: "Near Mint" }).click();
    await sheet.getByRole("button", { name: "Apply" }).click();
    await page.goBack();
    await page.setViewportSize({ width: 1440, height: 900 });
    await heading("7 flips in Delta Reign");

    // One match goes straight to the card; a failed load can be tried again.
    await page.getByLabel("Set or card name").fill("kecleon");
    await page.getByLabel("Set or card name").press("Enter");
    await heading("Kecleon");
    await open("?view=flip&q=Delta+Reign", true);
    await heading("Flips didn't load");
    await page.evaluate(() => { window.fail = false; });
    await page.getByRole("button", { name: "Try again" }).click();
    await heading("7 flips in Delta Reign");

    // A search that hasn't priced every card says so, keeps its flips when a round fails, and prices the rest on request.
    await open("?view=flip&q=30th+Celebration");
    await page.getByText("3 of 4 cards priced, likeliest flips first.").waitFor();
    const more = page.getByRole("button", { name: "Price 1 more card" });
    await page.evaluate(() => { window.fail = true; });
    await more.click();
    await page.getByText("That didn't finish. Try again in a minute.").waitFor();
    await heading(/flips in/);
    await page.evaluate(() => { window.fail = false; });
    await more.click();
    await more.waitFor({ state: "detached" });
    assert.equal(await page.getByText("cards priced").count(), 0);
    // Only asking to search again, by the link or the same words, reads eBay afresh.
    await page.getByRole("button", { name: "Search again" }).click();
    await more.waitFor();
    await page.getByRole("button", { name: "Find flips" }).click();
    await page.waitForFunction(() => window.loads.length === 5);
    assert.deepEqual(await page.evaluate(() => window.loads.map(({ fresh = false, more = false }) => fresh ? "fresh" : more ? "more" : "saved")), ["saved", "more", "more", "fresh", "fresh"]);
    await open("?view=flip&q=McDonald's+Collection+2026");
    await heading(/so far$/);
    // An empty search leads to no card or listing that would lose money. Its own cards come first, then fast-selling ones until one is a flip.
    assert.equal(await page.locator('main a[href*="ebay"], main button[data-card]').count(), 0);
    await page.evaluate(() => { window.fail = true; });
    await page.getByRole("button", { name: "Check fast-selling cards" }).click();
    await page.getByText("That didn't finish. Try again in a minute.").waitFor();
    await page.evaluate(() => { window.fail = false; });
    await page.getByRole("button", { name: "Keep looking" }).click();
    await heading(/flips in popular cards/);
    assert.match(page.url(), /q=Popular\+cards$/);
    await page.goBack();
    await heading(/so far$/);
    // Opened straight from its address, a card with no flip says so without linking to its copies.
    await open("?view=flip&q=McDonald's+Collection+2026&card=mcd26-4");
    await page.getByRole("heading", { name: "No copy worth buying right now" }).waitFor();
    assert.equal(await page.locator('main a[href*="ebay"]').count(), 0);

    for (const search of ["", "?view=flip&q=Delta+Reign", "?view=flip&q=Delta+Reign&card=me6-141", "?view=flip&q=30th+Celebration", "?view=flip&q=McDonald's+Collection+2026", "?view=flip&q=kecleon", "?view=flip&q=McDonald's+Collection+2026&card=mcd26-9", "?view=flip&q=zzz"]) {
        await open(search);
        // One filled button at a time: the page's next step, or Find flips once something new is typed.
        const filled = () => page.evaluate(() => {
            const main = document.querySelector("main"), probe = main.appendChild(document.createElement("i"));
            probe.style.background = "var(--primary)";
            const color = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return [...main.querySelectorAll("button, a")].filter(element => element.getClientRects().length && getComputedStyle(element).backgroundColor === color).map(element => element.textContent);
        });
        await page.waitForTimeout(150);
        assert.ok((await filled()).length <= 1, `${search || "start"}: ${await filled()}`);
        const box = page.getByLabel("Set or card name");
        if (search && await box.count()) {
            const before = await box.inputValue();
            await box.fill("mew");
            // The color fades in, slower on a busy computer.
            for (let tries = 0; tries < 20 && (await filled()).length !== 1; tries++) await page.waitForTimeout(50);
            assert.deepEqual(await filled(), ["Find flips"], search);
            await box.fill(before);
        }
        for (const width of [360, 390, 820, 1024, 1440, 2560]) {
            await page.setViewportSize({ width, height: 900 });
            // A resize reaches the page before its media queries do, later still on a busy computer, so a cut has a second to settle.
            await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
            const cutOff = () => page.evaluate(() => {
                const outside = [...document.querySelectorAll("main :is(p, b, span, h1, h2, h3, h4, dt, dd, button, a, input)")].filter(element => {
                    const box = element.getBoundingClientRect();
                    return box.width && !element.closest("[inert], [aria-hidden=true]") && (box.right > innerWidth + 1 || box.left < -1 || element.tagName !== "INPUT" && element.scrollWidth > element.clientWidth + 2 && element.clientWidth > 0 && getComputedStyle(element).display !== "inline");
                });
                return outside.map(element => `${element.textContent.slice(0, 40)} (${element.parentElement.textContent.slice(0, 60)}) ${Math.round(element.getBoundingClientRect().right)}`).concat(document.documentElement.scrollWidth > innerWidth ? ["page scrolls sideways"] : []);
            });
            let cut = await cutOff();
            for (let look = 0; cut.length && look < 10; look++) { await page.waitForTimeout(100); cut = await cutOff(); }
            assert.deepEqual(cut, [], `${search || "start"} at ${width}`);
        }
    }
    assert.deepEqual(errors, []);

    // A guess at the sales that state no condition is said out loud, and leaves the counted sales alone.
    await open("?view=flip&q=Delta+Reign&card=me6-141");
    await page.getByText("The wait also counts about 12 more sales with no condition in the title.").waitFor();
    await page.getByText("9 eBay sales in 30 days").waitFor();

    // The page's own loader: real answers carry no sample label, and samples show only while the server has searches off.
    let answer = { status: 200, json: { label: "Test Set", partial: true, cards: [] } };
    await page.route("**/api/flips/search", route => route.fulfill(answer));
    const live = async () => {
        await page.goto(origin + "?view=flip&q=Delta+Reign");
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { FlipPage } = await import("/client/src/components/flips/FlipPage.tsx");
            createRoot(document.querySelector("main")).render(React.createElement(FlipPage));
        });
    };
    await live();
    await page.getByText("Some cards are missing.").waitFor();
    assert.equal(await page.getByText("Sample prices.").count(), 0);
    answer = { status: 404, json: { error: "Flip searches are off.", code: "FLIPS_OFF" } };
    await live();
    await page.getByText("Sample prices.").waitFor();
    answer = { status: 502, json: { error: "down" } };
    await live();
    await heading("Flips didn't load");
    // A streamed answer: steps first, then the market. An error line, or a stream that ends early, is a failed load.
    const streamed = events => ({ status: 200, contentType: "application/x-ndjson", body: events.map(event => JSON.stringify(event) + "\n").join("") });
    answer = streamed([{ id: "a" }, { market: { label: "Test Set", partial: true, cards: [] } }]);
    await live();
    await page.getByText("Some cards are missing.").waitFor();
    for (const events of [[{ id: "a" }, { error: "down" }], [{ id: "a" }]]) {
        answer = streamed(events);
        await live();
        await heading("Flips didn't load");
    }
});

test("a flip search shows its progress, lands flips as they pass, and can be stopped and carried on", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0], page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(7000);
    await page.route("**/*", route => new URL(route.request().url()).pathname === "/" ? route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main style="max-width:1880px;margin:auto;padding:16px"></main>' }) : route.continue());
    const open = async () => {
        await page.goto(origin + "?view=flip&q=Delta+Reign");
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { FlipPage } = await import("/client/src/components/flips/FlipPage.tsx");
            const { sampleMarket } = await import("/client/src/components/flips/sample.ts");
            const market = { ...await sampleMarket("Delta Reign"), checked: 22 }, base = { stage: "listings", cards: 0, read: 0, listings: 0, toPrice: 8, priced: 0, underLimit: 0, toCheck: 0, checked: 0, now: null, flips: [] };
            window.runs = [];
            window.step = change => window.runs.at(-1).options.onProgress({ ...base, ...change, flips: market.cards.slice(0, change.flips ?? 0) });
            window.end = (flips, rest = {}) => window.runs.at(-1).resolve({ ...market, ...rest, cards: market.cards.slice(0, flips) });
            const load = (query, signal, options) => new Promise((resolve, reject) => { window.runs.push({ query, options, resolve, reject }); });
            createRoot(document.querySelector("main")).render(React.createElement(FlipPage, { load }));
        });
    };
    const bar = page.getByRole("region", { name: "Search progress" }), says = text => bar.getByText(text, { exact: true }).waitFor(), step = change => page.evaluate(next => window.step(next), change);
    const button = name => page.getByRole("button", { name, exact: true }), rows = page.locator("main button[data-card]"), coverage = { priced: 8, cards: 12, next: 4, uncheckedCopies: 1 };

    await open();
    await says("Finding the cards");
    // The search in the box is under way, so asking for it again does nothing.
    await button("Find flips").click({ force: true });
    await page.getByLabel("Set or card name").press("Enter");
    assert.equal(await page.evaluate(() => window.runs.length), 1);
    await step({ cards: 22, read: 12, listings: 1742 });
    await says("Reading what's for sale on eBay");
    await says("1,742 listings");
    await says("12 of 22 cards");
    // Nothing is priced for the first half minute, so the bar says what it's waiting for.
    await step({ stage: "prices", cards: 22, priced: 0 });
    await says("Reading past sales of the likeliest cards");
    await says("Can take 30 seconds");
    await step({ stage: "prices", cards: 22, priced: 3 });
    await says("3 of 8 priced");
    await step({ stage: "photos", cards: 22, underLimit: 3, toCheck: 3, checked: 1, flips: 1 });
    await says("1 checked, 2 left");
    assert.equal(await rows.count(), 1);
    assert.equal(await page.getByText("Best flip").count(), 0, "no best one until everything is checked");
    // A flip opens while the search goes on, and Back returns to it.
    await rows.first().click();
    await page.getByRole("heading", { level: 1, name: "Raikou ex" }).waitFor();
    await step({ stage: "photos", cards: 22, underLimit: 3, toCheck: 3, checked: 2, flips: 2 });
    await says("2 checked, 1 left");
    await page.goBack();
    await page.waitForFunction(() => document.querySelectorAll("main button[data-card]").length === 2);

    // Stop keeps what landed, in place; a failed round can be tried again; the rest lands above the finish.
    await button("Stop").click();
    await says("Stopping");
    assert.equal(await page.evaluate(() => window.runs[0].options.stop.aborted), true);
    await page.evaluate(coverage => window.end(2, { coverage, partial: true }), coverage);
    await says("2 flips kept");
    assert.deepEqual([await rows.count(), await page.getByText("Some cards are missing.").count(), await page.getByText("Best flip").count()], [2, 0, 0]);
    await button("Keep checking").click();
    assert.equal(await page.evaluate(() => window.runs[1].options.more), true);
    assert.equal(await rows.count(), 2, "kept flips stay while it carries on");
    await page.evaluate(() => window.runs[1].reject(new Error("offline")));
    await says("That didn't finish");
    await button("Try again").click();
    await step({ stage: "photos", cards: 22, underLimit: 1, toCheck: 1, checked: 1, flips: 3 });
    await page.waitForFunction(() => document.querySelectorAll("main button[data-card]").length === 3);

    // The finished page waits while someone is moving about, then the bar becomes one line.
    await page.evaluate(() => window.end(3));
    for (let move = 0; move < 12; move++) { await page.mouse.move(300 + move, 400); await page.waitForTimeout(120); }
    assert.equal(await bar.count(), 1);
    await page.getByRole("heading", { level: 1, name: "3 flips in Delta Reign" }).waitFor();
    await page.getByText(/^22 checked/).waitFor();
    assert.equal(await bar.count(), 0);
    await page.getByRole("region", { name: "Best flip" }).waitFor();

    // Stopped before anything was read, there is nothing to carry on from, so it starts again.
    await open();
    await button("Stop").click();
    await page.evaluate(() => window.runs[0].reject(new Error("stopped")));
    await says("No flips yet");
    await button("Keep checking").click();
    await says("Finding the cards");
    assert.equal(await page.evaluate(() => window.runs[1].options.more ?? false), false);
});

test("on a phone, a cost to correct and its message stay clear of the keyboard and the Apply row", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(7000);
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        return url.pathname === "/" ? route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main style="padding:16px"></main>' }) : route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { FlipPage } = await import("/client/src/components/flips/FlipPage.tsx");
        const { sampleMarket } = await import("/client/src/components/flips/sample.ts");
        const { watchKeyboard } = await import("/client/src/keyboard.ts");
        watchKeyboard();
        createRoot(document.querySelector("main")).render(React.createElement(FlipPage, { load: (query, _signal, options) => sampleMarket(query, options) }));
    });
    await page.getByRole("button", { name: /Change what counts as a flip/ }).tap();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Taxes, fees and postage").tap();
    for (const label of ["Sales tax", "Promoted listing"]) {
        const box = dialog.getByRole("textbox", { name: new RegExp(`^${label}`) }), kept = await box.inputValue();
        await box.tap();
        await box.press("ControlOrMeta+a");
        await box.pressSequentially("520");
        const problem = dialog.getByText("Enter a percent from 0 to 99");
        await problem.waitFor();
        for (const height of [915, 520]) {
            await page.setViewportSize({ width: 412, height });
            await page.waitForTimeout(700);
            for (const target of [problem, box]) assert.ok(await target.evaluate(el => {
                const at = el.getBoundingClientRect(), seen = document.elementFromPoint(at.left + 6, at.bottom - 4);
                return at.top >= 0 && at.bottom <= innerHeight && (seen === el || el.contains(seen));
            }), `${label} at ${height}`);
        }
        await page.setViewportSize({ width: 412, height: 915 });
        // Apply waits for the correction, and the 52 typed on the way to 520 never counted.
        await dialog.getByRole("button", { name: "Apply" }).tap();
        assert.deepEqual([await box.inputValue(), await box.evaluate(el => el === document.activeElement)], ["520", true]);
        await box.fill("");
        await box.blur();
        assert.equal(await box.inputValue(), kept);
    }
    await dialog.getByRole("button", { name: "Apply" }).tap();
    await dialog.waitFor({ state: "detached" });
});
