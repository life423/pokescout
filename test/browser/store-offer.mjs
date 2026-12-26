import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// The in-store offer on Check value, over made-up data (value-estimate-fixture.jsx answers every request itself).
// STORE_SCREENSHOTS=<folder> saves a picture of each width.
const SHOTS = process.env.STORE_SCREENSHOTS;

test("In a store? opens the offer from the Pokescout price: a sheet on a phone, a panel on a bigger screen", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    if (SHOTS) await mkdir(SHOTS, { recursive: true });
    const origin = server.resolvedUrls.local[0], errors = [];
    const open = async width => {
        const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width, height: width < 768 ? 844 : 1100 }, deviceScaleFactor: SHOTS ? 2 : 1 });
        page.setDefaultTimeout(7000);
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            return url.origin === new URL(origin).origin && !url.pathname.startsWith("/api/") ? route.continue() : route.abort();
        });
        await page.goto(new URL("/test/browser/value-estimate.html", origin).href);
        await page.getByRole("button", { name: "In a store?" }).waitFor();
        return page;
    };
    const sheet = page => page.getByRole("heading", { name: "In a store" }).locator("xpath=ancestor::section[1]");
    const widths = [360, 390, 820, 1440, 2560];

    for (const width of widths) await t.test(`at ${width}px`, async () => {
        const page = await open(width);
        const phone = width < 768;
        const button = page.getByRole("button", { name: "In a store?" });
        await button.click();
        assert.equal(await button.getAttribute("aria-expanded"), "true");
        const store = sheet(page);
        await store.waitFor();
        assert.equal(await store.getAttribute("role"), phone ? "dialog" : "region");
        const price = store.getByRole("textbox");
        assert.equal(await price.evaluate(node => node === document.activeElement), true, "the shop's price is ready to type");

        // Straight from the Pokescout price: $399.55 for LP, 10% off for a fair bargain, rounded down to $355.
        assert.match(await store.innerText(), /Open at\s+\$355\s+Most to pay \$399\.55/);
        await price.fill("430");
        assert.match(await store.innerText(), /Counter\s+Start at\s+\$355\s+Most to pay \$399\.55/);
        assert.match(await store.innerText(), /\$355 is 11% under the \$399\.55 Pokescout price\. The shop is asking \$430, 8% more\./);

        const box = await store.locator("xpath=..").boundingBox();
        if (phone) {
            const outer = await page.locator("[class*='_sheet_']").boundingBox();
            assert.ok(Math.abs(outer.y + outer.height - 844) < 2, "the sheet sits on the bottom edge");
            assert.ok(outer.height < 844 * 0.95, "and is only as tall as what's in it");
        } else {
            const ours = await page.locator("[class*='_ours_']").boundingBox();
            const panel = await store.boundingBox();
            assert.ok(panel.y > ours.y + ours.height && panel.y - (ours.y + ours.height) < 40, "the panel opens right under the price");
            assert.ok(Math.abs(panel.x - ours.x) < 2 && Math.abs(panel.width - ours.width) < 2, "and lines up with it");
        }
        assert.ok(box);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing runs off the side");
        const small = await store.locator("button, input, summary, a").evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().height < 44 && node.tagName !== "INPUT").map(node => node.textContent));
        assert.deepEqual(small, [], "every control is a full-size target");
        const clipped = await store.locator("button, p, summary").evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.textContent));
        assert.deepEqual(clipped, [], "no text is cut off");
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/store-counter-${width}.png` });

        // The sticker between the opening and the most to pay: offer $355, and paying it is fair.
        await price.fill("360");
        assert.match(await store.innerText(), /Fair to pay\s+Start at\s+\$355/);
        assert.match(await store.innerText(), /The shop's \$360 is already under the Pokescout price, so paying it is fair if they won't come down\./);

        // A price of $0, or one that isn't a price, gets no verdict.
        for (const bad of ["0", "abc", "4.567"]) {
            await price.fill(bad);
            await store.getByText("Type a price above $0").waitFor();
            assert.doesNotMatch(await store.innerText(), /Buy it|Fair to pay|Start at/, bad);
        }

        // Changing condition in the sheet changes the page, and keeps what was typed and chosen.
        await price.fill("430");
        await store.getByRole("button", { name: "Firm" }).click();
        await store.getByRole("button", { name: "NM", exact: true }).click();
        await page.locator(width <= 640 ? "[data-now] [aria-label='Condition: Near Mint']" : "[class*='_choices_'] button[aria-pressed='true'][aria-label='Near Mint']").waitFor({ state: "attached" });
        await store.locator("[class*='_most_']").getByText(/\$(?!399\.55)/).waitFor();
        assert.equal(await price.inputValue(), "430");
        assert.equal(await store.getByRole("button", { name: "Firm" }).getAttribute("aria-pressed"), "true");
        await store.getByRole("button", { name: "LP", exact: true }).click();
        await store.locator("[class*='_most_']").getByText("$399.55").waitFor();

        // The reasons are one tap away.
        await store.getByText("Why this price?").click();
        await store.getByText("Most to pay $399.55, the Pokescout price.").waitFor();
        if (SHOTS && width === 390) await page.screenshot({ path: `${SHOTS}/store-why-${width}.png` });

        // Escape closes it; on a phone, so does tapping outside.
        await page.keyboard.press("Escape");
        await store.waitFor({ state: "detached" });
        assert.equal(await button.getAttribute("aria-expanded"), "false");
        if (phone) {
            await button.click();
            await page.locator("[class*='_scrim_']").click({ position: { x: 20, y: 20 } });
            await store.waitFor({ state: "detached" });
        }

        await page.close();
    });

    await t.test("the phone's Back closes the sheet and keeps the price", async () => {
        const page = await open(390);
        const button = page.getByRole("button", { name: "In a store?" });
        await button.click();
        await sheet(page).waitFor();
        assert.equal(await page.evaluate(() => window.__pokescoutBack()), true);
        await sheet(page).waitFor({ state: "detached" });
        assert.equal(await button.getAttribute("aria-expanded"), "false");
        await page.close();
    });

    await t.test("Any condition: no button, and an open sheet asks for a condition", async () => {
        const page = await open(1440);
        await page.getByRole("button", { name: "In a store?" }).click();
        await page.locator("[class*='_choices_'] button").filter({ hasText: /^Any/ }).click();
        await sheet(page).getByText("Pick a condition to get an offer.").waitFor();
        assert.equal(await page.getByRole("button", { name: "In a store?" }).count(), 0);
        await page.close();
    });

    await t.test("the eBay check is a separate tap, and says plainly what it found", async () => {
        const page = await open(390);
        const now = Date.parse("2026-12-20T21:00:00Z");
        const ago = minutes => new Date(now - minutes * 60_000).toISOString();
        await page.evaluate(async ({ now, copyAt, cachedAt }) => {
            const { React, createRoot, StoreOffer } = await import("/test/browser/store-fixture.jsx");
            const band = { kind: "raw", condition: "LP" };
            const copy = (itemId, item, url = `https://www.ebay.com/itm/12345678901${itemId.length}`) => ({ itemId, title: itemId, url, photoUrl: null, seller: { name: "s", feedbackPct: 99.9, feedbackScore: 900 },
                itemCents: item, shippingCents: 500, importCents: null, deliveredCents: item + 500, band, conditionSource: "photo", acceptsOffers: false, checkedAt: copyAt, quotedAt: copyAt });
            const market = (status, copies, extra = {}) => ({ status, band, destinationZip: "10001", buyNow: copies[0] ?? null, lowestSoFarCents: null, typical: null, copies, otherBands: [], checkedAt: copyAt, cachedAt: null, usage: { ebayCalls: 2, aiUsd: 0, freshReviews: 0 }, ...extra });
            const answers = {
                final: { market: market("final", [copy("a", 35245), copy("b", 36000)]), resetsAt: null },
                partial: { market: market("partial", [copy("a", 35245)]), resetsAt: null },
                empty: { market: null, resetsAt: "2026-12-21T08:00:00Z" },
                none: { market: market("none", [], { otherBands: [{ band: { kind: "raw", condition: "MP" }, buyNowCents: 21000, count: 3 }] }), resetsAt: null },
                insecure: { market: market("final", [copy("h", 30000, "http://www.ebay.com/itm/123456789012")]), resetsAt: null },
            };
            document.body.insertAdjacentHTML("beforeend", '<div id="checks"></div>');
            const root = createRoot(document.getElementById("checks"));
            window.showCheck = name => new Promise(resolve => {
                const pokescout = { price: 384.05, basis: "buy-it-now", salesUsed: 150, lastSale: "2026-12-20", estimated: false, auction: null, market: null };
                root.render(React.createElement(StoreOffer, { key: name, target: { kind: "raw", condition: "LP" }, pokescout, settling: false, onPick() {}, onClose() {}, now: () => now,
                    checkCopies: async () => answers[name] }));
                resolve();
            });
        }, { now, copyAt: ago(2), cachedAt: ago(200) });
        // The fixture page's own sheet isn't open, so the only sheet is the one under test.
        const store = sheet(page);
        const run = async name => {
            await page.evaluate(name => window.showCheck(name), name);
            await store.getByRole("button", { name: /Check eBay copies/ }).click();
        };
        await run("final");
        await store.getByText("Cheapest checked LP copy on eBay").waitFor();
        assert.match(await store.innerText(), /\$357\.45\s*delivered · checked 2 min ago/);
        assert.match(await store.innerText(), /Most to pay \$357\.45/);
        assert.equal(await store.getByRole("link", { name: "Open" }).getAttribute("href"), "https://www.ebay.com/itm/123456789011");
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/store-checked-390.png` });
        await run("partial");
        await store.getByText("eBay stopped before every copy was checked").waitFor();
        await run("empty");
        await store.getByText(/^eBay checks are used up until \d{1,2}:\d\d [AP]M\. The offer uses the Pokescout price until then\.$/).waitFor();
        assert.match(await store.innerText(), /Most to pay \$384\.05/);
        await run("none");
        await store.getByText("No LP copy is for sale on eBay right now. Copies in other conditions: MP from $210.").waitFor();
        await run("insecure");
        await store.getByText(/^No LP copy is for sale/).waitFor();
        assert.equal(await store.getByRole("link").count(), 0, "an http link is never shown");
        await page.close();
    });

    assert.deepEqual(errors, []);
});
