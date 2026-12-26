// Browser walk-through of the guided camera with Chrome's fake camera: every screen at
// 360/390/820/1440/2560, every control clicked, the file fallback, and a sent bundle that
// passes the server-side check. Not part of `npm test` (it needs Chrome); run it with
//   node --import tsx --test test/scanner/browser-check.mjs
// Screenshots land in output/scanner/ (gitignored).
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { fixtureServer } from "../browser/fixture-server.mjs";
import { validateCaptureBundle } from "../../shared/scanner/capture-bundle.ts";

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
    page.setDefaultTimeout(8000);
    await page.route("**/*", route => new URL(route.request().url()).origin === new URL(origin).origin ? route.continue() : route.abort());
    await page.goto(origin + "test/scanner/harness.html");
    await page.evaluate(async props => {
        const { mount } = await import("/test/scanner/harness.jsx");
        mount(props);
    }, props);
    return errors;
}

async function audit(page, name) {
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: width >= 1440 ? 900 : width >= 820 ? 1100 : 780 });
        await page.waitForTimeout(120);
        const overflow = await page.evaluate(() => [...document.querySelectorAll("[role=dialog] *")].filter(el => {
            const box = el.getBoundingClientRect();
            return box.width > 0 && (box.right > innerWidth + 1 || box.left < -1) && getComputedStyle(el).position !== "fixed" && !el.closest("video");
        }).map(el => el.className || el.tagName).slice(0, 3));
        assert.deepEqual(overflow, [], `${name} overflows at ${width}`);
        await page.screenshot({ path: fileURLToPath(new URL(`${name}-${width}.png`, OUT)) });
    }
    await page.setViewportSize({ width: 390, height: 780 });
}

test("guided capture: bare holo card, every step, skip, retake, Done and send", async t => {
    const { origin, browser } = await setup(t);
    const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 780 }, reducedMotion: "reduce", permissions: ["camera"] });
    const page = await context.newPage();
    const errors = await mount(page, origin, { holder: "none", holo: false });

    await page.getByRole("radio", { name: /Nothing, bare card/ }).waitFor();
    await page.getByRole("switch", { name: /Holo/ }).check();
    assert.equal(await page.getByRole("list", { name: "Recommended photos" }).getByRole("listitem").count(), 7);
    await page.getByRole("radio", { name: /Top loader/ }).click();
    assert.equal(await page.getByRole("list", { name: "Recommended photos" }).getByRole("listitem").count(), 2);
    await page.getByRole("radio", { name: /Graded slab/ }).click();
    assert.equal(await page.getByRole("switch", { name: /Holo/ }).count(), 0);
    await page.getByRole("radio", { name: /Nothing, bare card/ }).click();
    await audit(page, "1-setup");

    await page.getByRole("button", { name: "Start" }).click();
    await page.getByText("Front · 1 of 7").waitFor();
    assert.equal(await page.getByRole("button", { name: "Done" }).count(), 0, "no Done before the front");
    assert.equal(await page.getByRole("button", { name: "Skip" }).count(), 0, "the front can't be skipped");
    const shutter = page.getByRole("button", { name: /Take the front photo/ });
    await assertEnabled(shutter);
    // No grey placeholder before the first frame (Android WebView paints one without a poster).
    assert.match(await page.locator("video").getAttribute("poster"), /^data:image\/gif/);
    await page.locator("video[data-playing]").waitFor();
    await audit(page, "2-front");
    // Held sideways, the advice sits beside the guide and leaves the whole frame clear.
    for (const [width, height] of [[667, 375], [917, 412]]) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(400);
        const covered = await page.evaluate(() => {
            const guide = document.querySelector("[data-guide=card], [data-guide]").getBoundingClientRect();
            return [...document.querySelectorAll("[role=dialog] ul[aria-hidden] li")].filter(chip => {
                const box = chip.getBoundingClientRect();
                return box.left < guide.right && box.right > guide.left && box.top < guide.bottom && box.bottom > guide.top;
            }).map(chip => chip.textContent);
        });
        await page.screenshot({ path: fileURLToPath(new URL(`2-front-sideways-${width}.png`, OUT)) });
        assert.ok(await page.locator("[role=dialog] ul[aria-hidden] li").count(), "advice is showing");
        assert.deepEqual(covered, [], `advice covers the frame at ${width}`);
    }
    await page.setViewportSize({ width: 390, height: 780 });
    await shutter.click();
    await page.getByText("Back · 2 of 7").waitFor();
    assert.equal(await page.getByRole("button", { name: "Skip" }).count(), 0, "the back can't be skipped");
    assert.equal(await page.getByRole("button", { name: "Done" }).count(), 0, "no Done before the back");
    await assertEnabled(page.getByRole("button", { name: /Take the back photo/ }));
    await page.getByRole("button", { name: /Take the back photo/ }).click();
    await page.getByText("Front top left corner · 3 of 7").waitFor();
    await audit(page, "3-corner");
    await page.getByRole("button", { name: /Take the top left photo/ }).click();
    for (const step of ["Front top right corner · 4 of 7", "Front bottom left corner · 5 of 7", "Front bottom right corner · 6 of 7"]) {
        await page.getByText(step).waitFor();
        await page.getByRole("button", { name: "Skip" }).click();
    }
    await page.getByText("Tilt under a light · 7 of 7").waitFor();
    await audit(page, "4-tilt");
    await page.getByRole("button", { name: /Take the tilt photo/ }).click();

    await page.getByRole("heading", { name: /photos ready/ }).waitFor();
    await audit(page, "5-review");
    // Retake from review comes back to review.
    await page.getByRole("button", { name: "Retake the top left photo" }).click();
    await page.getByText("Front top left corner · 3 of 7").waitFor();
    await page.getByRole("button", { name: /Take the top left photo/ }).click();
    await page.getByRole("heading", { name: /photos ready/ }).waitFor();
    // A skipped step can still be added, and back keeps every photo.
    await page.getByRole("button", { name: "Take the top right photo" }).click();
    await page.getByRole("button", { name: "Back to your photos" }).click();
    await page.getByRole("heading", { name: "4 photos ready" }).waitFor();
    await page.getByRole("button", { name: "Send 4 photos" }).click();

    const bundle = await page.evaluate(() => window.__bundle);
    const check = validateCaptureBundle(bundle);
    assert.ok(check.ok, check.ok ? "" : check.errors.join("; "));
    assert.deepEqual(bundle.shots.map(shot => shot.kind), ["front", "back", "corner-top-left", "tilt"]);
    assert.equal(bundle.shots[2].retakes, 1);
    assert.equal(bundle.holo, true);
    assert.equal(bundle.client.camera, "live");
    assert.deepEqual(errors, []);
});

test("guided capture: the back is needed, and Escape steps back without losing the front", async t => {
    const { origin, browser } = await setup(t);
    const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 360, height: 760 }, reducedMotion: "reduce", permissions: ["camera"] });
    const page = await context.newPage();
    const errors = await mount(page, origin, { holder: "top-loader", holo: false });
    await page.getByRole("button", { name: "Start" }).click();
    const shutter = page.getByRole("button", { name: /Take the front photo/ });
    await assertEnabled(shutter);
    await shutter.click();
    await page.getByText("Back · 2 of 2").waitFor();
    await audit(page, "6-toploader-back");
    await page.keyboard.press("Escape");
    await page.getByRole("heading", { name: "1 photo ready" }).waitFor();
    await page.getByText("The back is needed too.").waitFor();
    assert.equal(await page.getByRole("button", { name: /^Send/ }).count(), 0);
    await audit(page, "6b-review-needs-back");
    await page.getByRole("button", { name: "Add the back" }).click();
    await assertEnabled(page.getByRole("button", { name: /Take the back photo/ }));
    await page.getByRole("button", { name: /Take the back photo/ }).click();
    await page.getByRole("button", { name: "Send 2 photos" }).click();
    const bundle = await page.evaluate(() => window.__bundle);
    assert.ok(validateCaptureBundle(bundle).ok);
    assert.equal(bundle.throughHolder, true);
    assert.deepEqual(bundle.skipped, []);
    assert.deepEqual(errors, []);
});

test("guided capture: the tilt turns green once the foil shines in color, and nobody waits for a shine that never comes", async t => {
    const { origin, browser } = await setup(t);
    const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 780 }, reducedMotion: "reduce", permissions: ["camera"] });
    const page = await context.newPage();
    // A camera showing a drawn card: its front, its back, or its front tilted so blue foil lights up, far from white.
    await page.addInitScript(() => {
        window.scene = "front";
        navigator.mediaDevices.getUserMedia = async () => {
            const canvas = Object.assign(document.createElement("canvas"), { width: 720, height: 1280 }), draw = canvas.getContext("2d");
            window.setInterval(() => {
                draw.fillStyle = "#222"; draw.fillRect(0, 0, 720, 1280);
                for (let i = 0; i < 700; i++) {
                    draw.fillStyle = `hsl(${(window.scene === "back" ? i * 71 : i * 37) % 360} 45% ${35 + i % 3 * 8}%)`;
                    draw.fillRect(80 + i * 53 % 540, 230 + i * (window.scene === "back" ? 61 : 97) % 800, 26, 20);
                }
                if (window.scene === "tilt") { draw.fillStyle = "rgb(110 170 255 / .7)"; draw.fillRect(130, 330, 420, 260); }
                draw.fillStyle = `rgb(0 0 ${Date.now() % 200})`; draw.fillRect(0, 0, 4, 4);
            }, 60);
            return canvas.captureStream(20);
        };
    });
    const errors = await mount(page, origin, { holder: "none", holo: true });
    await page.getByRole("button", { name: "Start" }).click();
    for (const side of ["front", "back"]) {
        await page.evaluate(scene => { window.scene = scene; }, side);
        const shutter = page.getByRole("button", { name: new RegExp(`Take the ${side} photo`) });
        await assertEnabled(shutter);
        await page.waitForTimeout(300);
        await shutter.click();
    }
    await page.evaluate(() => { window.scene = "front"; });
    for (let corner = 0; corner < 4; corner++) { await page.getByText(new RegExp(`${corner + 3} of 7`)).waitFor(); await page.getByRole("button", { name: "Skip" }).click(); }
    const chip = text => page.locator("[role=dialog] ul[aria-hidden] li").filter({ hasText: text });
    const shot = name => page.screenshot({ path: fileURLToPath(new URL(`${name}-390.png`, OUT)) });
    await chip("No shine yet").waitFor();
    await page.getByText("Keep tilting until the foil shines.").waitFor();
    await shot("4b-tilt-waiting");
    await page.evaluate(() => { window.scene = "tilt"; });
    await chip("Foil is shining").waitFor();
    assert.equal(await chip("No shine yet").count(), 0);
    await page.getByText("Tilt until the foil shines, then take the photo.").waitFor();
    await shot("4c-tilt-shining");
    await page.evaluate(() => { window.scene = "front"; });
    await page.getByText("Can't get it to shine? Take the photo anyway.").waitFor({ timeout: 10_000 });
    assert.equal(await chip("No shine yet").count(), 0, "it stops asking");
    await shot("4d-tilt-anyway");
    await page.getByRole("button", { name: /Take the tilt photo/ }).click();
    await page.getByRole("heading", { name: /photos ready/ }).waitFor();
    assert.deepEqual(errors, []);
});

test("guided capture: a hand-held phone takes the front and the blue back by itself, never the same side twice, and says what is in the way", async t => {
    const { origin, browser } = await setup(t);
    const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, reducedMotion: "reduce", permissions: ["camera"] });
    const page = await context.newPage();
    // A drawn card on a brown table about as dark as its back, sliding a little all the time like a hand does.
    await page.addInitScript(() => {
        window.scene = { side: "front", drift: 1, speed: 1, zoom: 1, right: 0 };
        navigator.mediaDevices.getUserMedia = async () => {
            const { guideRect } = await import("/client/src/components/scanner/frames.ts");
            const canvas = Object.assign(document.createElement("canvas"), { width: 720, height: 1280 }), draw = canvas.getContext("2d");
            let at = 0;
            window.setInterval(() => {
                at += .06 * window.scene.speed;
                const box = document.querySelector("video")?.parentElement.getBoundingClientRect() ?? { width: 390, height: 556 };
                const k = Math.max(box.width / 720, box.height / 1280), guide = guideRect(box.width, box.height, "card"), { side, drift, zoom, right } = window.scene;
                const w = guide.width / k * .97, h = guide.height / k * .97;
                draw.fillStyle = "#4a3a30"; draw.fillRect(0, 0, 720, 1280);
                draw.save();
                draw.translate(360 + Math.sin(at * 1.7) * 9 * drift + right, 640 + Math.cos(at * 1.3) * 9 * drift); draw.rotate(.02); draw.scale(zoom, zoom);
                const blue = side === "back";
                draw.fillStyle = blue ? "#22406f" : "#e8c832"; draw.beginPath(); draw.roundRect(-w / 2, -h / 2, w, h, w * .05); draw.fill();
                draw.beginPath(); draw.rect(-w * .44, -h * .455, w * .88, h * .91); draw.clip();
                for (let i = 0; i < 500; i++) {
                    draw.fillStyle = blue ? `hsl(${205 + i % 30} 50% ${30 + i * 7 % 45}%)` : `hsl(${i * 37 % 60} 60% ${40 + i % 4 * 10}%)`;
                    draw.fillRect(-w / 2 + i * (blue ? 71 : 53) % w, -h / 2 + i * (blue ? 43 : 97) % h, w * .09, w * .06);
                }
                if (blue) { draw.fillStyle = "#c33"; draw.beginPath(); draw.arc(0, 0, w * .22, 0, 7); draw.fill(); }
                draw.restore();
            }, 40);
            return canvas.captureStream(25);
        };
    });
    const errors = await mount(page, origin, { holder: "none", holo: false });
    const shot = name => page.screenshot({ path: fileURLToPath(new URL(`${name}-390.png`, OUT)) });
    const says = text => page.locator("[role=status]").filter({ hasText: text }).waitFor();
    const set = scene => page.evaluate(next => Object.assign(window.scene, next), scene);
    // Shaking fast but staying inside the guide, so every look finds the whole card moving, on a busy computer too.
    await set({ drift: 2.5, speed: 5 });
    await page.getByRole("button", { name: "Start" }).click();
    await says("Hold still for a moment.");
    await page.getByText("Front · 1 of 6").waitFor();
    await set({ drift: 0, speed: 1, right: 44 });
    await says(/Can't see the card's right edge/);
    await shot("5b-auto-edge");
    await page.waitForTimeout(1200);
    await page.getByText("Front · 1 of 6").waitFor();
    await set({ drift: 1, right: 0 });
    await page.getByText("Back · 2 of 6").waitFor({ timeout: 4000 });
    // Still the front, reframed: it asks for the other side and takes nothing.
    await set({ zoom: .94 });
    await says("Turn the card over to show the back.");
    await page.waitForTimeout(1500);
    await page.getByText("Back · 2 of 6").waitFor();
    await shot("5c-auto-turn-over");
    await set({ side: "back", zoom: 1 });
    await page.getByText("3 of 6").waitFor({ timeout: 4000 });
    await page.getByRole("button", { name: "Done" }).click();

    // The × takes a photo away, and Undo puts the same one back.
    const review = page.getByRole("dialog", { name: "Your photos" });
    await review.getByRole("heading", { name: "2 photos ready" }).waitFor();
    const before = await review.getByRole("button", { name: "Retake the back photo" }).locator("img").getAttribute("src");
    const cross = review.getByRole("button", { name: "Remove back" }), touch = await cross.boundingBox();
    assert.ok(touch.width >= 44 && touch.height >= 44);
    const frontCross = await review.getByRole("button", { name: "Remove front" }).boundingBox();
    const backPhoto = await review.getByRole("button", { name: "Retake the back photo" }).boundingBox();
    assert.ok(frontCross.x + frontCross.width <= backPhoto.x + .5, "the front's × must not reach over the back photo");
    await audit(page, "5d-review-remove");
    await cross.click();
    await review.getByText("Back photo removed").waitFor();
    assert.equal(await review.getByRole("button", { name: /^Send/ }).count(), 0, "the back is needed");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Undo");
    await audit(page, "5e-review-undo");
    await review.getByRole("button", { name: "Undo" }).click();
    assert.equal(await review.getByRole("button", { name: "Retake the back photo" }).locator("img").getAttribute("src"), before);
    assert.equal(await review.getByText("Back photo removed").count(), 0);
    await review.getByRole("button", { name: "Send 2 photos" }).click();
    const bundle = await page.evaluate(() => window.__bundle);
    assert.ok(validateCaptureBundle(bundle).ok);
    assert.deepEqual(bundle.shots.map(item => item.source), ["camera-auto", "camera-auto"]);
    assert.deepEqual(errors, []);
});

test("guided capture: slab label with a cert number", async t => {
    const { origin, browser } = await setup(t);
    const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 780 }, reducedMotion: "reduce", permissions: ["camera"] });
    const page = await context.newPage();
    const errors = await mount(page, origin, { holder: "slab" });
    await page.getByRole("button", { name: "Start" }).click();
    await page.getByText("Slab label · 1 of 3").waitFor();
    await page.getByLabel("Cert number (optional)").fill("4821 3907");
    await audit(page, "7-slab-label");
    await assertEnabled(page.getByRole("button", { name: /Take the label photo/ }));
    await page.getByRole("button", { name: /Take the label photo/ }).click();
    await page.getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "Send 1 photo" }).click();
    const bundle = await page.evaluate(() => window.__bundle);
    assert.ok(validateCaptureBundle(bundle).ok);
    assert.deepEqual(bundle.slab, { certNumber: "48213907", grader: null });
    assert.deepEqual(errors, []);
});

test("guided capture: desktop and a refused camera fall back to picking a photo, inside the page", async t => {
    const { origin, browser } = await setup(t);
    const jpeg = await (async () => {
        const page = await browser.newPage();
        const data = await page.evaluate(() => {
            const canvas = document.createElement("canvas"); canvas.width = 630; canvas.height = 880;
            const context = canvas.getContext("2d");
            context.fillStyle = "#283044"; context.fillRect(0, 0, 630, 880);
            for (let i = 0; i < 400; i++) { context.fillStyle = `hsl(${i * 37 % 360} 70% 60%)`; context.fillRect(i * 13 % 600, i * 29 % 860, 18, 6); }
            const front = canvas.toDataURL("image/jpeg", 0.9).split(",")[1];
            context.fillStyle = "#98c"; context.fillRect(20, 20, 400, 600);
            return [front, canvas.toDataURL("image/jpeg", 0.9).split(",")[1]];
        });
        await page.close();
        return data.map(s => Buffer.from(s, "base64"));
    })();
    const desktop = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" })).newPage();
    const errors = await mount(desktop, origin, { holder: "none" });
    await desktop.getByRole("button", { name: "Start" }).click();
    await desktop.getByText("Add a photo of the front").waitFor();
    await audit(desktop, "8-desktop-file");
    const popups = [];
    desktop.context().on("page", page => popups.push(page.url()));
    await desktop.locator("input[type=file]").setInputFiles({ name: "front.jpg", mimeType: "image/jpeg", buffer: jpeg[0] });
    await desktop.getByText("Back · 2 of 6").waitFor();
    await desktop.locator("input[type=file]").setInputFiles({ name: "back.jpg", mimeType: "image/jpeg", buffer: jpeg[0] });
    await desktop.getByText(/matches the other side/).waitFor();
    await desktop.locator("input[type=file]").setInputFiles({ name: "back.jpg", mimeType: "image/jpeg", buffer: jpeg[1] });
    await desktop.getByText("Front top left corner · 3 of 6").waitFor();
    await desktop.getByRole("button", { name: "Done" }).click();
    await desktop.getByRole("button", { name: "Send 2 photos" }).click();
    const bundle = await desktop.evaluate(() => window.__bundle);
    assert.ok(validateCaptureBundle(bundle).ok);
    assert.equal(bundle.client.camera, "file");
    assert.equal(bundle.shots[0].quality.metrics.sidesFound, null);
    assert.deepEqual(popups, [], "nothing opened a new window");
    assert.deepEqual(errors, []);

    // A phone that refused the camera gets the camera-app fallback.
    const phone = await (await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 780 }, reducedMotion: "reduce" })).newPage();
    await phone.addInitScript(() => {
        const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        window.asked = 0;
        navigator.mediaDevices.getUserMedia = wanted => { window.asked++; return window.allowed ? real(wanted) : Promise.reject(Object.assign(new Error("denied"), { name: "NotAllowedError" })); };
    });
    await mount(phone, origin, { holder: "none" });
    await phone.getByRole("button", { name: "Start" }).click();
    await phone.getByText("Camera access is off").waitFor();
    await audit(phone, "9-camera-refused");
    // Upload opens the photo library; only the camera app button asks for a new photo.
    const picker = async name => {
        const [chooser] = await Promise.all([phone.waitForEvent("filechooser"), phone.getByRole("button", { name }).click()]);
        return chooser.element().getAttribute("capture");
    };
    assert.equal(await picker("Use my camera app"), "environment");
    assert.equal(await picker("Upload"), null);
    // Asking again without having allowed it says so, and once it's allowed the camera opens with the shutter ready.
    const again = phone.getByRole("button", { name: "Try the camera again" });
    await again.click();
    await phone.getByText("Camera access is still off").waitFor();
    assert.equal(await again.evaluate(button => button === document.activeElement), true, "the button keeps its place");
    await phone.evaluate(() => { window.allowed = true; });
    await again.click();
    await phone.locator("video[data-playing]").waitFor();
    assert.equal(await again.count(), 0);
    assert.equal(await phone.evaluate(() => window.asked), 3);
    await assertEnabled(phone.getByRole("button", { name: /Take the front photo/ }));
    // Upload with the camera live is the library too.
    assert.equal(await picker("Upload"), null);

    // In the Android app a refused camera also stops the camera app from opening, so that button only shows for other failures.
    for (const [reason, title, shown] of [["NotAllowedError", "Camera access is off", 0], ["NotReadableError", "The camera couldn't start", 1]]) {
        const app = await (await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 780 }, reducedMotion: "reduce" })).newPage();
        await app.addInitScript(name => {
            window.Capacitor = { isNativePlatform: () => true };
            navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error("refused"), { name }));
        }, reason);
        await mount(app, origin, { holder: "none" });
        await app.getByRole("button", { name: "Start" }).click();
        await app.getByText(title, { exact: true }).waitFor();
        assert.equal(await app.getByRole("button", { name: "Use my camera app" }).count(), shown);
        assert.equal(await app.getByText(/take the photo with your camera app/).count(), shown);
        assert.equal(await app.getByText(/Or upload a photo\./).count(), 1 - shown);
        await audit(app, shown ? "9b-app-camera-failed" : "9a-app-camera-refused");
        await app.close();
    }
});

async function assertEnabled(locator) {
    await locator.waitFor();
    for (let i = 0; i < 50 && await locator.isDisabled(); i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(await locator.isDisabled(), false);
}
