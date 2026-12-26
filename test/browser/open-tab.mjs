import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { build } from "vite";

const ORIGIN = "https://pokescout.test";
const PAGES = ["Check value", "Flip a card", "Movers", "Grade a card", "Admin", "Find a card"];

/** The built app, signed in as an administrator, with every other API call refused. */
async function openApp(t) {
    const { output } = await build({ configFile: "client/vite.config.js", logLevel: "error", build: { write: false }, define: { "import.meta.env.VITE_SHOW_FLIP": JSON.stringify("1") } });
    const files = new Map(output.map(asset => ["/" + asset.fileName, asset]));
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 2560, height: 1300 }, reducedMotion: "reduce", serviceWorkers: "block" });
    page.setDefaultTimeout(5000);
    // What the server does once a newer version replaces it: the old files are gone.
    const state = { updated: false, breakFlips: false };
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== ORIGIN) return route.abort();
        if (url.pathname === "/api/account") return route.fulfill({ json: { signInRequired: true, isAdmin: true, flips: true, available: true, searches: { unlimited: true, freeToday: false, paid: 0, nextFreeAt: "" },
            account: { email: "tester@example.com", name: "Tester", picture: null } } });
        // An answer of the wrong shape makes Flip a card throw while drawing.
        if (url.pathname.startsWith("/api/flips") && state.breakFlips) return route.fulfill({ json: { cards: [null], watch: {} } });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: { error: "Not in this test." } });
        const asset = files.get(url.pathname);
        if (asset && !state.updated) return route.fulfill({ contentType: asset.type === "chunk" ? "text/javascript" : url.pathname.endsWith(".css") ? "text/css" : "application/octet-stream", body: asset.code ?? asset.source });
        return route.fulfill({ contentType: "text/html", body: files.get("/index.html").source });
    });
    await page.goto(ORIGIN);
    const nav = name => page.locator("header nav").getByRole("button", { name, exact: true });
    await nav("Find a card").waitFor();
    return { page, nav, state };
}

test("a tab left open through an update can still open every page", async t => {
    const { page, nav, state } = await openApp(t);
    state.updated = true;
    for (const name of PAGES) {
        await nav(name).click();
        if (name === "Flip a card") await page.getByRole("button", { name: "Fast-selling cards", exact: true }).waitFor();
        await page.locator('header [aria-current="page"]', { hasText: name }).waitFor();
        assert.equal(await page.getByRole("alert").filter({ hasText: "didn’t open" }).count(), 0, name);
    }
});

test("a page that breaks says so and leaves the rest of the app working", async t => {
    const { page, nav, state } = await openApp(t);
    state.breakFlips = true;
    await nav("Flip a card").click();
    const broken = page.getByRole("alert").filter({ hasText: "This page didn’t open" });
    await broken.waitFor();
    for (const width of [360, 390, 820, 1440, 2560]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok((await broken.getByRole("button", { name: "Reload Pokescout" }).boundingBox()).height >= 44);
        // The top bar takes a moment to change between its wide and phone forms.
        await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth, undefined, { timeout: 5_000 });
        if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: `output/page-broken-${width}.png` });
    }
    // Another page opens normally, and the broken one gets a new try.
    await nav("Movers").click();
    await broken.waitFor({ state: "detached" });
    state.breakFlips = false;
    await nav("Flip a card").click();
    await page.getByRole("button", { name: "Fast-selling cards", exact: true }).waitFor();
    // Reloading stays on the page that broke.
    state.breakFlips = true;
    await nav("Movers").click();
    await nav("Flip a card").click();
    await broken.waitFor();
    state.breakFlips = false;
    await broken.getByRole("button", { name: "Reload Pokescout" }).click();
    await page.getByRole("button", { name: "Fast-selling cards", exact: true }).waitFor();
});
