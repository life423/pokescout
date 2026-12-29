import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// Every request is answered here: no account, balance or server is touched.
async function panel(t, browser, origin, options = {}) {
    const page = await browser.newPage({ viewport: { width: options.hasTouch ? 390 : 1440, height: 900 }, ...options });
    t.after(() => page.close());
    page.setDefaultTimeout(15000);
    const posts = [], errors = [];
    const member = { id: "11111111-1111-4111-8111-111111111111", email: "buyer@example.com", name: "Buyer", lastSignInAt: "2026-01-01T00:00:00Z",
        freeUsed: false, paid: 5, recentCount: 0, unlimited: false, environmentUnlimited: false, self: false, status: "active" };
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
            body: '<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>' });
        if (!url.pathname.startsWith("/api/")) return route.continue();
        if (request.method() === "POST") {
            const action = url.pathname.split("/").at(-1), body = request.postDataJSON();
            posts.push({ action, body });
            if (action === "unlimited") member.unlimited = body.unlimited;
            if (action === "block") member.status = body.blocked ? "blocked" : "active";
            return route.fulfill({ json: {} });
        }
        if (url.pathname === "/api/admin/summary") return route.fulfill({ json: { sharedDailyBudget: { committedUsd: 0, limitUsd: 1 }, totalAccounts: 1,
            newAccounts: 0, freeSearches: 0, paidSearches: 0, unlimitedSearches: 0, searchStartDay: "2026-01-01", settledUsd: {} } });
        if (url.pathname === "/api/admin/accounts") return route.fulfill({ json: [member] });
        return route.fulfill({ json: [] });
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { AdminPanel } = await import("/client/src/components/account/AdminPanel.tsx");
        createRoot(document.getElementById("root")).render(React.createElement(AdminPanel, { onChange: () => {} }));
    });
    await page.getByRole("button", { name: member.email }).click();
    await page.getByRole("button", { name: "Grant searches" }).waitFor();
    return { page, posts, errors, button: name => page.getByRole("button", { name, exact: true }) };
}

/** Long enough for a mocked request to be sent and answered. */
const settle = () => sleep(300);
// The button is held briefly, so the first click's request is answered before the second click lands.
const doubleClick = button => button.dblclick({ delay: 100 });

test("a second activation of an admin control never repeats or confirms a change", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];

    await t.test("a double click grants once", async t => {
        const { posts, button, errors } = await panel(t, browser, origin);
        await doubleClick(button("Grant searches")); await settle();
        assert.deepEqual(posts.map(p => p.action), ["grant"]);
        // Granting again on purpose still works.
        await button("Grant searches").click(); await settle();
        assert.equal(posts.length, 2);
        assert.deepEqual(errors, []);
    });

    await t.test("a double tap grants once", async t => {
        const { posts, button } = await panel(t, browser, origin, { hasTouch: true });
        await button("Grant searches").tap(); await sleep(150); await button("Grant searches").tap(); await settle();
        assert.equal(posts.length, 1);
    });

    await t.test("a held Enter key grants once", async t => {
        const { page, posts, button } = await panel(t, browser, origin);
        await button("Grant searches").focus();
        await page.keyboard.down("Enter"); await settle();
        await button("Grant searches").focus();
        await page.keyboard.down("Enter"); await settle();
        await page.keyboard.up("Enter");
        assert.equal(posts.length, 1);
    });

    await t.test("a double click does not switch unlimited on and off again", async t => {
        const { posts, button } = await panel(t, browser, origin);
        await doubleClick(button("Allow unlimited")); await settle();
        assert.deepEqual(posts, [{ action: "unlimited", body: { unlimited: true } }]);
        await button("Turn off unlimited").waitFor();
    });

    for (const [name, action] of [["Block account", "block"], ["Revoke searches", "revoke"]]) {
        await t.test(`only Confirm completes "${name}"`, async t => {
            const { page, posts, button } = await panel(t, browser, origin);
            await doubleClick(button(name)); await settle();
            assert.deepEqual(posts, [], "a double click is not a confirmation");
            await button(name).click(); await settle();
            assert.deepEqual(posts, [], "neither is pressing the same button again");
            await page.getByRole("button", { name: "Confirm" }).click(); await settle();
            assert.deepEqual(posts.map(p => p.action), [action]);
        });
    }
});
