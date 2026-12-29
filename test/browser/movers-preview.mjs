import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

const TABS = { phone: ["Find", "Prices", "Grade"], larger: ["Find", "Value", "Flip", "Movers", "Grade"] };
async function openApp(t, { width, movers, touch = width < 1000, hold = false }) {
    const server = await fixtureServer(t, { flip: true });
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: touch, hasTouch: touch, reducedMotion: "reduce" });
    page.setDefaultTimeout(6000);
    const state = { errors: [], lists: [], finds: [], movers, release: () => {} };
    const held = hold ? new Promise(resolve => { state.release = resolve; }) : null;
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
        if (url.pathname === "/api/movers") {
            const query = Object.fromEntries(url.searchParams);
            state.lists.push(query);
            await held;
            if (state.movers === "failed") return route.fulfill({ status: 503, json: { error: "Movers are unavailable right now." } });
            const sign = query.direction === "up" ? 1 : -1;
            const rows = state.movers === "none" || state.movers === "pending" ? [] : Array.from({ length: state.movers === "short" ? 12 : 56 }, (_, i) => ({ ...(query.condition === "all" ? { allConditions: true } : { condition: query.condition }), tcgplayerId: `${query.direction}-${i + 1}`, name: `${sign > 0 ? "Riser" : "Faller"} With A Rather Long Name ${i + 1}`,
                set: "EX Hidden Legends", number: `${i + 1}/101`, printing: "Holofoil", price: 1234.5 - i, previousPrice: 1000, changePct: sign * (60 - i), changeUsd: sign * 234.5, sales7d: 9, sales30d: 30 }));
            return route.fulfill({ json: { status: state.movers === "pending" ? "pending" : "ready", generatedAt: state.movers === "pending" ? null : "2026-12-23T13:10:00Z",
                conditionUnavailable: state.conditionUnavailable, archivedSubset: state.archivedSubset, window: query.window, direction: query.direction, minPrice: 20, rows } });
        }
        if (url.pathname.startsWith("/api/flips")) return route.fulfill({ status: 503, json: { error: "Flips are unavailable right now." } });
        if (url.pathname === "/api/value/scan") return route.fulfill({ status: 503, json: { error: "Scanning is unavailable right now." } });
        if (url.pathname === "/api/value/find") { state.finds.push(route.request().postDataJSON()); return route.fulfill({ json: { input: "card", options: [], target: null, notes: [], truncated: false } }); }
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: true, isAdmin: true, flips: true, searches: null, available: true,
            account: { email: "tester@example.com", name: "Tester", picture: null }, unlimited: true } });
        return route.continue();
    });
    await page.goto(origin + "?view=value");
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { App } = await import("/client/src/App.tsx");
        createRoot(document.getElementById("root")).render(React.createElement(App));
    });
    const tabs = page.getByRole("navigation", { name: "Workspace" });
    await tabs.waitFor();
    return { page, tabs, state, preview: page.getByRole("region", { name: "Biggest movers today" }) };
}

test("on a phone, Movers opens from Check value's start screen and leaves once a card is looked up", async t => {
    const { page, tabs, state, preview } = await openApp(t, { width: 390 });
    const names = () => tabs.getByRole("button").allInnerTexts();
    assert.deepEqual((await names()).map(name => name.trim()), TABS.phone);
    const rows = preview.getByRole("listitem");
    await rows.first().waitFor();
    assert.equal(await rows.count(), 50);
    const source = await preview.getByText("TCGplayer prices weighted by 30-day sales").boundingBox();
    assert.ok(source.y < (await rows.first().boundingBox()).y, "whose prices these are comes before them");
    const name = preview.getByText("Riser With A Rather Long Name 1", { exact: true });
    assert.ok(await name.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth), "a long name shows whole");
    await preview.getByRole("button", { name: "Losers", exact: true }).click();
    await preview.getByText("Faller With A Rather Long Name 1", { exact: true }).waitFor();
    assert.deepEqual([state.lists.at(-1).window, state.lists.at(-1).direction], ["24h", "down"]);

    assert.equal(await rows.count(), 50);
    assert.match(await rows.last().innerText(), /Faller With A Rather Long Name 50/);
    assert.deepEqual(state.lists.map(query => query.limit), ["100", "100"]);
    // See all: the whole list, same side, Prices still lit; Back returns to the start screen on that side.
    await preview.getByRole("button", { name: "See all losers" }).click();
    await page.getByRole("heading", { level: 1, name: /^Biggest losers/ }).waitFor();
    await page.getByRole("list", { name: "Top movers" }).getByRole("listitem").first().waitFor();
    assert.equal(await page.getByRole("list", { name: "Top movers" }).getByRole("listitem").count(), 50);
    assert.match(await tabs.locator('[aria-current="page"]').innerText(), /Prices/);
    await page.goBack();
    await preview.getByText("Faller With A Rather Long Name 1", { exact: true }).waitFor();

    // A row looks up that exact printing; the movers leave; Back brings them back.
    await rows.nth(1).getByRole("button").click();
    await preview.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.querySelector("#value-title")?.closest("section").querySelector("input[type=search], textarea")?.value.includes("Faller"));
    assert.equal(state.finds.length, 1);
    assert.deepEqual(state.finds[0].card, { tcgplayerId: "down-2", printing: "Holofoil" });
    await page.goBack();
    await rows.first().waitFor();

    // After a card that was typed, the Prices tab starts the page over.
    const box = page.locator("input[type=search], textarea").filter({ visible: true }).first();
    await box.fill("Jirachi"); await box.press("Enter");
    await preview.waitFor({ state: "detached" });
    await tabs.getByRole("button", { name: "Prices" }).click();
    await rows.first().waitFor();
    assert.equal(await box.inputValue(), "");
    const depth = () => page.evaluate(() => history.state.depth ?? 0), start = await depth();

    // Back from a scan, still on the page, shows the start screen. Its photo is gone, so Forward has nothing to show and stays there.
    const jpeg = await page.evaluate(() => { const canvas = document.createElement("canvas"); canvas.width = 63; canvas.height = 88; return canvas.toDataURL("image/jpeg").split(",")[1]; });
    await page.locator('input[type="file"]').first().setInputFiles({ name: "card.jpg", mimeType: "image/jpeg", buffer: Buffer.from(jpeg, "base64") });
    await preview.waitFor({ state: "detached" });
    assert.equal(await depth(), start + 1);
    await page.goBack();
    await rows.first().waitFor();
    await page.evaluate(() => history.forward());
    await page.waitForTimeout(300);
    assert.deepEqual([await depth(), await rows.first().isVisible()], [start, true]);

    // Back from a typed card returns to the start screen too, one step however many cards were typed.
    for (const card of ["Jirachi", "Mewtwo"]) { await box.fill(card); await box.press("Enter"); await page.waitForFunction(card => history.state.value === card, card); }
    await preview.waitFor({ state: "detached" });
    assert.equal(await depth(), start + 1);
    // Another page and back looks up the last one again.
    await tabs.getByRole("button", { name: "Find" }).click();
    await page.waitForFunction(() => document.title.endsWith("Find a card"));
    const asked = state.finds.length;
    assert.equal(await page.evaluate(() => window.__pokescoutBack()), true);
    await page.waitForFunction(() => document.querySelector("#value-title")?.closest("section").querySelector("textarea, input[type=search]")?.value === "Mewtwo");
    await page.waitForTimeout(200);
    assert.deepEqual([state.finds.length, state.finds.at(-1).input ?? state.finds.at(-1).text ?? state.finds.at(-1).query], [asked + 1, "Mewtwo"]);
    assert.equal(await page.evaluate(() => window.__pokescoutBack()), true);
    await rows.first().waitFor();
    assert.deepEqual([await box.inputValue(), await depth()], ["", start]);
    await page.goForward();
    await preview.waitFor({ state: "detached" });
    await page.goBack();
    await rows.first().waitFor();
    // The menu has Movers too.
    await page.getByRole("button", { name: /^(open |close )?menu$/i }).click();
    await page.getByRole("button", { name: "Movers", exact: true }).click();
    await page.getByRole("heading", { level: 1, name: /^Biggest losers/ }).waitFor();
    assert.deepEqual(state.errors, []);
});

test("the start screen fits every width: one side at a time, both on a large screen, and Movers keeps its place on the bar there", async t => {
    const { page, tabs, state, preview } = await openApp(t, { width: 360, touch: false });
    for (const width of [360, 390, 640, 641, 820, 1279, 1280, 1440, 1900, 2560]) {
        await page.setViewportSize({ width, height: 900 });
        const both = width >= 1280;
        await page.waitForFunction(count => document.querySelectorAll("[aria-labelledby=movers-preview-title] li").length === count, both ? 100 : 50);
        // The bar redraws a moment after the resize.
        await tabs.getByRole("button", { name: "Movers" }).waitFor({ state: width <= 640 ? "detached" : "visible" });
        assert.equal(await preview.getByRole("group", { name: "Direction" }).count(), both ? 0 : 1);
        const fit = await page.evaluate(() => ({ sideways: document.documentElement.scrollWidth - innerWidth,
            small: [...document.querySelectorAll("[aria-labelledby=movers-preview-title] button")].filter(button => button.getBoundingClientRect().height < 43.5).length,
            cut: [...document.querySelectorAll("[aria-labelledby=movers-preview-title] li > button")].filter(row => row.scrollWidth > row.clientWidth + 1).length }));
        assert.deepEqual(fit, { sideways: 0, small: 0, cut: 0 }, `at ${width}`);
        if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: `output/movers-preview-${width}.png` });
    }
    await preview.getByRole("button", { name: "See all losers" }).click();
    await tabs.locator('[aria-current="page"]', { hasText: "Movers" }).waitFor();
    await page.getByRole("heading", { level: 1, name: "Biggest losers" }).filter({ visible: true }).waitFor();
    assert.deepEqual(state.errors, []);
});

test("a slow, failed or empty list says so and keeps See all", async t => {
    const { page, state, preview } = await openApp(t, { width: 390, movers: "failed", hold: true });
    const loading = preview.getByRole("status");
    await loading.waitFor();
    const { height: waiting, width: listWidth } = await loading.boundingBox();
    assert.equal(await loading.locator("span").count(), 5);
    state.release();
    await preview.getByText("Movers didn't load.", { exact: false }).waitFor();
    state.movers = "short";
    // Capture the first layout, before a transition from the error panel can settle.
    await preview.evaluate(el => {
        const observer = new MutationObserver(() => {
            const list = el.querySelector("ol");
            if (!list) return;
            observer.disconnect();
            window.firstListWidth = list.getBoundingClientRect().width;
        });
        observer.observe(el, { childList: true, subtree: true });
    });
    await preview.getByRole("button", { name: "Try again" }).click();
    await preview.getByRole("listitem").first().waitFor();
    assert.equal(await preview.getByRole("listitem").count(), 12);
    await page.evaluate(() => document.fonts.ready);
    const firstFive = await preview.getByRole("listitem").evaluateAll(rows =>
        rows[4].getBoundingClientRect().bottom - rows[0].getBoundingClientRect().top);
    assert.equal(await page.evaluate(() => window.firstListWidth), listWidth, "retry rows start at full width");
    assert.ok(Math.abs(firstFive - waiting) <= 8, `first five rows fit the loading preview: ${waiting}px waiting, ${firstFive}px loaded`);
    state.movers = "none";
    await preview.getByRole("button", { name: "Losers", exact: true }).click();
    await preview.getByText("No card fell enough today to make the list.").waitFor();
    state.movers = "pending";
    await preview.getByRole("button", { name: "Gainers", exact: true }).click();
    await preview.getByText("The first list appears after the next daily price update.").waitFor();
    assert.equal(await preview.getByRole("button", { name: "See all gainers" }).count(), 1);
    assert.deepEqual(state.errors, []);
    await page.close();
});

test("Movers keeps its place, and Flip its unsearched words, while another page is open", async t => {
    const { page, tabs, state } = await openApp(t, { width: 390, movers: "ready" });
    await page.setViewportSize({ width: 390, height: 420 });
    // Flip is in the menu on a phone.
    const go = async (tab, title) => {
        if (tab === "Flip") await page.getByRole("button", { name: "Open menu" }).click();
        await (tab === "Flip" ? page.getByRole("navigation", { name: "Menu" }) : tabs).getByRole("button", { name: tab, exact: true }).click();
        await page.waitForFunction(title => document.title.endsWith(title), title);
    };
    await page.getByRole("button", { name: /^See all/ }).click();
    const last = page.locator('[data-card^="up-12"], [data-card^="down-12"]');
    await last.waitFor();
    // Let the browser deliver the scroll event before navigating away.
    const top = await page.evaluate(async () => {
        await document.fonts.ready;
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return window.scrollY;
    });
    assert.ok(top > 500);
    await go("Find", "Find a card");
    await page.goBack();
    await last.waitFor();
    await page.waitForFunction(top => Math.abs(window.scrollY - top) < 2, top);

    await go("Flip", "Flip a card");
    const box = page.getByLabel("Set or card name");
    // The bar is away while someone types.
    await box.fill("gym heroes"); await box.blur();
    await go("Find", "Find a card");
    await go("Flip", "Flip a card");
    assert.equal(await box.inputValue(), "gym heroes");
    await box.fill(""); await box.blur();
    await go("Find", "Find a card");
    await go("Flip", "Flip a card");
    assert.equal(await box.inputValue(), "");
    assert.deepEqual(state.errors, []);
});

test("a partial archive never claims full coverage or promises a missing condition", async t => {
    const { page, preview, state } = await openApp(t, { width: 390, movers: "short" });
    await preview.getByRole("listitem").first().waitFor();
    state.archivedSubset = true;
    await preview.getByRole("combobox", { name: "Mover condition" }).selectOption("LP");
    await preview.getByText("Limited to previously ranked printings.").waitFor();
    await preview.getByRole("button", { name: "See all gainers" }).tap();
    await page.getByRole("list", { name: "Top movers" }).waitFor();
    assert.equal(await page.getByText(/That's all 12 cards/).count(), 0);
    state.archivedSubset = false;
    state.movers = "pending";
    state.conditionUnavailable = true;
    await page.getByRole("combobox", { name: "Mover condition" }).selectOption("HP");
    await page.getByText("No saved comparison for this condition and period.").waitFor();
    assert.equal(await page.getByRole("list", { name: "Top movers" }).count(), 0);
    assert.deepEqual(state.finds, []);
});

test("mobile Movers clears the previous update time when a new condition fails", async t => {
    const { preview, state } = await openApp(t, { width: 390 });
    const picker = preview.getByRole("combobox", { name: "Mover condition" });
    const rows = preview.getByRole("listitem");
    const stamp = preview.getByText(/Since .+ Updated /);
    await stamp.waitFor();
    assert.equal(await picker.inputValue(), "all");
    assert.equal(await rows.count(), 50);

    state.movers = "failed";
    await picker.press("ArrowDown");
    await preview.getByRole("alert").waitFor();
    assert.equal(await picker.inputValue(), "NM");
    assert.equal(state.lists.at(-1).condition, "NM");
    assert.equal(await rows.count(), 0);
    const stale = await stamp.count();

    state.movers = "short";
    await preview.getByRole("button", { name: "Try again" }).tap();
    await rows.first().waitFor();
    await stamp.waitFor();
    assert.equal(await rows.count(), 12);
    assert.equal(state.lists.at(-1).condition, "NM");
    assert.deepEqual(state.finds, []);
    assert.deepEqual(state.errors, []);
    assert.equal(stale, 0, "a failed NM list must not display the All conditions timestamp");
});

test("the selected condition follows the preview into See all", async t => {
    const { page, preview, state } = await openApp(t, { width: 390 });
    await preview.getByRole("listitem").first().waitFor();
    const picker = preview.getByRole("combobox", { name: "Mover condition" });
    assert.equal(await picker.inputValue(), "all");
    assert.equal(state.lists.at(-1).condition, "all");
    await picker.focus();
    await picker.press("ArrowDown");
    await preview.getByRole("listitem").first().waitFor();
    assert.equal(await picker.inputValue(), "NM");
    assert.equal(state.lists.at(-1).condition, "NM");
    assert.ok(await picker.evaluate(el => el === document.activeElement));
    for (const code of ["HP", "DMG", "LP", "MP"]) {
        await picker.selectOption(code);
        await preview.getByRole("listitem").first().waitFor();
        assert.equal(state.lists.at(-1).condition, code);
        assert.equal(await preview.getByRole("listitem").count(), 50);
    }
    // The longest option stays visible and reachable at every breakpoint.
    for (const width of [320, 390, 820, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForFunction(n => document.querySelectorAll("[aria-labelledby=movers-preview-title] li").length === n, width >= 1280 ? 100 : 50);
        await picker.scrollIntoViewIfNeeded();
        assert.equal(await picker.count(), 1);
        assert.ok(await picker.evaluate(el => {
            const r = el.getBoundingClientRect();
            return r.height >= 44 && r.left >= 0 && r.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1 &&
                document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
        }), "condition picker fits at " + width);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: "output/mixed-" + width + ".png" });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const rows = preview.getByRole("listitem");
    await page.waitForFunction(() => document.querySelectorAll("[aria-labelledby=movers-preview-title] li").length === 50);
    await rows.nth(5).evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    const before = await page.evaluate(() => scrollY);
    const touch = await page.context().newCDPSession(page);
    for (const [type, y] of [["touchStart", 450], ["touchMove", 410], ["touchMove", 310], ["touchEnd", null]]) {
        await touch.send("Input.dispatchTouchEvent", { type, touchPoints: y ? [{ x: 180, y }] : [] });
    }
    await page.waitForFunction(top => scrollY > top, before);
    assert.equal(state.finds.length, 0, "scrolling a row never opens Prices");
    assert.equal(await picker.inputValue(), "MP");
    await preview.getByRole("button", { name: "See all gainers" }).tap();
    await page.getByRole("list", { name: "Top movers" }).waitFor();
    assert.equal(state.lists.at(-1).condition, "MP");
    assert.equal(await page.getByRole("combobox", { name: "Mover condition" }).inputValue(), "MP");
    await page.getByRole("combobox", { name: "Mover condition" }).selectOption("all");
    await page.getByRole("list", { name: "Top movers" }).waitFor();
    assert.equal(state.lists.at(-1).condition, "all");
});

test("Prices stays in a four-button phone bar and opens lookup without starting the camera", async t => {
    const { page, tabs, preview, state } = await openApp(t, { width: 390 });
    const bar = tabs.locator("..");
    const prices = tabs.getByRole("button", { name: "Prices", exact: true });
    const shot = async name => {
        assert.ok(await prices.evaluate(button => [...button.querySelectorAll("path, rect")].every(part =>
            getComputedStyle(part).stroke === getComputedStyle(button).color)), "the scan frame and line inherit the tab color");
        if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: process.env.POKESCOUT_SHOTS + "/" + name + ".png", clip: await bar.boundingBox() });
    };
    await preview.getByRole("listitem").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const buttons = bar.getByRole("button");
        assert.deepEqual(await buttons.allInnerTexts(), ["Find", "Prices", "Grade", "Menu"]);
        assert.ok(await buttons.evaluateAll(items => items.every(el => el.offsetWidth >= 44 && el.offsetHeight >= 44 && el.scrollWidth <= el.clientWidth)));
    }
    await shot("prices-selected");
    if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: process.env.POKESCOUT_SHOTS + "/prices-phone.png" });
    await tabs.getByRole("button", { name: "Find" }).tap();
    await page.locator('[data-section="search"][aria-label="Workspace"]').waitFor();
    await shot("prices-idle");
    await prices.focus();
    await prices.press("Enter");
    await preview.waitFor();
    assert.equal(await prices.getAttribute("aria-current"), "page");
    assert.equal(await page.getByRole("dialog", { name: "Scan a card" }).count(), 0);
    assert.deepEqual(state.errors, []);
});
