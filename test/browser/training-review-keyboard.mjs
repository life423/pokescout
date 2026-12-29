import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { DEFAULT_SHIPPING_ZIP } from "../../shared/shipping-zip.ts";
import { parseReview } from "../../shared/training.ts";
import { fixtureServer } from "./fixture-server.mjs";

const SHEET_ID = "0123456789abcdef";
const CROP_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="840"><rect width="600" height="840" fill="#20242c"/></svg>';

function makeCrops() {
    const names = ["Charizard", "Blastoise", "Venusaur", "Alakazam", "Gengar", "Dragonite", "Mewtwo", "Snorlax"];
    return names.map((name, idx) => {
        const index = idx + 1;
        return {
            id: `${SHEET_ID}/${String(index).padStart(2, "0")}`,
            sheetId: SHEET_ID,
            index,
            row: Math.ceil(index / 3),
            column: ((index - 1) % 3) + 1,
            kind: "card",
            width: 630,
            height: 880,
            source: "sheets/nm/sheet.jpg",
            duplicateOf: null,
            hints: { condition: "NM", holder: "raw" },
            auto: {
                side: "front",
                holder: "raw",
                card: { name, number: `${index}/102`, set: "Base Set", finish: "holo", firstEdition: false },
                grader: null,
                grade: null,
                condition: "NM",
                wholeItem: true,
                source: "ai",
                model: "fixture",
                costUsd: 0,
            },
            review: null,
        };
    });
}

test("TrainingReview keyboard shortcuts never hijack nav, buttons, outside focus, or open Settings Drawer", async t => {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(10000);

    const crops = makeCrops();
    const reviewPuts = [];
    const shippingPuts = [];
    const errors = [];
    let shipping = { zip: DEFAULT_SHIPPING_ZIP, isDefault: true };

    page.on("pageerror", error => errors.push(error.message));

    await page.route("**/*", route => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/") {
            return route.fulfill({
                contentType: "text/html",
                body: '<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>',
            });
        }
        if (url.pathname === "/api/account") {
            return route.fulfill({
                json: {
                    signInRequired: true,
                    isAdmin: true,
                    flips: false,
                    available: true,
                    searches: { unlimited: true, freeToday: false, paid: 0, nextFreeAt: "" },
                    account: { email: "owner@example.com", name: "Owner", picture: null },
                },
            });
        }
        if (url.pathname === "/api/shipping-destination") {
            if (req.method() === "PUT") {
                const body = req.postDataJSON();
                shipping = { zip: body.zip, isDefault: false };
                shippingPuts.push(body.zip);
                return route.fulfill({ json: { zip: body.zip } });
            }
            return route.fulfill({ json: shipping });
        }
        if (url.pathname === "/api/training/summary") {
            const confirmed = crops.filter(c => c.review?.status === "confirmed").length;
            const rejected = crops.filter(c => c.review?.status === "rejected").length;
            return route.fulfill({
                json: {
                    folder: "D:\\mock-training",
                    crops: crops.length,
                    confirmed,
                    rejected,
                    toReview: crops.length - confirmed - rejected,
                    inbox: 0,
                    sheets: 1,
                    closeUps: 0,
                },
            });
        }
        if (url.pathname === "/api/training/crops") {
            return route.fulfill({ json: { crops } });
        }
        const imageMatch = /^\/api\/training\/(?:crops\/([0-9a-f]{16})\/(\d{2})|sheets\/([0-9a-f]{16}))\/image$/.exec(url.pathname);
        if (imageMatch) {
            return route.fulfill({ contentType: "image/svg+xml", body: CROP_SVG });
        }
        const reviewMatch = /^\/api\/training\/crops\/([0-9a-f]{16})\/(\d{2})\/review$/.exec(url.pathname);
        if (reviewMatch && req.method() === "PUT") {
            const id = `${reviewMatch[1]}/${reviewMatch[2]}`;
            const body = req.postDataJSON();
            const crop = crops.find(item => item.id === id);
            assert.ok(crop, `known crop ${id}`);
            const parsed = body.review === null ? null : parseReview(body.review, "2026-12-28T00:00:00.000Z");
            assert.ok(body.review === null || parsed !== null, `valid review payload for ${id}`);
            crop.review = parsed;
            reviewPuts.push({ id, review: parsed });
            return route.fulfill({ json: { crop } });
        }
        if (url.pathname.startsWith("/api/")) {
            return route.fulfill({ json: { mode: "off", entries: [], rows: [], costUsd: 0 } });
        }
        return route.continue();
    });

    await page.goto(origin + "?view=training");
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { App } = await import("/client/src/App.tsx");
        createRoot(document.getElementById("root")).render(React.createElement(App));
    });

    await page.getByRole("heading", { level: 2, name: "Training photos" }).waitFor();
    const form = page.getByRole("form", { name: "Label" });
    await form.waitFor();
    assert.equal(await form.getByLabel("Name").inputValue(), "Charizard");
    // Closed Settings Drawer stays mounted with aria-modal="true" inside an inert container.
    assert.equal(await page.locator('[inert] [role="dialog"][aria-modal="true"][aria-label="Settings"]').count(), 1);

    // 1. Enter on a header nav control navigates and does NOT call review PUT.
    const workspaceNav = page.getByRole("navigation", { name: "Workspace" });
    const moversNav = workspaceNav.getByRole("button", { name: "Movers" });
    await moversNav.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.title === "Pokescout · Movers");
    assert.equal(reviewPuts.length, 0, "Enter on header nav must not PUT a review");

    await page.goBack();
    await page.getByRole("heading", { level: 2, name: "Training photos" }).waitFor();
    await form.waitFor();
    assert.equal(reviewPuts.length, 0);

    // 4a. Outside-focus reject shortcuts (x, n, d) on header nav / tools / footer never call review PUT.
    const findNav = workspaceNav.getByRole("button", { name: /Find a card/ });
    await findNav.focus();
    assert.equal(await findNav.evaluate(el => el === document.activeElement), true);
    for (const key of ["x", "n", "d"]) await page.keyboard.press(key);

    const toolsNav = page.getByRole("navigation", { name: "Tools and account" });
    const settingsButton = toolsNav.getByRole("button", { name: "Settings" });
    await settingsButton.focus();
    for (const key of ["x", "n", "d"]) await page.keyboard.press(key);

    const termsLink = page.getByRole("navigation", { name: "Legal" }).getByRole("link", { name: "Terms of Service" });
    await termsLink.focus();
    for (const key of ["x", "n", "d"]) await page.keyboard.press(key);
    await page.waitForTimeout(80);
    assert.equal(reviewPuts.length, 0, "Outside-focus x/n/d shortcuts must never PUT a review");

    // Non-text form controls and disclosures inside TrainingReview do not confirm on Enter either (while Space still toggles checkbox).
    const firstEdition = form.getByRole("checkbox", { name: "1st Edition" });
    await firstEdition.focus();
    await page.keyboard.press("Enter");
    assert.equal(await firstEdition.isChecked(), false);
    await page.keyboard.press("Space");
    assert.equal(await firstEdition.isChecked(), true);
    await page.keyboard.press("Space");
    assert.equal(await firstEdition.isChecked(), false);
    const shortcutsSummary = form.locator("summary", { hasText: "Keyboard shortcuts" });
    await shortcutsSummary.focus();
    await page.keyboard.press("Enter");
    assert.equal(await form.locator("details").evaluate(el => el.open), true, "Enter on summary toggles details");
    assert.equal(reviewPuts.length, 0, "Enter on checkbox or summary must not confirm a crop");

    // 2. Enter on a reject button (Bad crop) fires its rejection PUT and NEVER confirms the crop.
    const badCropButton = form.getByRole("button", { name: /^Bad crop/ });
    for (const control of [firstEdition, shortcutsSummary, badCropButton]) {
        await control.focus();
        for (const key of ["x", "n", "d", "u"]) await page.keyboard.press(key);
        await page.waitForTimeout(80);
        assert.equal(reviewPuts.length, 0, "A focused control must not trigger review shortcuts");
    }
    await badCropButton.evaluate(el => el.blur());
    for (const key of ["Enter", "x", "n", "d", "u"]) {
        await page.dispatchEvent("body", "keydown", { key, repeat: true });
        await page.dispatchEvent("body", "keydown", { key, isComposing: true });
    }
    await page.waitForTimeout(80);
    assert.equal(reviewPuts.length, 0, "Repeated keys and IME composition must not save");
    await badCropButton.focus();
    const firstReject = page.waitForResponse(res => res.url().includes("/api/training/crops/") && res.request().method() === "PUT");
    await page.keyboard.press("Enter");
    await firstReject;
    assert.equal(reviewPuts.length, 1);
    assert.equal(reviewPuts[0].id, `${SHEET_ID}/01`);
    assert.equal(reviewPuts[0].review?.status, "rejected");
    assert.equal(reviewPuts[0].review?.reason, "bad-crop");
    await page.waitForFunction(() => document.querySelector('form[aria-label="Label"] input')?.value === "Blastoise");

    // 3 & 4b. With Settings Drawer open, Enter on ZIP input, Save button, and Close button — plus x/n/d — NEVER call review PUT.
    reviewPuts.length = 0;
    await settingsButton.click();
    const drawer = page.getByRole("dialog", { name: "Settings" });
    await drawer.waitFor();
    const zipInput = drawer.getByLabel("Ship to ZIP code");
    await zipInput.waitFor();

    // Enter on Settings ZIP input saves ZIP and does not touch training review.
    await zipInput.fill("60601");
    const zipPut1 = page.waitForResponse(res => res.url().endsWith("/api/shipping-destination") && res.request().method() === "PUT");
    await zipInput.press("Enter");
    await zipPut1;
    await drawer.getByText(/Shipping destination saved\./).waitFor();
    assert.deepEqual(shippingPuts, ["60601"]);
    assert.equal(reviewPuts.length, 0, "Enter on Settings ZIP input must not PUT a review");

    // Enter on Settings Save button saves ZIP and does not touch training review.
    await zipInput.fill("98101");
    const saveZipButton = drawer.getByRole("button", { name: "Save ZIP" });
    await saveZipButton.focus();
    const zipPut2 = page.waitForResponse(res => res.url().endsWith("/api/shipping-destination") && res.request().method() === "PUT");
    await page.keyboard.press("Enter");
    await zipPut2;
    assert.deepEqual(shippingPuts, ["60601", "98101"]);
    assert.equal(reviewPuts.length, 0, "Enter on Settings Save button must not PUT a review");

    // Reject shortcuts (x, n, d) while Settings Drawer is open never call review PUT.
    await saveZipButton.focus();
    for (const key of ["x", "n", "d"]) await page.keyboard.press(key);
    const closeButton = drawer.getByRole("button", { name: "Close" });
    await closeButton.focus();
    for (const key of ["x", "n", "d"]) await page.keyboard.press(key);
    await page.waitForTimeout(80);
    assert.equal(reviewPuts.length, 0, "x/n/d inside open Settings Drawer must not PUT a review");

    // Enter on Settings Close button closes Drawer and does not touch training review.
    await closeButton.focus();
    await page.keyboard.press("Enter");
    await drawer.waitFor({ state: "hidden" });
    assert.equal(reviewPuts.length, 0, "Enter on Settings Close button must not PUT a review");

    // 5a. Intentional review shortcuts from neutral focus work with closed Drawer still mounted in App.
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
    assert.equal(await page.locator('[inert] [role="dialog"][aria-modal="true"][aria-label="Settings"]').count(), 1);

    // Condition shortcut "2" (LP) + Enter confirm on crop 02 (Blastoise).
    await page.keyboard.press("2");
    const confirmPut = page.waitForResponse(res => res.url().includes("/api/training/crops/") && res.request().method() === "PUT");
    await page.keyboard.press("Enter");
    await confirmPut;
    assert.equal(reviewPuts.length, 1);
    assert.deepEqual(
        [reviewPuts[0].id, reviewPuts[0].review?.status, reviewPuts[0].review?.reason, reviewPuts[0].review?.condition],
        [`${SHEET_ID}/02`, "confirmed", null, "LP"],
    );

    const waitForReadyCrop = cardName => page.waitForFunction(expected => {
        const input = document.querySelector('form[aria-label="Label"] input');
        const submit = document.querySelector('form[aria-label="Label"] button[type="submit"]');
        return input instanceof HTMLInputElement && input.value === expected && submit instanceof HTMLButtonElement && !submit.disabled;
    }, cardName);

    // Reject shortcuts x, n, d from neutral focus on crops 03, 04, 05.
    for (const [key, cropIndex, reason, cardName] of [
        ["x", "03", "bad-crop", "Venusaur"],
        ["n", "04", "not-a-card", "Alakazam"],
        ["d", "05", "duplicate", "Gengar"],
    ]) {
        await waitForReadyCrop(cardName);
        const put = page.waitForResponse(res => res.url().includes(`/api/training/crops/${SHEET_ID}/${cropIndex}/review`) && res.request().method() === "PUT");
        await page.keyboard.press(key);
        await put;
        assert.deepEqual(
            [reviewPuts.at(-1)?.id, reviewPuts.at(-1)?.review?.status, reviewPuts.at(-1)?.review?.reason],
            [`${SHEET_ID}/${cropIndex}`, "rejected", reason],
        );
    }
    assert.equal(reviewPuts.length, 4);

    // 5b. Intentional TrainingReview form submit (Enter inside a form text input) confirms crop 06 once.
    const nameInput = form.getByLabel("Name");
    await waitForReadyCrop("Dragonite");
    await nameInput.fill("Dragonite Holo");
    const formSubmitPut = page.waitForResponse(res => res.url().includes(`/api/training/crops/${SHEET_ID}/06/review`) && res.request().method() === "PUT");
    await nameInput.press("Enter");
    await formSubmitPut;
    await page.waitForTimeout(80);
    assert.equal(reviewPuts.length, 5, "Form Enter submits exactly once (no double-submit)");
    assert.deepEqual(
        [reviewPuts[4].id, reviewPuts[4].review?.status, reviewPuts[4].review?.reason, reviewPuts[4].review?.card.name],
        [`${SHEET_ID}/06`, "confirmed", null, "Dragonite Holo"],
    );

    // 5c. Confirm submit button Enter submits once, and navigation/field/photo/undo shortcuts still work.
    await waitForReadyCrop("Mewtwo");
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.keyboard.press("o");
    assert.equal(await page.getByRole("button", { name: /^Show the crop/ }).getAttribute("aria-pressed"), "true");
    await page.keyboard.press("o");
    assert.equal(await page.getByRole("button", { name: /^Show the photo/ }).getAttribute("aria-pressed"), "false");
    await page.keyboard.press("s");
    const gradeField = form.getByLabel("Grade");
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Grade");
    await gradeField.press("Escape");
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
    await page.keyboard.press("r");
    await page.keyboard.press("1");

    const confirmButton = form.getByRole("button", { name: /^Confirm/ });
    await confirmButton.focus();
    const buttonSubmitPut = page.waitForResponse(res => res.url().includes(`/api/training/crops/${SHEET_ID}/07/review`) && res.request().method() === "PUT");
    await page.keyboard.press("Enter");
    await buttonSubmitPut;
    await page.waitForTimeout(80);
    assert.equal(reviewPuts.length, 6, "Confirm button Enter submits exactly once");
    assert.deepEqual([reviewPuts[5].id, reviewPuts[5].review?.status, reviewPuts[5].review?.condition], [`${SHEET_ID}/07`, "confirmed", "NM"]);

    // Switch to "Confirmed" filter with Enter on filter button while Snorlax (08) is open (must not confirm), navigate with j/k, and Undo with u.
    await waitForReadyCrop("Snorlax");
    const confirmedFilter = page.getByRole("group", { name: "Show" }).getByRole("button", { name: /^Confirmed/ });
    await confirmedFilter.focus();
    await page.keyboard.press("Enter");
    await waitForReadyCrop("Blastoise");
    assert.equal(reviewPuts.length, 6, "Enter on filter button activates filter without PUT");
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.keyboard.press("j");
    await waitForReadyCrop("Dragonite Holo");
    await page.keyboard.press("k");
    await waitForReadyCrop("Blastoise");
    const undoPut = page.waitForResponse(res => res.url().includes(`/api/training/crops/${SHEET_ID}/02/review`) && res.request().method() === "PUT");
    await page.keyboard.press("u");
    await undoPut;
    assert.equal(reviewPuts.length, 7);
    assert.deepEqual([reviewPuts[6].id, reviewPuts[6].review], [`${SHEET_ID}/02`, null]);

    assert.deepEqual(errors, []);
});
