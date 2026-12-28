// Browser walk-through of the Grade page parts: the seven-photo guide, the notes box, the guided
// camera opened from a step, "Your notes, answered", "Grade another card", and My grades. Every
// screen at 360/390/820/1440/2560. Not part of `npm test` (it needs Chrome); run it with
//   node --import tsx --test test/scanner/grade-browser-check.mjs
// Screenshots land in output/scanner/ (gitignored).
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureServer } from "../browser/fixture-server.mjs";

const WIDTHS = [360, 390, 820, 1440, 2560];
const OUT = new URL("../../output/scanner/", import.meta.url);

async function setup(t) {
    const server = await fixtureServer(t);
    const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
    t.after(() => browser.close());
    await fs.mkdir(OUT, { recursive: true });
    return { origin: server.resolvedUrls.local[0], browser };
}

async function mount(page, origin, props) {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    page.setDefaultTimeout(8000);
    await page.route("**/*", route => new URL(route.request().url()).origin === new URL(origin).origin ? route.continue() : route.abort());
    await page.goto(origin + "test/scanner/grade-harness.html");
    await page.evaluate(async props => { const { mount } = await import("/test/scanner/grade-harness.jsx"); mount(props); }, props);
    return errors;
}

async function audit(page, name, { full = true } = {}) {
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: width >= 1440 ? 1000 : 900 });
        await page.waitForTimeout(120);
        const overflow = await page.evaluate(() => [...document.querySelectorAll("body *")].filter(el => {
            const box = el.getBoundingClientRect();
            return box.width > 0 && (box.right > innerWidth + 1 || box.left < -1) && !el.closest("video") && getComputedStyle(el).position !== "fixed";
        }).map(el => `${el.tagName}.${el.className}`).slice(0, 3));
        assert.deepEqual(overflow, [], `${name} overflows at ${width}`);
        const small = await page.evaluate(() => [...document.querySelectorAll("button, input:not([type=checkbox]), select, textarea")].filter(el => {
            const box = el.getBoundingClientRect(); return box.width > 0 && box.height < 40;
        }).map(el => el.textContent || el.getAttribute("aria-label") || el.tagName).slice(0, 3));
        assert.deepEqual(small, [], `${name} has small tap targets at ${width}`);
        await page.screenshot({ path: fileURLToPath(new URL(`grade-${name}-${width}.png`, OUT)), fullPage: full });
    }
    await page.setViewportSize({ width: 390, height: 900 });
}

test("grade page: the photo guide opens the camera at a step, notes go with the grade, and Grade another card starts clean", async t => {
    const { origin, browser } = await setup(t);
    const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 900 }, reducedMotion: "reduce", permissions: ["camera"] });
    const page = await context.newPage();
    const errors = await mount(page, origin, { camera: true, start: "setup" });

    await page.getByRole("heading", { name: "Photo guide" }).waitFor();
    const steps = page.locator("ol").getByRole("listitem");
    assert.equal(await steps.count(), 7);
    await page.getByText("0 of 7 taken").waitFor();
    assert.ok(await page.getByRole("button", { name: "Grade my card" }).first().isDisabled(), "grading waits for the front and back");
    await page.getByText("Add the front and back to grade").waitFor();
    await page.getByRole("button", { name: /^7\. Back, needed: take it/ }).waitFor();
    // Notes: a chip adds its line and a second tap takes it out, typing adds more, and the count follows.
    const notes = page.getByLabel("Anything the photos might miss?");
    const chip = page.getByRole("button", { name: "Damage or dirt?" });
    await chip.click();
    await chip.click();
    assert.equal(await notes.inputValue(), "");
    await chip.click();
    assert.equal(await chip.getAttribute("aria-pressed"), "true");
    assert.equal(await notes.inputValue(), "Is the mark I photographed damage or dirt?");
    await notes.press("End");
    await notes.pressSequentially("\nMore scratching on the holo than the photos show.");
    await page.getByText(/^\d+ \/ 500$/).waitFor();
    await audit(page, "1-empty");

    // Step 2 opens the camera there; after it, the guide carries on with the front.
    await page.getByRole("button", { name: /^2\. Front top left corner: take it/ }).click();
    await page.getByText("Front top left corner · 2 of 7").waitFor();
    await assertEnabled(page.getByRole("button", { name: /Take the front top left photo/ }));
    await page.getByRole("button", { name: /Take the front top left photo/ }).click();
    await page.getByText("Front · 1 of 7").waitFor();
    await assertEnabled(page.getByRole("button", { name: /Take the front photo/ }));
    await page.getByRole("button", { name: /Take the front photo/ }).click();
    await page.getByText("Front top right corner · 3 of 7").waitFor();
    assert.equal(await page.getByRole("button", { name: "Done" }).count(), 0, "no Done before the back");
    // Stepping out without the back: review offers it rather than a send.
    await page.keyboard.press("Escape");
    await page.getByRole("heading", { name: "2 photos ready" }).waitFor();
    await page.getByRole("button", { name: "Add the back" }).click();
    await assertEnabled(page.getByRole("button", { name: /Take the back photo/ }));
    await page.getByRole("button", { name: /Take the back photo/ }).click();
    await page.getByRole("button", { name: "Send 3 photos" }).click();

    await page.getByText("3 of 7 taken").waitFor();
    await page.getByRole("button", { name: /^1\. Front: taken, retake it/ }).waitFor();
    await page.getByText("3 photos ready").waitFor();
    await audit(page, "2-partway");
    // "Add more photos" opens at the first step still open, keeping every photo.
    await page.getByRole("button", { name: "Add more photos" }).click();
    await page.getByText("Front top right corner · 3 of 7").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("heading", { name: "3 photos ready" }).waitFor();
    await page.getByRole("button", { name: "Send 3 photos" }).click();

    await page.getByRole("button", { name: "Grade my card" }).first().click();
    const graded = await page.evaluate(() => window.__graded);
    assert.deepEqual(graded.photos.sort(), ["back", "corner-top-left", "front"]);
    assert.match(graded.notes, /damage or dirt\?\nMore scratching/);
    await page.getByRole("heading", { name: "Your notes, answered" }).waitFor();
    await page.getByText("Saved to My grades.").waitFor();
    await audit(page, "3-result");

    await page.getByRole("button", { name: "Grade another card" }).click();
    await page.getByText("0 of 7 taken").waitFor();
    assert.equal(await page.getByLabel("Anything the photos might miss?").inputValue(), "", "notes are cleared");
    assert.deepEqual(errors, []);
});

test("grade page: on a computer the guide picks files and takes dropped photos", async t => {
    const { origin, browser } = await setup(t);
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" })).newPage();
    const errors = await mount(page, origin, { camera: false, start: "setup" });
    await page.getByRole("button", { name: "Choose photos" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Use existing photos" }).count(), 0);
    await page.getByRole("button", { name: /^7\. Back, needed: add it/ }).click();
    await page.getByText("Or drop photos anywhere on this card.").waitFor();
    await page.evaluate(() => {
        const target = document.querySelector("section"), data = new DataTransfer();
        data.items.add(new File([new Uint8Array([255, 216, 255])], "a.jpg", { type: "image/jpeg" }));
        data.items.add(new File(["x"], "notes.txt", { type: "text/plain" }));
        for (const type of ["dragover", "drop"]) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    const events = await page.evaluate(() => window.__events);
    assert.deepEqual(events, [{ step: "back" }, { files: 1 }], "only the image is handed on");
    await audit(page, "4-desktop");
    assert.deepEqual(errors, []);
});

test("my grades: search, sort, rename, delete with a confirm, select several, and the empty state", async t => {
    const { origin, browser } = await setup(t);
    const page = await (await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 900 }, reducedMotion: "reduce" })).newPage();
    const errors = await mount(page, origin, { camera: true, start: "mine" });
    const rows = page.getByRole("list").first().getByRole("listitem");
    await page.getByRole("heading", { name: "My grades" }).waitFor();
    assert.equal(await rows.count(), 5);
    await audit(page, "5-mine");

    await page.getByLabel("Search my grades").fill("rocket");
    assert.equal(await rows.count(), 2);
    await page.getByText("5 saved grades, 2 shown").waitFor();
    await page.getByLabel("Search my grades").fill("pikachu");
    await page.getByText('No grades match "pikachu".').waitFor();
    await page.getByLabel("Search my grades").fill("");
    await page.getByLabel("Sort").selectOption("highest");
    assert.match(await rows.first().textContent(), /Dark Golbat/);
    await page.getByLabel("Sort").selectOption("newest");

    // The menu: keyboard moves, Escape closes back to its button, Rename saves.
    await page.getByRole("button", { name: "More for Blastoise" }).click();
    await page.getByRole("menuitem", { name: "Open" }).waitFor();
    await audit(page, "6-menu", { full: false });
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Rename");
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("menu").count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "More for Blastoise");
    await page.getByRole("button", { name: "More for Blastoise" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page.getByLabel("New name").fill("Shop Blastoise");
    await page.getByRole("button", { name: "Save" }).click();
    await page.getByRole("button", { name: /^Shop Blastoise/ }).waitFor();

    // Delete one: it goes at once, and Undo brings it back.
    await page.getByRole("button", { name: "More for Ninetales" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByText("Ninetales deleted").waitFor();
    assert.equal(await rows.count(), 4);
    await audit(page, "7-deleted", { full: false });
    await page.getByRole("button", { name: "Undo" }).click();
    await page.getByText("5 saved grades").waitFor();

    // Archive one: it waits behind the Archived button, a search finds it, and it can be put back.
    await page.getByRole("button", { name: "More for Ninetales" }).click();
    await page.getByRole("menuitem", { name: "Archive" }).click();
    await page.getByText("4 saved grades").waitFor();
    await page.getByLabel("Search my grades").fill("ninetales");
    await page.getByRole("list").getByText("Archived", { exact: true }).waitFor();
    await page.getByLabel("Search my grades").fill("");
    await page.getByRole("button", { name: "Archived, 1" }).click();
    await page.getByText("1 archived grade").waitFor();
    await audit(page, "7-archive", { full: false });
    await page.getByRole("button", { name: "More for Ninetales" }).click();
    await page.getByRole("menuitem", { name: "Put back" }).click();
    await page.getByText("Nothing archived.").waitFor();
    await page.getByRole("button", { name: "My grades", exact: true }).click();
    await page.getByText("5 saved grades").waitFor();
    assert.equal(await page.getByRole("button", { name: /^Archived/ }).count(), 0);
    await page.getByRole("button", { name: "More for Ninetales" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByText("4 saved grades").waitFor();

    // Select several.
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.getByLabel("Select Gyarados").check();
    await page.getByLabel("Select Dark Golbat").check();
    await page.getByText("2 selected").waitFor();
    await audit(page, "8-select");
    await page.getByRole("toolbar").getByRole("button", { name: "Delete" }).click();
    await page.getByText("2 cards deleted").waitFor();
    await page.getByText("2 saved grades").waitFor();
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.getByRole("button", { name: "Select all" }).click();
    await page.getByRole("toolbar").getByRole("button", { name: "Delete" }).click();
    await page.getByText("No grades yet").waitFor();
    await audit(page, "9-empty-list");
    await page.getByRole("button", { name: "Grade a card" }).first().click();
    await page.getByRole("heading", { name: "Photo guide" }).waitFor();
    assert.deepEqual(errors, []);
});

async function assertEnabled(locator) {
    await locator.waitFor();
    for (let i = 0; i < 50 && await locator.isDisabled(); i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(await locator.isDisabled(), false);
}
