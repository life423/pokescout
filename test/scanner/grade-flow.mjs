// Exercise the actual Grade component. All camera frames and API responses are synthetic.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "../browser/fixture-server.mjs";
import { areaNotes } from "../../shared/photo-grade.ts";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const allowance = { gradesLeft: 2, unlimited: false, gradesPerSearch: 5, canOpenPack: true };
const retake = { id: "test", status: "retake", retake: { photo: 2, role: "back", problems: ["glare"], advice: "Photograph the back again." } };
const graded = { id: "result", status: "graded", psa: 7, cgc: 7.5, condition: "NM", confidence: "medium",
    card: null, areas: [], summary: "Minor edge wear.", costUsd: null, savedForTraining: false, savedToGrades: true };
async function openGrade(t, mobile, replies = [retake], unavailable = false) {
    const server = await fixtureServer(t);
    const origin = new URL(server.resolvedUrls.local[0]).origin;
    const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu", "--disable-background-networking"] });
    t.after(() => browser.close());
    const page = await browser.newPage({ hasTouch: mobile, isMobile: mobile, reducedMotion: "reduce",
        viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 } });
    page.setDefaultTimeout(6500);
    const posts = [], choices = [], errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === "/api/photo-grade/allowance") return unavailable
            ? route.fulfill({ status: 503, json: { error: "offline" } }) : route.fulfill({ json: allowance });
        if (url.pathname === "/api/photo-grade" && route.request().method() === "POST") {
            posts.push(route.request().postDataJSON().photos);
            choices.push(route.request().postDataJSON().lamp);
            const json = await (replies.shift() ?? retake);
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
        window.paint = (side, brightness = 0, offset = 0) => {
            const box = document.querySelector("video").parentElement.getBoundingClientRect();
            const guide = guideRect(box.width, box.height, "card");
            const k = Math.max(box.width / canvas.width, box.height / canvas.height);
            const w = guide.width / k, h = guide.height / k;
            ctx.fillStyle = "#202020"; ctx.fillRect(0, 0, canvas.width, canvas.height);
            if (side === "marker") {
                ctx.fillStyle = "#eee";
                ctx.fillRect((canvas.width - box.width / k) / 2, 0, .045 * box.width / k, canvas.height);
                return;
            }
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
            for (let y = 45 + offset; y < h - 50; y += 16) {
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
    return { page, posts, choices, errors };
}

const button = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" });
async function prints(page) {
    const data = await page.evaluate(() => ["front", "shift", "back", "extra", "new"].map(side => {
        const canvas = document.createElement("canvas"); canvas.width = 240; canvas.height = 330;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = side === "shift" ? "#ddd" : "#bbb"; ctx.fillRect(0,0,240,330);
        ctx.fillStyle = side === "shift" ? "#777" : "#555";
        for (let i = 0; i < 330; i += 18) {
            if (side === "back") ctx.fillRect(i, 0, 9, 330);
            else if (side === "front" || side === "shift") ctx.fillRect(0, i + (side === "shift" ? 5 : 0), 240, 9);
            else ctx.fillRect(i, i / 2, side === "extra" ? 8 : 12, 20);
        }
        return canvas.toDataURL(side === "shift" ? "image/jpeg" : "image/png").split(",")[1];
    }));
    return data.map((value, i) => ({ name: i + (i === 1 ? ".jpg" : ".png"),
        mimeType: i === 1 ? "image/jpeg" : "image/png", buffer: Buffer.from(value, "base64") }));
}

test("a generic bulk view stays generic through re-upload and a targeted mobile retake", async t => {
    const request = { ...retake, retake: { photo: 3, role: "close-up", problems: ["glare"], advice: "Reduce glare." } };
    const { page, posts, errors } = await openGrade(t, true, [request, graded]);
    const [front, shifted, back, extra, next] = await prints(page);
    const picker = page.locator("input[type=file]");
    await picker.setInputFiles([front, shifted]);
    await page.getByText(/matches the other side/).waitFor();
    assert.ok(await button(page, "Grade my card").first().isDisabled());
    await picker.setInputFiles([back, extra]);
    await button(page, /3\. Close-up 1/).waitFor();
    await button(page, "Grade my card").first().tap();
    await button(page, "Retake close-up 1").tap();
    await page.getByText("Close-up 1 · 3 of 7").waitFor();
    const review = page.getByRole("dialog", { name: "Your photos" });
    await button(page, "Back to your photos").tap();
    assert.equal(await button(review, "Grade my card").count(), 0);
    await button(review, "Add the close-up 1").tap();
    await picker.setInputFiles(extra);
    await page.getByText(/same photo/).waitFor();
    await picker.setInputFiles(next);
    await button(review, "Retake the close-up 1 photo").waitFor();
    await button(review, "Grade my card").tap();
    await page.getByText("Why this grade").waitFor();
    assert.equal(posts.length, 2);
    for (const p of posts) {
        assert.equal(p.capture[2].kind, "close-up");
        assert.ok(!p.capture[2].issues.includes("corner-missing"));
    }
    assert.notEqual(posts[0].closeUps[0], posts[1].closeUps[0]);
    assert.deepEqual(errors, []);
});

test("a bulk view in slot seven keeps the entire visible frame and an unknown target prompts review", async t => {
    const request = { ...retake, retake: { photo: 7, role: "close-up", problems: ["glare"], advice: "Reduce glare." } };
    const unclear = { ...graded, status: "ungradable", psa: null, cgc: null, retake: null, summary: "Show the surface clearly." };
    const { page, posts, errors } = await openGrade(t, true, [request, unclear]);
    const [front, , back, extra, next] = await prints(page);
    await page.locator("input[type=file]").setInputFiles([front, back, extra, next, extra, next, extra]);
    await button(page, "Grade my card").first().tap();
    await button(page, "Retake close-up 5").tap();
    await page.getByText("Close-up 5 · 7 of 7").waitFor();
    await page.locator("video").waitFor();
    // Bright marker on the left of the preview, outside the old hidden card crop.
    await page.evaluate(() => window.paint("marker"));
    await page.waitForTimeout(350);
    await button(page, "Take the close-up 5 photo").tap();
    await button(page, "Grade my card").first().tap();
    await button(page, "Review photos").tap();
    assert.equal(posts[1].capture[6].kind, "close-up");
    const marker = await page.evaluate(async url => {
        const img = new Image(); img.src = url; await img.decode();
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.drawImage(img,0,0,100,100);
        return ctx.getImageData(1,50,1,1).data[0];
    }, posts[1].closeUps[4]);
    assert.ok(marker > 180, String(marker));
    assert.ok(await button(page, "Grade my card").first().isDisabled());
    await page.getByText(unclear.summary).waitFor();
    await button(page, /7\. Close-up 5/).tap();
    await button(page, "Back to your photos").tap();
    assert.ok(await button(page, "Grade my card").first().isDisabled());
    await button(page, "Retake the close-up 5 photo").tap();
    await page.locator("input[type=file]").setInputFiles(next);
    await page.getByRole("dialog", { name: "Your photos" }).waitFor();
    assert.ok(await button(page, "Grade my card").first().isEnabled());
    assert.equal(posts.length, 2);
    assert.deepEqual(errors, []);
});

test("a tiny flaw has its own name and fits every screen", async t => {
    const result = { ...graded, psa: 9, cgc: 9, areas: areaNotes([
        { area: "corners", severity: "trace", detail: "One pinpoint of white at the back top left corner.", photoIndices: [2] },
        { area: "edges", severity: "minor", detail: "Light whitening along the bottom edge of the back.", photoIndices: [2] },
        { area: "surface", severity: "none-visible", detail: "The holo is clean at both angles.", photoIndices: [1] },
        { area: "centering", severity: "trace", detail: "About 57/43 left to right.", photoIndices: [1] },
    ]) };
    const { page, errors } = await openGrade(t, true, [result]);
    const [front, , back] = await prints(page);
    await page.locator("input[type=file]").setInputFiles([front, back]);
    await button(page, "Grade my card").first().tap();
    await page.getByText("Tiny flaw", { exact: true }).first().waitFor();
    assert.equal(await page.getByText("Tiny flaw", { exact: true }).count(), 2);
    await checkLayout(page, "grade-tiny-flaw", [[360,740],[820,1180],[1440,900],[2560,1100],[390,844]]);
    assert.deepEqual(errors, []);
});

test("unreadable answer allows unchanged retry and partly unseen edges cannot show Clean", async t => {
    const result = { ...graded, areas: areaNotes([
        { area: "edges", severity: "none-visible", detail: "Front edges clear.", photoIndices: [1] },
        { area: "edges", severity: "unassessable", detail: "Back edge hidden.", photoIndices: [2] },
    ]) };
    const { page, posts, errors } = await openGrade(t, true, [
        { error: "Try again with the same photos.", code: "GRADE_RESPONSE_INVALID" }, result]);
    const [front, , back] = await prints(page);
    await page.locator("input[type=file]").setInputFiles([front, back]);
    await button(page, "Grade my card").first().tap();
    await page.getByRole("alert").waitFor();
    assert.equal(posts.length, 1);
    assert.ok(await button(page, "Grade my card").first().isEnabled());
    await button(page, "Grade my card").first().tap();
    await page.getByText("Limited view", { exact: true }).waitFor();
    assert.equal(await page.getByText("Clean", { exact: true }).count(), 0);
    assert.ok(await page.getByText("Back edge hidden.").isVisible());
    assert.deepEqual(posts[0], posts[1]);
    assert.deepEqual(errors, []);
});

test("cancel keeps the draft and a late result cannot displace it", async t => {
    const late = Promise.withResolvers();
    t.after(() => late.resolve(graded));
    const { page, posts, errors } = await openGrade(t, true, [late.promise, graded]);
    const [front, , back] = await prints(page);
    await page.locator("input[type=file]").setInputFiles([front, back]);
    const submitted = page.waitForRequest(req => req.method() === "POST");
    await button(page, "Grade my card").first().tap();
    await submitted;
    await button(page, "Cancel").tap();
    await page.getByText("2 of 7 taken").waitFor();
    late.resolve(retake);
    await button(page, "Grade my card").first().tap();
    await page.getByText("Why this grade").waitFor();
    assert.equal(posts.length, 2);
    assert.deepEqual(posts[0], posts[1]);
    assert.deepEqual(errors, []);
});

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
    const { page, posts, errors } = await openGrade(t, true, [retake, { error: "Try again shortly." }, graded]);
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
    await page.evaluate(() => window.paint("front", 13, 7));
    await page.waitForTimeout(1250);
    assert.ok(await page.getByText("Back · 2 of 7").isVisible(), "a stable shift must not fill the back");
    await button(page, /Take the back photo/).tap();
    await page.getByText(/matches the other side/).waitFor();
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
    assert.equal(await button(page, "Done").count(), 0);
    await button(page, /Back to your photos|^Back$/).tap();
    await review.waitFor();
    assert.equal(await button(review, "Grade my card").count(), 0);
    await button(review, "Add the back").tap();
    await page.locator("video").waitFor();
    await page.evaluate(() => window.paint("back", 25));
    await page.waitForTimeout(300);
    await button(page, /Take the back photo/).tap();
    await review.waitFor();
    assert.equal(await review.getByLabel("Notes for the grader").inputValue(), "Check the edge");
    await button(review, "Grade my card").evaluate(b => { b.click(); b.click(); });
    await page.getByRole("alert").waitFor();
    assert.equal(posts.length, 2, "one submission for a double click");
    // The error is in view and focused, not two screens below the top of the guide.
    const alert = await page.getByRole("alert").boundingBox();
    assert.ok(alert.y >= 0 && alert.y + alert.height <= 844 - 90, "error in view above the tab bar: " + JSON.stringify(alert));
    assert.ok(await page.getByRole("alert").evaluate(el => el === document.activeElement));
    await page.getByText("3 of 7 taken").waitFor();
    await button(page, "Grade my card").first().tap();
    await page.getByText("Why this grade").waitFor();
    assert.ok(await page.getByText("7.5", { exact: true }).isVisible());
    assert.equal(posts.length, 3);
    assert.deepEqual(posts[2], posts[1], "a transport failure may retry the same photos");
    await checkLayout(page, "grade-result", [[360,740],[820,1180],[1440,900],[390,844]]);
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
    assert.ok(await button(page, "Grade my card").first().isDisabled());
    assert.equal(posts.length, 0);
    await picker.setInputFiles([back, next]);
    await page.getByText(/may use 1 search/).waitFor();
    await button(page, "Grade my card").first().click();
    await page.getByRole("alert").waitFor();
    await button(page, "Grade my card").first().click();
    await button(page, "Retake back").waitFor();
    const chooser = page.waitForEvent("filechooser");
    await button(page, "Retake back").click();
    await (await chooser).setFiles(back);
    await page.getByText(/different photo|same photo/).first().waitFor();
    assert.ok(await button(page, "Grade my card").first().isDisabled());
    assert.equal(posts.length, 2);
    await picker.setInputFiles(next);
    await button(page, "Grade my card").first().click();
    await button(page, "Retake back").waitFor();
    assert.equal(posts.length, 3);
    assert.deepEqual(posts[0].capture.map(c => c.kind), ["front", "back", "close-up"]);
    assert.equal(posts[0].capture[2].issues.includes("corner-missing"), false);
    assert.equal(posts[1].front, posts[2].front);
    assert.notEqual(posts[1].back, posts[2].back);
    assert.deepEqual(errors, []);
});

const lampAsk = { ...graded, id: "ask", status: "lamp", psa: null, cgc: null, condition: null, areas: [], summary: "Add the two lamp photos to finish this grade.", savedToGrades: false };
const lampLayouts = [[360,740],[390,844],[820,1180],[1440,900],[2560,1300]];

test("a possible 10 asks for two lamp photos on a phone, then grades with them", async t => {
    const { page, posts, errors } = await openGrade(t, true, [lampAsk, { ...graded, psa: 10, cgc: 10 }]);
    const [front, , back] = await prints(page);
    await page.locator("input[type=file]").setInputFiles([front, back]);
    await button(page, "Grade my card").first().tap();
    const heading = page.getByRole("heading", { name: "Two lamp photos for a 10" });
    await heading.waitFor();
    const skip = await button(page, "Finish without them").boundingBox();
    assert.ok(skip.y >= 0 && skip.y + skip.height <= 844, "both buttons in the first screen: " + JSON.stringify(skip));
    await checkLayout(page, "lamp-ask-phone", [[360,740],[820,1180],[390,844]]);
    await button(page, "Take the lamp photos").tap();
    await page.getByText("Lamp on the left · 1 of 2").waitFor();
    await page.locator("video").waitFor();
    assert.equal(await button(page, "Done").count(), 0);
    await page.evaluate(() => window.paint("front", -110));
    await page.waitForTimeout(1200);
    assert.ok(await page.getByText("Lamp on the left · 1 of 2").isVisible(), "a lamp photo never takes itself");
    assert.equal(await page.getByText("No glare").count(), 0);
    await button(page, "Take the left lamp photo").tap();
    await page.getByText("Lamp on the right · 2 of 2").waitFor();
    await button(page, "Back").tap();
    await page.getByText(/One photo is in/).waitFor();
    assert.ok(await page.evaluate(() => window.streams.every(s => !s.active)), "the camera stops between photos");
    await checkLayout(page, "lamp-one-phone", [[390,844]]);
    await button(page, "Take the other photo").tap();
    await page.getByText("Lamp on the right · 2 of 2").waitFor();
    await page.locator("video").waitFor();
    await page.evaluate(() => window.paint("front", -90));
    await page.waitForTimeout(350);
    await button(page, "Take the right lamp photo").tap();
    await button(page, "Finish my grade").waitFor();
    assert.equal(await button(page, "Finish without them").count(), 0);
    await checkLayout(page, "lamp-done-phone", [[360,740],[390,844]]);
    await button(page, "Finish my grade").tap();
    await page.getByText("Why this grade").waitFor();
    assert.deepEqual(posts.map(p => p.capture.map(c => c.kind)), [["front", "back"], ["front", "back", "lamp-left", "lamp-right"]]);
    assert.equal(new Set([posts[1].front, ...posts[1].closeUps]).size, 3);
    assert.deepEqual(errors, []);
});

test("on a computer the lamp photos are chosen as files, a copy is refused, and an error keeps them", async t => {
    const { page, posts, choices, errors } = await openGrade(t, false, [lampAsk, { error: "Try again shortly." }]);
    const [front, , back, extra, next] = await prints(page);
    const picker = page.locator("input[type=file]");
    await picker.setInputFiles([front, back]);
    await button(page, "Grade my card").first().click();
    await button(page, "Choose lamp photos").waitFor();
    await checkLayout(page, "lamp-ask", lampLayouts);
    await picker.setInputFiles([extra, extra]);
    await page.getByRole("alert").getByText(/same photo again/).waitFor();
    await button(page, "Choose the other photo").waitFor();
    await picker.setInputFiles([next]);
    await button(page, "Finish my grade").waitFor();
    await checkLayout(page, "lamp-done", lampLayouts);
    await button(page, "Retake lamp on the left").waitFor();
    await button(page, "Finish my grade").click();
    await page.getByRole("alert").getByText("Try again shortly.").waitFor();
    await button(page, "Finish my grade").waitFor();
    assert.equal(posts[1].closeUps.length, 2);
    assert.deepEqual(choices, ["ask", "ask"]);
    assert.deepEqual(errors, []);
});

test("finishing without the lamp photos says so to the server and shows the grade", async t => {
    const { page, posts, choices, errors } = await openGrade(t, true, [lampAsk, { ...graded, psa: 9, cgc: 9.5 }]);
    const [front, , back] = await prints(page);
    await page.locator("input[type=file]").setInputFiles([front, back]);
    await button(page, "Grade my card").first().tap();
    await button(page, "Finish without them").tap();
    await page.getByText("Why this grade").waitFor();
    assert.deepEqual(choices, ["ask", "skip"]);
    assert.deepEqual(posts[1], posts[0]);
    assert.deepEqual(errors, []);
});

const holderAsk = { ...retake, summary: "Leave the card in its holder and add close-ups of the back's four corners.",
    retake: { problems: ["in-thick-holder"], advice: "Leave the card in its holder and add close-ups of the back's four corners.", photo: 2, role: "back", closeUps: true } };
const backCorners = ["top-left", "top-right", "bottom-left", "bottom-right"].map(corner => "back-corner-" + corner);

test("a card in a holder is asked for four close-ups of the back on a phone, then graded with them", async t => {
    const { page, posts, errors } = await openGrade(t, true, [holderAsk, { ...graded, psa: 7, cgc: 7 }]);
    const [front, , back] = await prints(page);
    await page.locator("input[type=file]").setInputFiles([front, back]);
    await button(page, "Grade my card").first().tap();
    await page.getByRole("heading", { name: "Four close-ups of the back" }).waitFor();
    assert.equal(await page.getByText(/out of (the|its) holder/i).count(), 0);
    await checkLayout(page, "holder-ask-phone", [[360,740],[820,1180],[390,844]]);
    await button(page, "Take the close-ups").tap();
    for (const [index, name] of ["top left", "top right", "bottom left", "bottom right"].entries()) {
        await page.getByText(new RegExp(`Back, ${name} · ${index + 1} of 4`)).waitFor();
        await page.locator("video").waitFor();
        await page.evaluate(i => window.paint("front", -20 * i), index);
        await page.waitForTimeout(350);
        await button(page, `Take the back ${name} photo`).tap();
        if (index === 0) {
            await page.getByText(/Back, top right · 2 of 4/).waitFor();
            await button(page, "Back").tap();
            await page.getByText(/1 of 4 added/).waitFor();
            assert.equal(await button(page, "Finish my grade").count(), 0, "all four are needed");
            await checkLayout(page, "holder-one-phone", [[390,844]]);
            await button(page, "Take the other 3").tap();
        }
    }
    await button(page, "Finish my grade").waitFor();
    await checkLayout(page, "holder-done-phone", [[360,740],[390,844]]);
    await button(page, "Finish my grade").tap();
    await page.getByText("Why this grade").waitFor();
    assert.deepEqual(posts.map(p => p.capture.map(c => c.kind)), [["front", "back"], ["front", "back", ...backCorners]]);
    assert.equal(new Set([posts[1].back, ...posts[1].closeUps]).size, 5);
    assert.deepEqual(errors, []);
});

test("on a computer the back's close-ups are chosen as files, a copy is refused, and a 10 can still ask for the lamp photos", async t => {
    const { page, posts, choices, errors } = await openGrade(t, false, [holderAsk, lampAsk, { ...graded, psa: 9, cgc: 9.5 }]);
    const [front, shift, back, extra, next] = await prints(page);
    const picker = page.locator("input[type=file]");
    await picker.setInputFiles([front, back]);
    await button(page, "Grade my card").first().click();
    await button(page, "Choose the close-ups").waitFor();
    await checkLayout(page, "holder-ask", lampLayouts);
    await picker.setInputFiles([extra, extra]);
    await page.getByRole("alert").getByText(/same photo again/).waitFor();
    await button(page, "Choose the other 3").waitFor();
    await picker.setInputFiles([next, shift, front]);
    await button(page, "Finish my grade").waitFor();
    await button(page, "Retake the top left close-up").waitFor();
    await checkLayout(page, "holder-done", lampLayouts);
    await button(page, "Finish my grade").click();
    await button(page, "Finish without them").click();
    await page.getByText("Why this grade").waitFor();
    assert.deepEqual(posts[2].capture.map(c => c.kind), ["front", "back", ...backCorners], "going on without the lamp keeps the close-ups");
    assert.deepEqual(choices, ["ask", "ask", "skip"]);
    assert.deepEqual(errors, []);
});
