// Walks every state of the prototype at every width, saving a picture of each and failing on overflow, small
// buttons, clipped controls or page errors: node prototype/mint-check/walk.mjs <built html> <pictures folder> [one width]
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const [, , page_, out, only] = process.argv, SIZES = [[360, 740], [390, 844], [820, 1180], [1440, 900], [1920, 960], [2560, 1300]].filter(([width]) => !only || width === Number(only));
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu"] });
for (const [width, height] of SIZES) {
    const phone = width < 900, context = await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone, deviceScaleFactor: width < 500 ? 2 : 1 });
    const page = await context.newPage(), errors = [];
    page.setDefaultTimeout(6000);
    page.on("pageerror", error => errors.push(error.message));
    const button = (name, exact = true) => page.getByRole("button", { name, exact });
    async function shot(name, { full = false, settle = 1000 } = {}) {
        await page.waitForTimeout(settle);
        const bad = await page.evaluate(() => {
            const open = document.querySelector("[role=dialog]"), scope = open ?? document;
            const wide = document.documentElement.scrollWidth > innerWidth + 1 ? ["page is wider than the screen"] : [];
            for (const control of scope.querySelectorAll("button, h2, textarea")) {
                const box = control.getBoundingClientRect(), name = control.textContent || control.getAttribute("aria-label");
                if (!box.width) continue;
                if (control.tagName !== "H2" && box.height < 44) wide.push(`small: ${name} ${box.height}`);
                if (box.left < -1 || box.right > innerWidth + 1) wide.push(`off side: ${name}`);
                if (open && (box.bottom > innerHeight + 1 || box.top < -1)) wide.push(`off screen: ${name}`);
                if (control.scrollWidth > control.clientWidth + 1 && !control.querySelector("img")) wide.push(`cut: ${name}`);
            }
            return wide;
        });
        assert.deepEqual(bad, [], `${name} at ${width}`);
        await page.screenshot({ path: path.join(out, `${name}-${width}.png`), fullPage: full });
    }
    const add = async () => { await button(phone ? "Take the photo" : "Choose a photo").click(); };
    const open = async card => { await page.goto("about:blank"); await page.goto(`${pathToFileURL(page_)}#${card}`); await page.waitForTimeout(300); };

    const see = name => page.getByRole("heading", { name, exact: true }).waitFor();
    const nothingElse = async () => { await see("Anything else you've noticed?"); await button("Nothing to add").click(); };
    // On a phone and a tablet, typing about one spot is behind a link; a large screen always has the box.
    const type = async text => { if (width < 1100) await button("Type what you see").click(); await page.getByRole("textbox").fill(text); };
    const pick = async name => { await button(name).click(); await page.waitForTimeout(450); };

    await open("ninetales"); await shot("01-worn-card-nothing-extra", { full: true });
    assert.equal(await page.getByText("could be mint").count(), 0);
    await open("raichu"); await shot("02-could-be-mint", { full: true });
    await button("Check if it's mint").click(); await shot("03-loading", { settle: 350 });
    await see("Do you see white on this corner?"); await shot("04-whole-card", { settle: 150 }); await shot("05-question", { settle: 1500 });
    await button("Yes").click(); await shot("06-close-up");
    await add(); if (!phone) await shot("07-checking-photo", { settle: 250 });
    await see("Is there a scratch by the tail?"); await shot("08-holo-question", { settle: 1500 });
    await pick("Not sure"); await add();
    await see("This one came out blurry"); await shot("09-poor-photo");
    await button(phone ? "Take it again" : "Choose another photo").click(); if (phone) { await page.waitForTimeout(300); await add(); }
    await see("Anything else you've noticed?"); await shot("19-anything-else"); await nothingElse();
    await see("Taking the final look…"); await shot("10-final-look", { settle: 500 });
    await see("Not mint"); await shot("11-result-not-mint", { full: true });

    // Nothing typed and nothing seen: no photo is ever asked for.
    await open("raichu"); await button("Check if it's mint").click();
    for (const question of ["Do you see white on this corner?", "Is there a scratch by the tail?"]) { await see(question); await pick("No"); }
    await nothingElse(); await see("Your grade stays the same"); await shot("12-no-flaws-seen", { full: true });

    // Typed, but nothing a photo would show: still none.
    await open("raichu"); await button("Check if it's mint").click();
    for (const question of ["Do you see white on this corner?", "Is there a scratch by the tail?"]) { await see(question); await pick("No"); }
    await see("Anything else you've noticed?"); await page.getByRole("textbox").fill("I bought it from my cousin"); await button("Add this").click();
    await see("Your grade stays the same");

    // Typed about one spot: the photo that shows it comes next. Typed at the end: sun, then zoom.
    await open("raichu"); await button("Check if it's mint").click(); await see("Do you see white on this corner?");
    await type("A tiny white speck right on the corner"); await shot("20-typed-about-spot"); await button("Add this").click(); await shot("21-reading-note", { settle: 300 });
    await page.getByText("Take one zoomed in").waitFor(); await shot("22-zoom-from-note", { settle: 1400 }); await add();
    for (const question of ["Is there a scratch by the tail?"]) { await see(question); await pick("No"); }
    await see("Anything else you've noticed?"); await page.getByLabel("Drop the connection once").evaluate(box => box.click());
    await page.getByRole("textbox").fill("A faint scratch by the tail when I tilt it"); await shot("23-typed-at-the-end"); await button("Add this").click();
    await see("Your note didn't send"); await shot("24-note-error"); await button("Try again").click();
    await page.getByText("Take one in bright sun").waitFor(); await shot("25-sun-from-note", { settle: 1400 }); await add();
    await page.getByText("Now one zoomed in").waitFor(); await page.waitForTimeout(500); await add();
    await see("Not mint"); await shot("26-result-after-notes", { full: true });

    await open("raichu"); await page.getByLabel("Drop the connection once").check(); await button("Check if it's mint").click();
    await see("The questions didn't load"); await shot("13-questions-error"); await button("Try again").click();
    await pick("Yes"); await button(phone ? "Skip" : "Skip this spot").click(); await see("Is there a scratch by the tail?");
    await button("Stop, keep PSA 8").click(); await button("Keep checking").waitFor(); await shot("14-stopped-partway", { full: true });
    await button("Keep checking").click(); await see("Is there a scratch by the tail?"); await pick("Yes"); await add(); await see("This one came out blurry");
    await button(phone ? "Take it again" : "Choose another photo").click(); if (phone) { await page.waitForTimeout(300); await add(); } await see("Anything else you've noticed?");
    await page.getByLabel("Drop the connection once").evaluate(box => box.click()); await nothingElse();
    await see("The final look didn't finish"); await shot("18-final-look-error"); await button("Try again").click(); await see("Your grade stays the same");

    // The AI saw a 9 here: the page shows 8 until the check is finished. Then 10 with the lamp photos, 9 without, 8 with a spot skipped.
    const psa = async grade => assert.equal(await page.locator("strong").filter({ hasText: /^(8|9|10)$/ }).first().textContent(), grade);
    const skip = async () => { await page.waitForTimeout(700); await page.getByRole("button", { name: /^Skip/ }).click(); };
    const begin = async () => { await psa("8"); await button("Check if it's mint").click(); await button(phone ? "Take the photo" : "Choose a photo").waitFor(); };
    await open("blastoise"); await shot("27-first-look-8", { full: true }); await begin(); await shot("28-proof-photo"); await add();
    await see("Do you see a thin line in the holo?"); await pick("No");
    await shot("15-lamp-photo"); await add(); await page.waitForTimeout(1500); await add(); await nothingElse();
    await see("It's mint"); await psa("10"); await shot("16-result-mint", { full: true });
    await button("Grade another card").click(); await begin(); await add();
    await see("Do you see a thin line in the holo?"); await pick("No"); await skip(); await skip(); await nothingElse();
    await see("It earned a 9"); await psa("9"); await shot("17-lamp-skipped", { full: true });
    // Only the skipped photos are asked for again. Skipping them again changes nothing.
    await button("Add the lamp photos").click(); await skip(); await skip(); await see("It earned a 9");
    await button("Add the lamp photos").click(); await page.waitForTimeout(700); await add(); await page.waitForTimeout(1500); await add(); await see("It's mint"); await psa("10");
    await button("Grade another card").click(); await begin(); await skip();
    await see("Do you see a thin line in the holo?"); await pick("No"); await add(); await page.waitForTimeout(1500); await add(); await nothingElse();
    await see("Your grade stays the same"); await psa("8"); await shot("29-spot-skipped", { full: true });
    await button("Grade another card").click(); await begin(); await skip();
    await see("Do you see a thin line in the holo?"); await pick("No"); await skip(); await skip(); await nothingElse();
    await see("Your grade stays the same"); await psa("8"); await shot("30-all-skipped", { full: true });
    await button("Keep checking").click(); await page.waitForTimeout(700); await add(); await page.waitForTimeout(1500); await skip(); await skip(); await see("It earned a 9");
    assert.deepEqual(errors, [], `errors at ${width}`);
    console.log(width, "ok");
    await context.close();
}
await browser.close();
