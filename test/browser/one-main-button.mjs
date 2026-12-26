import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

// Set POKESCOUT_SHOTS to a folder to keep a picture of each state.
const shots = process.env.POKESCOUT_SHOTS;

async function open(t, view, { width, buyer = { configured: true, connected: false } }) {
    const server = await fixtureServer(t, { sniper: view === "sniper" });
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    // The Sniper page sends 127.0.0.1 to localhost, for eBay's sign-in return.
    const origin = server.resolvedUrls.local[0].replace("127.0.0.1", "localhost");
    const page = await browser.newPage({ viewport: { width, height: width < 700 ? 844 : 1300 } });
    page.setDefaultTimeout(8000);
    const state = { buyer }, errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main>' });
        if (url.pathname === "/api/account") return route.fulfill({ json: { signInRequired: true, isAdmin: true, flips: true, available: true, searches: { unlimited: true, freeToday: false, paid: 0, nextFreeAt: "" },
            account: { email: "tester@example.com", name: "Tester", picture: null } } });
        if (url.pathname === "/api/shipping-destination") return route.fulfill({ json: { zip: "12345" } });
        if (url.pathname === "/api/snipes") return route.fulfill({ json: { jobs: [], groups: [], outcomes: [] } });
        if (/ebay/.test(url.pathname) && url.pathname.startsWith("/api/")) return state.buyer ? route.fulfill({ json: state.buyer }) : route.fulfill({ status: 503, json: { error: "Down." } });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: { error: "Not in this test." } });
        return route.continue();
    });
    const load = async () => {
        await page.goto(origin + "?view=" + view);
        await page.evaluate(async () => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const { App } = await import("/client/src/App.tsx");
            await import("/client/src/styles/tokens.css"); await import("/client/src/styles/base.css");
            createRoot(document.getElementById("root")).render(React.createElement(App));
        });
    };
    await load();
    return { page, state, errors, load };
}

/** The names of the buttons filled with the main button color that take up space on the page. */
const filled = page => page.evaluate(() => {
    const probe = document.createElement("i");
    probe.style.background = "var(--primary)";
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return [...document.querySelectorAll("#root main button")].filter(button => button.getClientRects().length && getComputedStyle(button).backgroundColor === color).map(button => button.textContent.trim());
});
async function only(page, names, name) {
    await page.mouse.move(1, 1);
    await page.waitForTimeout(300);
    assert.deepEqual(await filled(page), names, name);
    if (shots) { await fs.mkdir(shots, { recursive: true }); await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true }); }
}

for (const width of [390, 2560]) {
    test(`Sniper fills one button at a time at ${width}`, async t => {
        const { page, state, errors, load } = await open(t, "sniper", { width });
        const signIn = page.getByRole("button", { name: "Sign in with eBay" }), check = page.getByRole("button", { name: "Check auction" });
        await signIn.waitFor();
        await only(page, ["Sign in with eBay"], `sniper-signed-out-${width}`);
        // A reminder needs no eBay sign-in, so checking the auction comes first there.
        await page.getByRole("button", { name: "Reminder", exact: true }).click();
        await signIn.waitFor();
        await only(page, ["Check auction"], `sniper-reminder-${width}`);

        state.buyer = { configured: true, connected: true };
        await load();
        await page.getByRole("button", { name: "Disconnect eBay" }).waitFor();
        await only(page, ["Check auction"], `sniper-connected-${width}`);

        state.buyer = null;
        await load();
        await page.getByRole("button", { name: "Check connection" }).waitFor();
        await check.waitFor();
        await only(page, ["Check auction"], `sniper-connection-unknown-${width}`);
        assert.deepEqual(errors, []);
    });

    test(`Grade fills one button at a time at ${width}`, async t => {
        const { page, errors } = await open(t, "grade", { width });
        await page.getByRole("button", { name: "Choose photos" }).waitFor();
        await only(page, ["Choose photos"], `grade-empty-${width}`);
        const files = await page.evaluate(() => ["#a33", "#357"].map(color => {
            const canvas = document.createElement("canvas"); canvas.width = 480; canvas.height = 670;
            const ctx = canvas.getContext("2d"); ctx.fillStyle = color; ctx.fillRect(0, 0, 480, 670);
            return canvas.toDataURL().split(",")[1];
        }));
        await page.locator("input[type=file]").first().setInputFiles(files.map((value, i) => ({ name: `${i}.png`, mimeType: "image/png", buffer: Buffer.from(value, "base64") })));
        await page.getByText(/2 photos ready/).waitFor();
        // On a phone the second one is at the foot of a long page, never on the same screen.
        await only(page, width < 700 ? ["Grade my card", "Grade my card"] : ["Grade my card"], `grade-ready-${width}`);
        if (width < 700) {
            const [first, second] = await page.getByRole("button", { name: "Grade my card" }).evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().top));
            assert.ok(second - first > 844, "both Grade buttons fit on one phone screen");
        }
        assert.deepEqual(errors, []);
    });
}

test("Save ZIP sits inside Settings, or a phone's Account page, at every width", async t => {
    const { page } = await open(t, "search", { width: 1920 });
    for (const [width, height] of [[1920, 1072], [2560, 1300], [1440, 900], [390, 844], [360, 740]]) {
        const phone = width <= 640;
        await page.setViewportSize({ width, height });
        if (width >= 1280) await page.getByRole("navigation", { name: "Tools and account" }).getByRole("button", { name: "Settings" }).click();
        else {
            await page.getByRole("button", { name: /^(open |close )?menu$/i }).click();
            const place = phone ? "Account" : "Settings";
            await page.getByRole("button", { name: place }).or(page.getByRole("menuitem", { name: place })).first().click();
        }
        const drawer = phone ? page.getByRole("main") : page.getByRole("dialog", { name: "Settings" }), save = drawer.getByRole("button", { name: "Save ZIP" });
        await save.waitFor();
        const right = () => save.evaluate(button => button.getBoundingClientRect().right);
        t.diagnostic(`${width}: ${Math.round(await right())}px as it opens`);
        if (!phone) await drawer.evaluate(panel => Promise.all(panel.getAnimations().map(animation => animation.finished)));
        t.diagnostic(`${width}: ${Math.round(await right())}px once open`);
        assert.ok(await right() <= width - 8, `Save ZIP is cut off at ${width}`);
        if (shots) await page.screenshot({ path: `${shots}/settings-${width}.png` });
        if (phone) continue;
        await page.keyboard.press("Escape");
        await drawer.waitFor({ state: "hidden" });
    }
});
