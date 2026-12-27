import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// A phone held sideways is wide and very low, and its keyboard leaves about a third of that.
const WIDE = { width: 997, height: 448 }, TYPING = { width: 997, height: 160 };

async function open(t, render, options = {}) {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0], page = await browser.newPage({ viewport: WIDE, isMobile: true, hasTouch: true, serviceWorkers: "block", ...options });
    page.setDefaultTimeout(6000);
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
        if (url.pathname === "/api/card-search/suggest") return route.fulfill({ json: { partial: false, suggestions: ["Charizard", "Charmander", "Charmeleon", "Charjabug", "Charcadet", "Chansey"]
            .map(name => ({ kind: "card", value: `${name} Base Set`, name, detail: "Base Set", images: [] })) } });
        if (url.pathname.includes("/photos/")) return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920"><rect width="1080" height="1920" fill="teal"/></svg>' });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: false, searches: null, account: null, available: true, costUsd: 0, entries: [] } });
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(render);
    return page;
}
const showApp = async () => {
    const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
    const { App } = await import("/client/src/App.tsx");
    const { watchKeyboard } = await import("/client/src/keyboard.ts");
    createRoot(document.getElementById("root")).render(React.createElement(App));
    watchKeyboard();
};

test("a saved grade's photo is shown whole, clear of its buttons, on a phone held sideways or upright", async t => {
    const page = await open(t, async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { SavedPhotos } = await import("/client/src/components/grade/SavedPhotos.tsx");
        createRoot(document.getElementById("root")).render(React.createElement(SavedPhotos, { id: "one", photos: ["front", "back"], thumbnail: null, title: "Wartortle" }));
    });
    await page.getByRole("button", { name: "See 2 photos" }).click();
    const photo = page.getByRole("dialog").getByRole("img");
    for (const size of [WIDE, { width: 448, height: 997 }, { width: 448, height: 600 }]) {
        await page.setViewportSize(size);
        await photo.evaluate(image => image.decode());
        const box = await photo.boundingBox(), top = await page.getByRole("button", { name: "Close" }).boundingBox(), foot = await page.getByRole("button", { name: "Front" }).boundingBox();
        assert.ok(box.y >= top.y + top.height && box.y + box.height <= foot.y, `${size.width} x ${size.height}: ${JSON.stringify({ box, top, foot })}`);
        assert.ok(box.height > size.height * .5, "it uses the room there is");
    }
    await page.getByRole("button", { name: "Zoom in" }).click();
    assert.ok((await photo.boundingBox()).width > 448 * 2, "zooming in still makes it larger");
});

test("card suggestions can be read while typing on a phone held sideways", async t => {
    const page = await open(t, showApp);
    for (const [tab, box] of [["Value", "form[role=search] textarea"], ["Find", "#card-name"]]) {
        await page.setViewportSize(WIDE);
        await page.getByRole("navigation", { name: "Workspace" }).getByRole("button", { name: tab }).click();
        const field = page.locator(box).first();
        await field.focus();
        await page.setViewportSize(TYPING);
        await field.pressSequentially("char", { delay: 60 });
        const first = page.getByRole("option").filter({ visible: true }).first();
        await first.waitFor();
        await page.waitForTimeout(700);
        const { room, list, name } = await first.evaluate(option => {
            const list = option.closest("[role=listbox]").getBoundingClientRect(), name = option.querySelector("b").getBoundingClientRect();
            return { room: innerHeight, list: list.height, name: name.bottom };
        });
        assert.ok(list >= 76, `${tab}: the list is ${list} high`);
        assert.ok(name <= room, `${tab}: the first name ends at ${name} of ${room}`);
        await field.fill(""); await field.blur();
    }
});

test("Find's box stays under the finger when its heading folds away", async t => {
    for (const reducedMotion of ["reduce", "no-preference"]) for (const how of ["choices", "typing"]) for (const down of [.3, 1.2]) {
        const page = await open(t, showApp, { reducedMotion });
        const intro = page.getByRole("heading", { name: "Find the best copy." }), field = page.locator("#card-name"), choice = page.getByRole("button", { name: /change listing type/ });
        await intro.waitFor();
        // Used upright first, then turned: that is when the heading folds here.
        await page.setViewportSize({ width: 448, height: 997 });
        await field.tap(); await field.blur();
        await page.setViewportSize(WIDE); await page.waitForTimeout(500);
        // Part of the heading is out of view, or all of it.
        await page.evaluate(down => { const { top, height } = document.querySelector("h2").getBoundingClientRect(); window.scrollTo(0, scrollY + top + height * down); }, down);
        await page.waitForTimeout(100);
        const at = () => field.evaluate(node => node.getBoundingClientRect().top), before = await at(), scrolled = await page.evaluate(() => scrollY);
        await (how === "choices" ? choice.click() : field.fill("c"));
        await page.waitForTimeout(700);
        const after = await at(), left = await page.evaluate(() => scrollY);
        assert.ok(after >= 0 && (Math.abs(after - before) <= 2 || left === 0 && after < before), JSON.stringify({ reducedMotion, how, down, before, after, scrolled, left }));
        await page.close();
    }
});
