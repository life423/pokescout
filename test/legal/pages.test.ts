import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { legalRoutes } from "../../server/legal/pages.ts";

// The legal pages are open to everyone behind Azure's sign-in gate, so they must
// carry nothing of the app: no script, no bundle, no API call.
test("terms and privacy are whole pages with no app code, and say what they must", async t => {
    const app = express().use(legalRoutes());
    const server = app.listen(0);
    t.after(() => server.close());
    await new Promise(resolve => server.once("listening", resolve));
    const base = `http://localhost:${(server.address() as { port: number }).port}`;
    for (const [path, must] of [
        ["/terms", ["always saved", "All rights reserved", "Texas", "never places a bid", "PKMNPrices", "train or improve any AI"]],
        ["/privacy", ["name, email address and profile picture", "OpenAI", "Microsoft Azure", "ps_session", "There is no opt-out"]],
    ] as const) {
        const response = await fetch(base + path);
        assert.equal(response.status, 200);
        assert.match(response.headers.get("content-type") ?? "", /text\/html/);
        const html = await response.text();
        if (path === "/privacy") {
            assert.doesNotMatch(html, /no outside service sees your ZIP/i);
            assert.match(html, /<strong>eBay<\/strong>[^<]*ZIP[^<]*shipping/i);
            assert.match(html, /ZIP and town names[^<]+<a [^>]+>GeoNames/);
        }
        assert.doesNotMatch(html, /<script|\/assets\/|\/api\//i, `${path} must not load app code`);
        for (const words of must) assert.ok(html.includes(words), `${path} says ${words}`);
    }
    assert.equal((await fetch(base + "/terms/")).status, 200);
});
