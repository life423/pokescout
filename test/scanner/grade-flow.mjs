// Exercise the actual Grade component. All camera frames and API responses are synthetic.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "../browser/fixture-server.mjs";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const allowance = { gradesLeft: 2, unlimited: false, gradesPerSearch: 5, canOpenPack: true };
const retake = { id: "test", status: "retake", retake: { photo: 2, role: "back", problems: ["glare"], advice: "Photograph the back again." } };
async function openGrade(t, mobile, replies = [retake], unavailable = false) {
    const server = await fixtureServer(t);
    const origin = new URL(server.resolvedUrls.local[0]).origin;
    const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu", "--disable-background-networking"] });
    t.after(() => browser.close());
    const page = await browser.newPage({ hasTouch: mobile, isMobile: mobile, reducedMotion: "reduce",
        viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 } });
    page.setDefaultTimeout(6500);
    const posts = [], errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === "/api/photo-grade/allowance") return unavailable
            ? route.fulfill({ status: 503, json: { error: "offline" } }) : route.fulfill({ json: allowance });
        if (url.pathname === "/api/photo-grade" && route.request().method() === "POST") {
            posts.push(route.request().postDataJSON().photos);
            const json = replies.shift() ?? retake;
            return route.fulfill({ json, status: json.error ? 502 : 200 });
        }
        if (url.pathname.startsWith("/api/")) { errors.push(url.pathname); return route.abort(); }
        return route.continue();
    });
    await page.goto(origin + "/test/scanner/grade-harness.html");
    await page.evaluate(async () => {
        const { guideRect } = await import("/client/src/components/scanner/frames.ts");
        const canvas = document.createElement("canvas");
        canvas.width = 780; canvas.height = 1200;
        const ctx = canvas.getContext("2d");
        window.paint = (side, brightness = 0) => {
            const box = document.querySelector("video").parentElement.getBoundingClientRect();
            const guide = guideRect(box.width, box.height, "card");
            const k = Math.max(box.width / canvas.width, box.height / canvas.height);
            const w = guide.width / k, h = guide.height / k;
            ctx.fillStyle = "#202020"; ctx.fillRect(0, 0, canvas.width, canvas.height);
            if (side === "stripes") {
                ctx.fillStyle = "#aaa";
                for (let x = 0; x < 780; x += 30) ctx.fillRect(x, 0, 15, 1200);
                return;
            }
            ctx.save();
            ctx.translate((canvas.width - w) / 2, (canvas.height - h) / 2);
            // Both sides have identical light and dark levels. Only the print pattern changes.
            const level = 210 + brightness;
            ctx.fillStyle = "rgb(" + [level,level,level] + ")"; ctx.fillRect(0, 0, w, h);
            for (let y = 45; y < h - 50; y += 16) {
                ctx.fillStyle = "rgb(" + [1,2,3].map(() => 110 + brightness) + ")";
                if (side === "front") ctx.fillRect(50, y, w - 100, 7);
                else if (y < w - 45) ctx.fillRect(y, 45, 7, h - 90);
            }
            ctx.restore();
        };
        // Keep delivering stationary frames even when React mounts a fresh video.
        setInterval(() => ctx.clearRect(0, 0, 1, 1), 60);
        window.streams = [];
        Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: async () => {
            const s = canvas.captureStream(15);
            window.streams.push(s);
            return s;
        } } });
        (await import("/test/scanner/real-grade.jsx")).mount();
    });
    return { page, posts, errors };
}

const button = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" });
async function checkLayout(page, name, sizes) {
    for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const audit = await page.evaluate(() => {
            const root = document.querySelector("[role=dialog]") || document.documentElement;
            return [root.scrollWidth - root.clientWidth, ...[...root.querySelectorAll("button")].filter(b => {
                const r = b.getBoundingClientRect();
                return r.width && (r.width < 43 || r.height < 43 || r.left < -1 || r.right > innerWidth + 1);
            }).map(b => b.getAttribute("aria-label") || b.textContent)];
        });
        assert.deepEqual(audit, [0], name + " at " + width);
        if (name === "grade-corner" && width > height) assert.ok((await page.locator("video").boundingBox()).height > 220);
        if (process.env.GRADE_FIXTURE_OUTPUT) {
            await mkdir(process.env.GRADE_FIXTURE_OUTPUT, { recursive: true });
            await page.screenshot({ path: path.join(process.env.GRADE_FIXTURE_OUTPUT, name + "-" + width + ".png") });
        }
    }
}

test("Grade waits for a changed face, reviews once, submits once and returns a requested back to review", async t => {
    const { page, posts, errors } = await openGrade(t, true);
    const start = button(page, "Start the photo guide");
    await start.waitFor();
    const bounds = await start.boundingBox();
    assert.ok(bounds.y + bounds.height <= 844, "start action in the first viewport");
    await start.tap();
    await page.locator("video").waitFor();
    await page.evaluate(() => window.paint("front"));
    await page.getByText("Back · 2 of 7").waitFor();
    await page.waitForTimeout(1100);
    assert.ok(await page.getByText("Back · 2 of 7").isVisible(), "stationary front must not fill back");
    for (const change of [12, -22]) {
        await page.evaluate(value => window.paint("front", value), change);
        await page.waitForTimeout(1150);
        assert.ok(await page.getByText("Back · 2 of 7").isVisible(), "lighting alone must not trigger the back");
    }
    await page.evaluate(() => window.paint("back"));
    const review = page.getByRole("dialog", { name: "Your photos" });
    await review.waitFor();
    assert.equal(posts.length, 0);
    assert.ok(await page.evaluate(() => window.streams.every(s => !s.active)));
    await checkLayout(page, "grade-review", [[360,740],[820,1180],[1440,900],[2560,1100],[390,844]]);
    for (let i = 0; i < 14; i++) {
        await page.keyboard.press("Tab");
        assert.ok(await review.evaluate(el => el.contains(document.activeElement)));
    }
    await button(review, "Take the top left photo").tap();
    await page.locator("video").waitFor();
    await page.evaluate(() => window.paint("stripes"));
    await page.getByText(/Show both edges/).first().waitFor();
    await checkLayout(page, "grade-corner", [[844,390],[390,844]]);
    await button(page, "Take the top left photo").tap();
    await review.getByText(/Show both edges/).filter({ visible: true }).waitFor();
    await review.getByLabel("Notes for the grader").fill("Check the edge");
    await button(review, "Grade my card").tap();
    await button(page, "Retake back").waitFor();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].notes, "Check the edge");
    assert.notEqual(posts[0].front, posts[0].back);
    assert.deepEqual(posts[0].capture.map(c => c.kind), ["front", "back", "corner-top-left"]);
    assert.ok(posts[0].capture[2].issues.includes("corner-missing"));
    await button(page, "Retake back").tap();
    await page.locator("video").waitFor();
    await page.evaluate(() => window.paint("back", 25));
    await page.waitForTimeout(300);
    await button(page, /Take the back photo/).tap();
    await review.waitFor();
    assert.equal(await review.getByLabel("Notes for the grader").inputValue(), "Check the edge");
    await button(review, "Close camera").tap();
    assert.equal(posts.length, 1);
    await page.getByText("3 of 7 taken").waitFor();
    await button(page, "Grade my card").tap();
    await button(page, "Retake back").waitFor();
    assert.equal(posts.length, 2);
    assert.equal(posts[0].front, posts[1].front);
    assert.notEqual(posts[0].back, posts[1].back);
    assert.deepEqual(posts[0].closeUps, posts[1].closeUps);
    assert.deepEqual(errors, []);
});

test("desktop duplicate uploads, server failure, retry and result retake preserve the correct slots", async t => {
    const { page, posts, errors } = await openGrade(t, false, [{ error: "Try again shortly." }, retake], true);
    await button(page, "Choose photos").waitFor();
    const files = await page.evaluate(() => ["#aaa","#555","#eee"].map(color => {
        const canvas = document.createElement("canvas"); canvas.width = 240; canvas.height = 330;
        const ctx = canvas.getContext("2d"); ctx.fillStyle = color; ctx.fillRect(0,0,240,330);
        return canvas.toDataURL().split(",")[1];
    }));
    const [front, back, next] = files.map((value, i) => ({ name: i + ".png", mimeType: "image/png", buffer: Buffer.from(value, "base64") }));
    const picker = page.locator("input[type=file]");
    await picker.setInputFiles([front, front]);
    await page.getByRole("alert").waitFor();
    assert.ok(await button(page, "Grade my card").isDisabled());
    assert.equal(posts.length, 0);
    await picker.setInputFiles([back, next]);
    await page.getByText(/may use 1 search/).waitFor();
    await button(page, "Grade my card").click();
    await page.getByRole("alert").waitFor();
    await button(page, "Grade my card").click();
    await button(page, "Retake back").waitFor();
    const chooser = page.waitForEvent("filechooser");
    await button(page, "Retake back").click();
    await (await chooser).setFiles(next);
    await button(page, "Grade my card").click();
    await button(page, "Retake back").waitFor();
    assert.equal(posts.length, 3);
    assert.deepEqual(posts[0].capture.map(c => c.kind), ["front", "back", "close-up"]);
    assert.equal(posts[0].capture[2].issues.includes("corner-missing"), false);
    assert.equal(posts[1].front, posts[2].front);
    assert.notEqual(posts[1].back, posts[2].back);
    assert.deepEqual(errors, []);
});
