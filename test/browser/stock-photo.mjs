import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

test("stock photos report an exhausted printing once and recover when the card changes", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    for (const width of [390, 820, 1440]) {
        const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width < 1000 });
        const reports = [];
        await page.route("**/*", route => {
            const path = new URL(route.request().url()).pathname;
            if (path === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
            if (path === "/api/catalog/photo-gaps") {
                assert.equal(route.request().headers()["x-pokemon-flipper"], "1");
                reports.push(...route.request().postDataJSON());
                return route.fulfill({ status: 204 });
            }
            if (path === "/good.png") return route.fulfill({ path: "client/public/favorites/base1-4.png" });
            if (path.startsWith("/failed")) return route.fulfill({ status: 404 });
            return route.continue();
        });
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { StockPhoto } = await import("/client/src/components/common/StockPhoto.tsx");
            const root = createRoot(document.querySelector("#root"));
            window.showPrinting = (name, sources) => {
                const printing = { catalogId: "pkmnprices-1", name, set: "Fossil", number: "20/62", edition: "unlimited", finish: "non-holo" };
                root.render(React.createElement(StockPhoto, { where: "find", printing, sources, alt: name, fallback: "Photo unavailable" }));
            };
        });
        const show = (name, sources) => page.evaluate(([n, s]) => window.showPrinting(n, s), [name, sources]);
        const usable = name => page.waitForFunction(n => {
            const i = document.querySelector("img");
            return i?.alt === n && i.complete && i.naturalWidth > 0;
        }, name);
        const report = () => page.waitForResponse(r => r.url().endsWith("/api/catalog/photo-gaps") && r.status() === 204);
        await show("Gengar", ["/failed-one", "/good.png"]);
        await usable("Gengar");
        assert.deepEqual(reports, []);
        await Promise.all([report(), show("Gengar", ["/failed-one", "/failed-two"])]);
        await page.getByText("Photo unavailable").waitFor();
        assert.equal(reports[0].reason, "load-failed");
        await show("Zapdos", ["/good.png"]);
        await usable("Zapdos");
        await Promise.all([report(), show("Meowth", [])]);
        await show("Zapdos", ["/good.png"]);
        await usable("Zapdos");
        await show("Meowth", []);
        await page.getByText("Photo unavailable").waitFor();
        assert.deepEqual(reports.map(r => [r.printing.name, r.where, r.reason]),
            [["Gengar", "find", "load-failed"], ["Meowth", "find", "no-source"]]);
        await page.close();
    }
});
