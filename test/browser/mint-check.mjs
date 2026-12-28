// The closer look, walked in the real app against the real grading routes. Only the AI's answers are written here.
// It walks a phone and a computer; MINT_WIDTH=2560 walks that width instead, one of the six in SIZES.
// MINT_OUT=<folder> saves a picture of every step; MINT_PHOTOS=<folder> uses real card
// photos (<card>-front.jpg, -back.jpg, -top-left.jpg ...) in place of drawn ones. Real photos stay out of the public repository.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import { first, graded, look, mintApp, sees } from "../fixtures/mint-app.ts";
import { fixtureServer } from "./fixture-server.mjs";
import { PHOTO_GRADES_SHOWN } from "../../shared/photo-grades.ts";

const { MINT_OUT: out, MINT_PHOTOS: photos, MINT_CARD: card = "blastoise" } = process.env;
const SIZES = [[360, 740], [390, 844], [820, 1180], [1440, 900], [1920, 960], [2560, 1300]].filter(([width]) => process.env.MINT_WIDTH ? width === Number(process.env.MINT_WIDTH) : [390, 1440].includes(width));
const CORNERS = ["top left", "top right", "bottom right", "bottom left"].map(corner => `Back, ${corner} corner`), LINE = "Is there a line in the holo?";
const boxes = { front: { x: .14, y: .129, width: .72, height: .742 }, back: { x: .143, y: .111, width: .714, height: .776 } };
const seen = change => first({ cardBox: boxes, ...change });
const NICK = { 3: { sees: "flaw", found: "A small white nick", x: .4, y: .6 } };

const PRINTING = { catalogId: "sample", name: "Blastoise", set: "Base Set", number: "2/102", finish: "holo", edition: "unlimited", firstEdition: false, language: "en", image: null };
const SALES = Array.from({ length: 12 }, (_, i) => ({ id: `${i}`, counted: true, condition: "NM", title: "Sample 2/102 Holo", price: 240 - i * 3, soldOn: `2026-12-${20 - i}`, url: `https://example.invalid/${i}` }));
const VALUE = { printing: PRINTING, tcgplayer: [{ condition: "NM", price: 246 }, { condition: "LP", price: 171 }], target: { kind: "raw", condition: "NM" }, sales: SALES, salesCoverage: { sampled: 60, complete: true },
    anyConditionSaleIds: [], mix: { NM: 1 }, estimate: { price: 231, salesUsed: 12, inCondition: 12, windowDays: 30 }, checkedAt: "2026-12-20T00:00:00Z" };

async function walk(t, [width, height], name, setup, steps) {
    const phone = width < 900, app = await mintApp(setup), server = await fixtureServer(t), origin = new URL(server.resolvedUrls.local[0]).origin;
    const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu"] });
    t.after(async () => { await browser.close(); app.close(); });
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone, deviceScaleFactor: out && width < 500 ? 2 : 1 });
    const page = await context.newPage(), errors = [], state = { offline: false, calls: [], pricing: [], printings: [] };
    page.setDefaultTimeout(7000);
    page.on("pageerror", error => { errors.push(error.message); });
    await page.route("**/*", async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== origin) return url.protocol === "data:" || url.protocol === "blob:" ? route.continue() : route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>' });
        if (/^\/api\/(photo-grade|my-grades)/.test(url.pathname)) {
            if (request.method() === "POST") state.calls.push(url.pathname.split("/")[4] ?? "grade");
            if (state.offline && request.method() === "POST") { state.offline = false; return route.fulfill({ status: 502, json: { error: "Try again in a moment." } }); }
            if (request.method() === "POST") await page.waitForTimeout(state.slow ?? 0);
            const reply = await fetch(app.base + url.pathname, { method: request.method(), headers: { "content-type": "application/json" }, body: request.postData() ?? undefined });
            return route.fulfill({ status: reply.status, contentType: reply.headers.get("content-type"), body: Buffer.from(await reply.arrayBuffer()) });
        }
        if (url.pathname === "/api/value/printings") {
            state.printings.push(request.postDataJSON());
            return route.fulfill({ json: { options: [{ ...PRINTING, catalogId: "other", set: "Base Set 2", number: "2/130" }, PRINTING] } });
        }
        if (url.pathname === "/api/value") state.pricing.push(request.postDataJSON());
        if (url.pathname === "/api/value/prices") return route.fulfill({ json: { printing: PRINTING, tcgplayer: VALUE.tcgplayer } });
        if (url.pathname === "/api/value") return route.fulfill({ contentType: "application/x-ndjson", body: `${JSON.stringify({ value: { ...VALUE, sold: [] } })}\n${JSON.stringify({ sold: [] })}\n` });
        if (url.pathname.startsWith("/api/value/")) return route.fulfill({ json: { days: [] } });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { mode: "off", zip: "12345", signInRequired: true, searches: null, available: true, costUsd: 0, flips: true, isAdmin: false, options: [],
            account: { email: "tester@example.com", name: "Tester", picture: null } } });
        return route.continue();
    });
    await page.goto(origin + "/?view=grade");
    const drawn = await page.evaluate(() => {
        // Sharp, evenly lit and different for each name, so the page's own photo checks pass.
        const draw = (seed, plain) => {
            const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d");
            canvas.width = 900; canvas.height = 1200;
            ctx.fillStyle = "rgb(60 62 70)"; ctx.fillRect(0, 0, 900, 1200);
            ctx.fillStyle = seed % 2 ? "rgb(70 90 170)" : "rgb(190 170 90)"; ctx.fillRect(130, 145, 645, 910);
            if (!plain) for (let y = 160; y < 1030; y += 18) for (let x = 145; x < 755; x += 18) { const level = 60 + (x * 7 + y * 13 + seed * 977 + x * y * seed) % 130; ctx.fillStyle = `rgb(${level} ${level} ${level + 20})`; ctx.fillRect(x, y, 11, 11); }
            return canvas.toDataURL("image/jpeg", .9);
        };
        const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d");
        canvas.width = 900; canvas.height = 1200;
        window.view = url => new Promise(done => { const image = new Image(); image.onload = () => { const scale = Math.max(900 / image.width, 1200 / image.height); ctx.drawImage(image, (900 - image.width * scale) / 2, (1200 - image.height * scale) / 2, image.width * scale, image.height * scale); done(); }; image.src = url; });
        setInterval(() => ctx.clearRect(0, 0, 1, 1), 60);
        Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: async () => canvas.captureStream(20) } });
        return { list: Array.from({ length: 12 }, (_, seed) => draw(seed + 1)), blurry: draw(3, true) };
    });
    const used = new Map(), url = key => {
        const file = photos && path.join(photos, `${card}-${key}.jpg`);
        if (!used.has(key)) used.set(key, file && existsSync(file) ? readFile(file).then(bytes => `data:image/jpeg;base64,${bytes.toString("base64")}`) : Promise.resolve(key === "blurry" ? drawn.blurry : drawn.list[used.size]));
        return used.get(key);
    };
    const file = async key => ({ name: `${key}.jpg`, mimeType: "image/jpeg", buffer: Buffer.from((await url(key)).split(",")[1], "base64") });
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { App } = await import("/client/src/App.tsx");
        createRoot(document.getElementById("root")).render(React.createElement(App));
    });
    const button = text => page.getByRole("button", { name: text, exact: typeof text === "string" }), see = text => page.getByRole("heading", { name: text, exact: true }).waitFor();
    const at = async place => { await page.getByText(place, { exact: true }).first().waitFor(); };
    const api = { page, state, app, phone, width, button, see, at,
        async shot(step, full = false) {
            await page.waitForTimeout(out ? 900 : 500);
            const bad = await page.evaluate(() => {
                const open = [...document.querySelectorAll("[role=dialog][aria-modal=true]")].filter(item => item.checkVisibility({ visibilityProperty: true }) && item.getBoundingClientRect().left < innerWidth).at(-1), scope = open ?? document.querySelector("[data-grade-desk]") ?? document, wrong = [];
                if (document.documentElement.scrollWidth > innerWidth + 1) wrong.push("page is wider than the screen");
                for (const control of scope.querySelectorAll("button, h2, textarea")) {
                    const box = control.getBoundingClientRect(), name = control.textContent || control.getAttribute("aria-label");
                    if (!box.width) continue;
                    if (control.tagName !== "H2" && box.height < 43.5) wrong.push(`small: ${name} ${box.height}`);
                    if (box.left < -1 || box.right > innerWidth + 1) wrong.push(`off side: ${name}`);
                    if (open && (box.bottom > innerHeight + 1 || box.top < -1)) wrong.push(`off screen: ${name}`);
                    if (control.scrollWidth > control.clientWidth + 1 && !control.querySelector("img")) wrong.push(`cut: ${name}`);
                }
                const main = getComputedStyle(document.documentElement).getPropertyValue("--primary"), probe = document.createElement("i");
                probe.style.background = main; document.body.append(probe); const cyan = getComputedStyle(probe).backgroundColor; probe.remove();
                const filled = [...scope.querySelectorAll("button")].filter(item => item.getClientRects().length && getComputedStyle(item).backgroundColor === cyan);
                if (filled.length > 1) wrong.push(`${filled.length} main buttons: ${filled.map(item => item.textContent)}`);
                return wrong;
            });
            assert.deepEqual(bad, [], `${name}, ${step} at ${width}`);
            if (out) { await mkdir(out, { recursive: true }); await page.screenshot({ path: path.join(out, `${name}-${step}-${width}.png`), fullPage: full }); }
        },
        async grade() {
            await page.locator("input[type=file]").first().setInputFiles([await file("front"), await file("back")]);
            await button("Grade my card").first().click();
            await page.locator("[data-grade-desk]").waitFor();
        },
        async add(key, last = true) {
            if (phone) { await page.evaluate(src => window.view(src), await url(key)); await page.waitForTimeout(250); await page.getByRole("button", { name: /^Take the .* photo$/ }).click(); }
            else { const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button(/^Choose a(nother)? photo$/).click()]); await chooser.setFiles(await file(key)); }
            if (last) await page.waitForTimeout(150);
        },
        skip: () => page.getByRole("button", { name: /^Skip/ }).click(),
        async corners({ skipped, pictures } = {}) {
            for (const [index, place] of CORNERS.entries()) {
                await at(place);
                if (pictures && phone) await page.evaluate(src => window.view(src), await url(place.slice(6, -7).replace(" ", "-")));
                if (pictures && index < 2) await api.shot(`corner-${index + 1}`);
                if (place === skipped) await api.skip(); else await api.add(place.slice(6, -7).replace(" ", "-"));
            }
        },
        async pick(answer) { await button(answer).click(); await page.waitForTimeout(350); },
        async nothingElse() { await see("Anything else you've noticed?"); await button("Nothing to add").click(); },
        async type(text) { if (width < 1100) await button("Type what you see").click(); await page.getByRole("textbox").fill(text); },
        async psa(value) {
            assert.equal(await page.locator("[data-grade-desk] strong").first().textContent(), PHOTO_GRADES_SHOWN ? String(value) : value >= 9 ? "Mint" : value === 8 ? "Near Mint" : "Lightly Played");
            if (!PHOTO_GRADES_SHOWN) assert.equal(await page.locator("[data-grade-desk]").getByText(/(?:PSA|CGC) ?\d|\ba (?:9|10)\b/).count(), 0, "no company's grade shows");
        } };
    await steps(api);
    assert.deepEqual(errors, []);
}

for (const size of SIZES) {
    test(`${size[0]}: every photo clean earns a 9, then the lamp photos a 10`, t => walk(t, size, "clean", { answer: seen(), finals: Array(3).fill(count => graded(10, 10, { closeLooks: sees(count) })) },
        async ({ page, state, app, width, button, see, at, shot, grade, add, skip, corners, pick, nothingElse, psa }) => {
            await see("Grade a card"); await grade(); await psa(8); await shot("1-first-look", true);
            if (width === 390) assert.ok(await button("Check if it's mint").evaluate(item => item.getBoundingClientRect().bottom <= document.querySelector("nav[aria-label=Workspace]").getBoundingClientRect().top), "the offer's button clears the tab bar");
            await button("Check if it's mint").click(); await corners({ pictures: true }); await see(LINE); await shot("2-question"); await pick("No");
            await at("Lamp on the left"); await shot("3-lamp"); await skip(); await at("Lamp on the right"); await skip();
            await see("Anything else you've noticed?"); await shot("4-anything-else"); state.slow = 1200; await nothingElse();
            await see("Taking the final look…"); await shot("5-final-look"); await see(PHOTO_GRADES_SHOWN ? "It earned a 9" : "It's mint"); await psa(9); await shot("6-nine", true); state.slow = 0;
            assert.ok(await page.locator("[data-grade-desk] p").getByText("Mint", { exact: true }).isVisible());
            // The lamp photos only tell a 10 from a 9, so they aren't offered again while the numbers are hidden.
            if (PHOTO_GRADES_SHOWN) {
                await button("Add the lamp photos").click(); await at("Lamp on the left"); await add("lamp-left"); await at("Lamp on the right"); await add("lamp-right");
                await see("It's mint"); await psa(10); await shot("7-ten", true);
            } else assert.equal(await button("Add the lamp photos").count(), 0);
            assert.equal(await page.getByText("could be mint").count(), 0);
            assert.deepEqual(state.printings, []);
            assert.deepEqual(state.pricing, []);
            await button("Check value on Near Mint+").press("Enter");
            await page.getByText(/this comparison uses Near Mint sales/).waitFor();
            await page.getByText("Choose the printing that matches your card.").waitFor();
            assert.deepEqual(state.printings, [{ name: "Blastoise", set: "Base Set", number: "2/102" }]);
            assert.deepEqual(state.pricing, []);
            await shot("choose-printing", true);
            assert.equal(await button(/Base Set 2/).count(), 0);
            await button(/Blastoise · Base Set · 2\/102/).click();
            await page.waitForFunction(() => history.state?.view === "value");
            await page.getByText(/Near Mint/i).filter({ visible: true }).first().waitFor();
            assert.deepEqual(await page.evaluate(() => history.state.target), { kind: "raw", condition: "NM" });
            assert.equal(state.pricing.length, 1);
            assert.equal(state.pricing[0].catalogId, "sample");
            assert.deepEqual(state.pricing[0].target, { kind: "raw", condition: "NM" });
            await page.goBack();
            await see("It's mint");
            await psa(9);
            assert.equal(state.printings.length, 1);
            // My grades holds one grade, the one it ended with, and Back returns to the full result.
            await button("View my grades").click(); await see("My grades"); await page.goBack(); await see("It's mint");
            assert.equal(app.charges(), 1); assert.deepEqual(state.calls, ["grade", "looks", "final", ...PHOTO_GRADES_SHOWN ? ["final"] : []]);
        }));
    test(`${size[0]}: a nick, a blurry photo, a note and a dropped connection`, t => walk(t, size, "nick", { answer: seen(), finals: [count => graded(9, 9.5, { closeLooks: sees(count, NICK) }), count => graded(6, 6.5, { closeLooks: sees(count, NICK) }, "White on the back corners.")] },
        async ({ page, state, phone, button, see, at, shot, grade, add, skip, corners, pick, type, nothingElse, psa }) => {
            await grade(); state.offline = true; await button("Check if it's mint").click(); await corners();
            await see("The questions didn't load"); await shot("1-questions-error"); await button("Try again").click(); await see(LINE);
            await button(PHOTO_GRADES_SHOWN ? "Stop, keep PSA 8" : "Stop, keep near mint").click(); await button("Keep checking").waitFor(); await shot("2-stopped", true); await button("Keep checking").click();
            await see(LINE); await pick("Not sure"); if (!phone) await shot("3-close-up"); await add("blurry"); await see("This one came out blurry"); await shot("4-blurry"); await button(phone ? "Take it again" : "Choose another photo").waitFor();
            if (phone) { await button("Take it again").click(); await page.locator("video").waitFor(); await button("Back").first().click(); } else await button("Back").first().click();
            if (!phone) await button("Back").first().click();
            await see(LINE); await type("A thin line that catches the light"); await shot("5-typed"); state.offline = true; await button("Add this").click();
            await see("Your note didn't send"); await shot("6-note-error"); await button("Try again").click();
            await at("Take one in bright sun"); await shot("7-sun"); await add("sun");
            await at("Lamp on the left"); await skip(); await at("Lamp on the right"); await skip(); await see("Anything else you've noticed?"); state.offline = true; await nothingElse();
            await see("The final look didn't finish"); await shot("8-final-error"); await button("Try again").click();
            await see(PHOTO_GRADES_SHOWN ? "It stays at 8" : "It stays near mint"); await psa(8); await shot("9-stays", true); assert.equal(await page.getByText("could be mint").count(), 0);
        }));
    test(`${size[0]}: a skipped corner keeps the 8 until it is added, and worse wear lowers it`, t => walk(t, size, "skipped", { looks: [], answer: seen({ conditionAssessment: graded(8, 8.5).conditionAssessment }),
        finals: [count => graded(9, 9.5, { closeLooks: sees(count) }), count => graded(6, 6.5, { closeLooks: sees(count, NICK) }, "White on the back corners.")] },
        async ({ page, button, see, at, shot, grade, add, corners, nothingElse, psa }) => {
            await grade(); await button("Check if it's mint").click(); await corners({ skipped: CORNERS[2] }); await nothingElse();
            await see(PHOTO_GRADES_SHOWN ? "Your grade stays the same" : "Its condition stays the same"); await psa(8); await shot("1-skipped", true);
            await button("Keep checking").click(); await at(CORNERS[2]); await add("bottom-right");
            await see("Not mint"); await psa(6); await shot("2-not-mint", true); assert.equal(await page.getByText("could be mint").count(), 0);
        }));
}
test("a result without an identified card cannot start a value request", async t => {
    const server = await fixtureServer(t), origin = new URL(server.resolvedUrls.local[0]).origin;
    const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu"] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const requests = [];
    await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
        if (url.pathname.startsWith("/api/")) { requests.push(url.pathname); return route.abort(); }
        return route.continue();
    });
    await page.goto(origin);
    await page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { GradePrice } = await import("/client/src/components/grade/GradePrice.tsx");
        createRoot(document.querySelector("#root")).render(React.createElement("main", {}, React.createElement(GradePrice,
            { active: true, result: { status: "graded", card: null, condition: "NM" } })));
    });
    await page.locator("main").waitFor({ state: "attached" });
    assert.equal(await page.getByRole("button").count(), 0);
    assert.deepEqual(requests, []);
});

test("a graded card in its case gets no closer look and keeps an 8 at most", t => walk(t, [390, 844], "case", { answer: seen({ holder: "slab" }) }, async ({ page, grade, psa, shot }) => {
    await grade(); await psa(8); await page.getByText(PHOTO_GRADES_SHOWN ? /an 8 is the most these photos can show/ : /near mint is the most these photos can show/).waitFor(); await shot("1", true); assert.equal(await page.getByText("could be mint").count(), 0);
}));
