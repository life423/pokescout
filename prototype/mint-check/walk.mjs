// Walks every state of the prototype at every width, saving a picture of each and failing on overflow, small
// buttons, clipped controls or page errors: node prototype/mint-check/walk.mjs <built html> <pictures folder> [one width]
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const [, , page_, out, only] = process.argv, SIZES = [[360, 740], [390, 844], [820, 1180], [1440, 900], [2560, 1300]].filter(([width]) => !only || width === Number(only));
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
            for (const control of scope.querySelectorAll("button, h2")) {
                const box = control.getBoundingClientRect(), name = control.textContent || control.getAttribute("aria-label");
                if (!box.width) continue;
                if (control.tagName === "BUTTON" && box.height < 44) wide.push(`small: ${name} ${box.height}`);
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

    await open("ninetales"); await shot("01-worn-card-nothing-extra", { full: true });
    assert.equal(await page.getByText("could be mint").count(), 0);
    await open("raichu"); await shot("02-could-be-mint", { full: true });
    await button("Check if it's mint").click(); await shot("03-loading", { settle: 350 });
    await page.getByRole("heading", { name: "Do you see white on this corner?" }).waitFor(); await shot("04-whole-card", { settle: 150 }); await shot("05-question", { settle: 1500 });
    await button("Yes").click(); await shot("06-close-up");
    await add(); if (!phone) await shot("07-checking-photo", { settle: 250 });
    await page.getByRole("heading", { name: "Any white along this edge?" }).waitFor(); await button("Not sure").click(); await page.waitForTimeout(400); await add();
    await page.getByRole("heading", { name: "Is there a scratch by the tail?" }).waitFor(); await shot("08-holo-question", { settle: 1500 });
    await button("Yes").click(); await page.waitForTimeout(400); await add();
    await page.getByRole("heading", { name: "This one came out blurry" }).waitFor(); await shot("09-poor-photo");
    await button(phone ? "Take it again" : "Choose another photo").click(); if (phone) { await page.waitForTimeout(300); await add(); }
    await page.getByRole("heading", { name: "Taking the final look…" }).waitFor(); await shot("10-final-look", { settle: 500 });
    await page.getByRole("heading", { name: "Near mint, not mint" }).waitFor(); await shot("11-result-not-mint", { full: true });

    await open("raichu"); await button("Check if it's mint").click();
    for (const _ of [1, 2, 3]) { await button("No").click(); await page.waitForTimeout(500); }
    await page.getByRole("heading", { name: "Your grade stays the same" }).waitFor(); await shot("12-no-flaws-seen", { full: true });

    await open("raichu"); await page.getByLabel("Drop the connection once").check(); await button("Check if it's mint").click();
    await page.getByRole("heading", { name: "The questions didn't load" }).waitFor(); await shot("13-questions-error"); await button("Try again").click();
    await button("Yes").click(); await page.waitForTimeout(400); await button(phone ? "Skip" : "Skip this spot").click(); await page.getByRole("heading", { name: "Any white along this edge?" }).waitFor();
    await button("Stop, keep PSA 8").click(); await button("Keep checking").waitFor(); await shot("14-stopped-partway", { full: true });
    await page.getByLabel("Drop the connection once").check(); await button("Keep checking").click(); await button("Yes").click(); await page.waitForTimeout(400); await add();
    await page.getByRole("heading", { name: "Is there a scratch by the tail?" }).waitFor(); await button("No").click();
    await page.getByRole("heading", { name: "The final look didn't finish" }).waitFor(); await shot("18-final-look-error"); await button("Try again").click();
    await page.getByRole("heading", { name: "Near mint, not mint" }).waitFor();

    await open("blastoise"); await button("Check if it's mint").click(); await button("No").click(); await page.waitForTimeout(500);
    await page.getByRole("heading", { name: "Do you see a thin line in the holo?" }).waitFor(); await button("No").click(); await page.waitForTimeout(500);
    await shot("15-lamp-photo"); await add(); await page.waitForTimeout(1500); await add();
    await page.getByRole("heading", { name: "It's mint" }).waitFor(); await shot("16-result-mint", { full: true });
    await button("Grade another card").click(); await page.getByLabel("Drop the connection once").check(); await button("Check if it's mint").click();
    await page.getByRole("heading", { name: "The questions didn't load" }).waitFor(); await button("Try again").click(); await button("Not sure").click(); await page.waitForTimeout(400); await add();
    await page.getByRole("heading", { name: "Do you see a thin line in the holo?" }).waitFor(); await button("No").click(); await page.waitForTimeout(600);
    await button(phone ? "Skip" : "Skip this spot").click(); await page.waitForTimeout(600); await button(phone ? "Skip" : "Skip this spot").click();
    await page.getByRole("heading", { name: "Your grade stays the same" }).waitFor(); await shot("17-lamp-skipped", { full: true });
    assert.deepEqual(errors, [], `errors at ${width}`);
    console.log(width, "ok");
    await context.close();
}
await browser.close();
