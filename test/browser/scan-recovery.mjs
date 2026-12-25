import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

const WIDTHS = [360, 390, 820, 1440, 2560];

async function open(t, answers = []) {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome", args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
    const errors = [], photos = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(7000);
    await page.addInitScript(() => {
        const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = wanted => window.allowed ? real(wanted) : Promise.reject(Object.assign(new Error("denied"), { name: "NotAllowedError" }));
    });
    await page.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main style="padding:16px"></main>' });
        if (url.pathname === "/api/value/scan") { photos.push(route.request().postDataJSON().photo); return route.fulfill(answers.shift()); }
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { days: [] } });
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { ValueLookup } = await import("/client/src/components/value/ValueLookup.tsx");
        await import("/client/src/styles/tokens.css"); await import("/client/src/styles/base.css");
        createRoot(document.querySelector("main")).render(React.createElement(ValueLookup));
    });
    const fits = async () => {
        for (const width of WIDTHS) {
            await page.setViewportSize({ width, height: 844 });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(width));
        }
        await page.setViewportSize({ width: 390, height: 844 });
    };
    const send = async () => {
        const jpeg = await page.evaluate(() => { const canvas = document.createElement("canvas"); canvas.width = 63; canvas.height = 88; return canvas.toDataURL("image/jpeg").split(",")[1]; });
        await page.locator('input[type="file"]').first().setInputFiles({ name: "card.jpg", mimeType: "image/jpeg", buffer: Buffer.from(jpeg, "base64") });
    };
    return { page, errors, photos, fits, send, button: name => page.getByRole("button", { name, exact: true }) };
}

test("Check value's camera can be asked for again after it was refused", async t => {
    const { page, errors, fits, button } = await open(t);
    await page.getByRole("button", { name: /^Scan a card/ }).click();
    await page.getByText("Camera access is off", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Take photo now" }).count(), 0, "no shutter without a camera");
    await fits();
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button("Upload").click()]);
    assert.equal(await chooser.element().getAttribute("capture"), null);

    await page.getByRole("button", { name: /^Scan a card/ }).click();
    await button("Close camera").click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await page.getByRole("button", { name: /^Scan a card/ }).click();
    await button("Try the camera again").click();
    await page.getByText("Camera access is still off").waitFor();
    await page.evaluate(() => { window.allowed = true; });
    await button("Try the camera again").click();
    await page.locator("video[data-playing]").waitFor();
    assert.equal(await button("Take photo now").isEnabled(), true);
    assert.equal(await button("Try the camera again").count(), 0);
    assert.deepEqual(errors, []);
});

test("A failed scan can send the same photo again, but not one that couldn't be read", async t => {
    const found = { id: "scan-1", target: null, options: [], reading: { name: "Charizard", number: "4/102", set: "Base Set", finish: "holo", firstEdition: false, shadowless: null, slab: null, condition: null } };
    const { page, errors, photos, fits, send, button } = await open(t, [
        { status: 500, json: { error: "Something went wrong. Try again." } }, { json: found },
        { status: 422, json: { error: "The card number is cut off.", code: "PHOTO_UNREADABLE" } }]);
    await send();
    await page.getByRole("alert").getByText("Something went wrong").waitFor();
    await button("Take a new photo").waitFor();
    await fits();
    await button("Try again").click();
    await page.getByText("Charizard · 4/102").waitFor();
    assert.equal(photos.length, 2);
    assert.equal(photos[0], photos[1]);
    assert.equal(await page.evaluate(() => document.activeElement !== document.body), true, "the focus isn't lost with the button");

    await send();
    await page.getByText("The card number is cut off.").waitFor();
    await button("Take a new photo").waitFor();
    assert.equal(await button("Try again").count(), 0);
    assert.deepEqual(errors, []);
});
