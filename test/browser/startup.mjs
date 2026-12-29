import assert from "node:assert/strict";
import test from "node:test";
import { Server } from "node:http";
import { fixtureServer } from "./fixture-server.mjs";
import { chromium } from "playwright-core";
import { build } from "vite";

test("the fixture asks the OS for a loopback port and serves JSX on the advertised origin", async t => {
    const listen = t.mock.method(Server.prototype, "listen");
    const server = await fixtureServer(t);
    const binding = listen.mock.calls.find(call => call.this === server.httpServer);
    listen.mock.restore();
    assert.equal(binding?.arguments[0], 0, "do not recycle Vite's default development port");
    const { address, port } = server.httpServer.address();
    assert.equal(address, "127.0.0.1");
    assert.equal(server.resolvedUrls.local[0], `http://127.0.0.1:${port}/`);
    const response = await fetch(new URL("test/browser/raw-fixture.jsx", server.resolvedUrls.local[0]), { redirect: "error" });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /javascript/);
    assert.match(await response.text(), /createRoot/);
});

test("a failed entry script offers a delayed manual retry that disappears when React mounts", async t => {
    // Use the built document and extracted stylesheet. Loading CSS through the
    // development entry module would hide what happens when that module fails.
    const { output } = await build({ configFile: "client/vite.config.js", logLevel: "error", build: { write: false } });
    const files = new Map(output.map(asset => ["/" + asset.fileName, asset]));
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = "https://pokescout.test";
    const page = await browser.newPage({ hasTouch: true, viewport: { width: 360, height: 780 }, serviceWorkers: "block" });
    let documents = 0, blocked = 0;
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === "/") {
            documents++;
            return route.fulfill({ contentType: "text/html", body: files.get("/index.html").source });
        }
        const asset = files.get(url.pathname);
        if (asset?.type === "chunk") {
            if (documents === 1) { blocked++; return route.abort(); }
            return route.fulfill({ contentType: "text/javascript", body: asset.code });
        }
        if (asset && url.pathname.endsWith(".css")) return route.fulfill({ contentType: "text/css", body: asset.source });
        return route.abort();
    });
    await page.goto(origin);
    assert.ok(blocked > 0);
    const retry = page.getByRole("link", { name: "Reload Pokescout" });
    assert.equal(await retry.isVisible(), false);
    await retry.waitFor({ timeout: 12000 });
    assert.equal(documents, 1);
    for (const width of [360, 820, 1440]) {
        await page.setViewportSize({ width, height: 780 });
        assert.ok((await retry.boundingBox()).height >= 44);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: "output/startup-" + width + ".png" });
    }
    await page.keyboard.press("Tab");
    assert.ok(await retry.evaluate(link => link.matches(":focus-visible")));
    await page.keyboard.press("Enter");
    await page.getByRole("link", { name: "Pokescout home" }).waitFor({ timeout: 5000 });
    assert.equal(documents, 2);
    assert.equal(await page.locator("a").filter({ hasText: "Reload Pokescout" }).count(), 0);
});
