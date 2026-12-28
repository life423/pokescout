import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";
import { cutText, largestText } from "./cut-text.mjs";

const cards = [["Charizard (Celebrations Metal Card)", "Miscellaneous Cards & Products"], ["Mega Kangaskhan ex", "EX Hidden Legends"], ["Espeon VMAX (Alternate Art Secret)", "Evolving Skies"], ["Pikachu", "Base Set"]];
const movers = cards.map(([name, set], i) => ({ tcgplayerId: `${i}`, name, set, number: `00${i + 1}/025`, printing: "Holofoil", price: 1234.5 - i * 300, previousPrice: 1000, changePct: 140 - i, changeUsd: 234.5, sales7d: 9, sales30d: 30 }));
const entries = cards.map(([name, set], i) => ({ id: `00000000-0000-4000-8000-00000000000${i}`, kind: "find", at: `2026-12-26T1${i}:10:00Z`, name, detail: `${set} · 212/203 · Unlimited · PSA 10`, imageUrl: null, result: { kind: "find", copies: 3, bestCents: 123_450 } }));
const grades = cards.map(([name, set], i) => ({ id: `g${i}`, title: null, card: { name, set, number: "212/203" }, condition: "MP", psa: i ? 9 : 10, cgc: 8.5, gradedAt: `2026-12-0${i + 1}T12:00:00Z`, thumbnailUrl: null, notes: null, answers: [] }));
const LISTS = {
    "Check value's movers": { from: "movers/MoversPreview", part: "MoversPreview", row: "ol > li", last: "Holofoil" },
    Movers: { from: "movers/MoversPage", part: "MoversPage", row: "ol > li", last: "Holofoil" },
    "My grades": { from: "collection/MyGrades", part: "MyGrades", props: { grades }, row: "ul > li", last: "Dec 1" },
    "Recent cards": { from: "history/HistoryPage", part: "HistoryPage", props: { actions: {} }, row: "[data-entry]", last: "PSA 10" },
};

for (const width of [360, 390, 448]) test(`Phone lists show every card's whole name and details at normal and largest text, at ${width}`, async t => {
    const server = await fixtureServer(t, { flip: true }), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0], errors = [];
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    page.setDefaultTimeout(6000);
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem("movers-list", JSON.stringify({ condition: "NM" })));
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="padding:0 16px"></main>' });
        if (url.pathname === "/api/movers") return route.fulfill({ json: { status: "ready", generatedAt: "2026-12-26T13:10:00Z", window: "24h", direction: "up", minPrice: 20, rows: movers } });
        if (url.pathname === "/api/history") return route.fulfill({ json: { entries, next: null, archived: 1 } });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { cards: [] } });
        return route.continue();
    });
    for (const [name, { from, part, props, row, last }] of Object.entries(LISTS)) {
        await page.goto(origin);
        await page.evaluate(async ([from, part, props]) => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx"), module = await import(`/client/src/components/${from}.tsx`), none = () => {};
            createRoot(document.getElementById("root")).render(React.createElement(module[part], { onOpen: none, onSeeAll: none, onCheckValue: none, onSearch: none, onGradeNew: none, ...props }));
        }, [from, part, props]);
        const card = page.locator(row).filter({ hasText: "Celebrations Metal Card" }).first();
        await card.getByText(last).first().waitFor();
        for (const size of ["100%", "200%"]) {
            await largestText(page, size === "200%" ? 2 : 1);
            await page.waitForTimeout(100);
            if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/${part}-${width}-${size.slice(0, -1)}.png`, fullPage: true });
            assert.deepEqual(await page.locator(row).evaluateAll(cutText), [], `${name} at ${size}`);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} scrolls sideways at ${size}`);
        }
    }
    assert.deepEqual(errors, []);
});
