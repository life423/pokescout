import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

const at = "2026-12-26T18:10:00Z";
const grade = { id: "g1", title: null, card: { name: "Charizard", set: "Base Set", number: "4/102" }, condition: "MP", psa: 5, cgc: 5, gradedAt: at, thumbnailUrl: null, notes: null };
const entry = { id: "00000000-0000-4000-8000-000000000001", kind: "find", at, name: "Charizard", detail: "Base Set · 4/102", imageUrl: null, result: { kind: "find", copies: 1, bestCents: 1200 } };
const mover = { tcgplayerId: "1", name: "Charizard", set: "Base Set", number: "4/102", printing: "Holofoil", price: 300, previousPrice: 200, changePct: 50, changeUsd: 100, sales7d: 9, imageUrl: null, imageSourceUrl: null };
const PAGES = {
    "My grades": { from: "collection/GradeHistory", part: "GradeHistory", props: { place: { current: { top: 0, query: "", sort: "newest" } } }, says: "Your grades didn't load" },
    "Recent cards": { from: "history/HistoryPage", part: "HistoryPage", props: { actions: {} }, says: "Your recent cards didn't load" },
    Movers: { from: "movers/MoversPage", part: "MoversPage", says: "Movers didn't load" },
    "Check value's movers": { from: "movers/MoversPreview", part: "MoversPreview", says: "Movers didn't load. Check your connection." },
};

for (const width of [390, 1440]) test(`a list that can't load says so, and comes in by itself when the connection is back, at ${width}`, async t => {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0], errors = [];
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: width < 640, hasTouch: width < 640, reducedMotion: "reduce" });
    page.setDefaultTimeout(6000);
    page.on("pageerror", error => errors.push(error.message));
    let offline = true;
    await page.addInitScript(() => localStorage.setItem("movers-list", JSON.stringify({ condition: "NM" })));
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="padding:0 16px"></main>' });
        if (url.pathname.startsWith("/api/") && offline) return route.abort("internetdisconnected");
        if (url.pathname === "/api/my-grades") return route.fulfill({ json: [grade] });
        if (url.pathname === "/api/history") return route.fulfill({ json: { entries: [entry], next: null, archived: 0 } });
        if (url.pathname === "/api/movers") return route.fulfill({ json: { status: "ready", generatedAt: at, window: "24h", direction: "up", minPrice: 20, rows: [mover] } });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { cards: [] } });
        return route.continue();
    });
    for (const [name, { from, part, props, says }] of Object.entries(PAGES)) for (const way of ["by itself", "Try again"]) {
        offline = true;
        await page.goto(origin);
        await page.evaluate(async ([from, part, props]) => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx"), module = await import(`/client/src/components/${from}.tsx`), none = () => {};
            createRoot(document.getElementById("root")).render(React.createElement(module[part], { onNew: none, onOpen: none, onSeeAll: none, onCheckValue: none, onSearch: none, onFindCard: none, ...props }));
        }, [from, part, props]);
        await page.getByText(says).first().waitFor();
        assert.equal(await page.getByText(/No grades yet|Nothing here yet/).count(), 0, `${name}: a lost connection never looks like an empty list`);
        if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/offline-${part}-${width}.png` });
        offline = false;
        // The two sides of the wide movers list each load on their own.
        if (way === "Try again") for (const button of (await page.getByRole("button", { name: way }).all()).reverse()) await button.click();
        else await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await page.getByText("Charizard").first().waitFor();
        await page.getByText(says).waitFor({ state: "detached" });
    }
    assert.deepEqual(errors, []);
});
