// Click through the card value screens signed in and save screenshots at phone, tablet and desktop
// widths. Sign-in is stubbed in the browser; the value routes run the real server code in this process.
// PKMNPrices credits are Andrew's money, so every value answer is recorded under data/ui-replay and played
// back on later runs: a run spends nothing unless UI_LIVE=1, and then only on answers not yet recorded.
// Without UI_LIVE=1 an answer that isn't recorded fails the run instead of reaching PKMNPrices.
//
//   node --import tsx scripts/ui-check.ts [http://localhost:3019] [output folder]
//
// Needs the dev server running (npm run search:dev) and Chrome installed.
import "dotenv/config";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { chromium, type Page, type Route } from "playwright-core";
import { valueCard, printingOptions, cardVolume, conditionHistory, findCardForValue, cardPrices } from "../server/value/service.ts";
import { parseTarget } from "../server/value/routes.ts";
import { scanForValue } from "../server/value/scan.ts";

// The scan step sends this photo whatever the fake camera shows (UI_SCAN_PHOTO, a JPEG of a card front).
const scanPhoto = process.env.UI_SCAN_PHOTO ? `data:image/jpeg;base64,${readFileSync(process.env.UI_SCAN_PHOTO).toString("base64")}` : null;

const base = process.argv[2] ?? "http://localhost:3019";
const out = path.resolve(process.argv[3] ?? "output/ui-check");
mkdirSync(out, { recursive: true });
const WIDTHS = [360, 390, 820, 1440, 2560];
const account = { signInRequired: true, available: true, isAdmin: true, account: { email: "tester@example.com", name: "Tester" },
    searches: { freeToday: true, paid: 0, nextFreeAt: new Date(Date.now() + 864e5).toISOString(), unlimited: true } };

// The error step makes the next value lookup fail once, as an outage or the credit guard would.
let failNext = false;
async function json(route: Route, body: unknown, status = 200) { await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }); }
const REPLAY = path.resolve("data/ui-replay");
mkdirSync(REPLAY, { recursive: true });
const live = process.env.UI_LIVE === "1";
let liveAnswers = 0;
/** One value answer: played back when recorded, else (UI_LIVE=1 only) worked out live, at most UI_LIVE_MAX (20) per run, and recorded. */
async function recorded<T>(key: string, work: () => Promise<T>): Promise<T> {
    const file = path.join(REPLAY, `${createHash("sha256").update(key).digest("hex").slice(0, 24)}.json`);
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as T;
    if (!live) throw new Error(`Not recorded, and UI_LIVE isn't 1, so PKMNPrices wasn't asked: ${key}`);
    if (++liveAnswers > Number(process.env.UI_LIVE_MAX ?? 20)) throw new Error(`More than ${process.env.UI_LIVE_MAX ?? 20} live answers in one run; stopped to save credits: ${key}`);
    const answer = await work();
    writeFileSync(file, JSON.stringify(answer));
    return answer;
}
async function serve(route: Route) {
    const request = route.request(), url = new URL(request.url());
    const key = `${request.method()} ${url.pathname}${url.search} ${request.postData() ?? ""}`;
    try {
        if (url.pathname === "/api/account") return await json(route, account);
        if (url.pathname.startsWith("/api/value") && url.pathname !== "/api/value/scan" && !(url.pathname === "/api/value" && failNext)) return await json(route, await recorded(key, () => answer(url, request.postDataJSON?.() ?? null)));
        if (url.pathname === "/api/value" && failNext) { failNext = false; return await json(route, { error: "Price lookups are paused for today to save credits. They come back at 6 PM Central." }, 429); }
        if (url.pathname === "/api/value/scan") return await json(route, await scanForValue(scanPhoto ?? request.postDataJSON().photo));
        return await route.continue();
    } catch (error) { return await json(route, { error: error instanceof Error ? error.message : String(error) }, 400); }
}

/** The value routes' answers, from the server code in this process. */
async function answer(url: URL, body: Record<string, unknown> | null): Promise<unknown> {
    const q = (name: string) => url.searchParams.get(name);
    const finish = q("finish") as "holo", firstEdition = q("firstEdition") === "true";
    switch (url.pathname) {
        case "/api/value/find": return findCardForValue(body!.input as string);
        case "/api/value/history": return { days: await conditionHistory(q("catalogId")!, finish, q("condition") as "NM", Number(q("days")), undefined, undefined, firstEdition) };
        case "/api/value/volume": return { days: await cardVolume(q("catalogId")!, finish, q("graded") === "true", Number(q("days")), undefined, undefined, firstEdition) };
        case "/api/value/printings": return { options: await printingOptions(body as never) };
        case "/api/value/prices": return cardPrices({ catalogId: q("catalogId")!, finish: q("finish") ?? undefined, firstEdition } as never);
        case "/api/value": {
            const target = parseTarget(body!.target);
            if (!target) throw new Error("Choose a condition or grade.");
            return valueCard({ catalogId: body!.catalogId as string, finish: body!.finish as "holo", firstEdition: body!.firstEdition === true, target });
        }
        default: throw new Error(`No recorded handler for ${url.pathname}`);
    }
}

const errors: string[] = [];
async function shoot(page: Page, name: string) {
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: width < 800 ? 844 : width > 2000 ? 1440 : 1000 });
        await page.waitForTimeout(250);
        await page.screenshot({ path: path.join(out, `${name}-${width}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 390, height: 844 });
}
async function settled(page: Page) {
    await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), undefined, { timeout: 120_000 }).catch(() => errors.push("still loading after 2 minutes"));
    await page.waitForTimeout(400);
}

const browser = await chromium.launch({ channel: "chrome", args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
// Scan a card shows only on touch screens (phones, tablets), so the scan step runs on a touch page; the rest on a desktop-style one.
async function openPage(touch: boolean) {
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, permissions: ["camera"], hasTouch: touch, isMobile: touch });
page.on("pageerror", error => errors.push(`page error: ${error.message}`));
page.on("console", message => { if (message.type() === "error" && !/401|429|favicon|WebSocket/.test(message.text())) errors.push(`console: ${message.text()}`); });
await page.route("**/api/**", serve);
// UI_CARD_CAMERA=1 with UI_SCAN_PHOTO: the phone camera sees that card on a dark table, held a little off-centre.
// A plain-text script: tsx would wrap a function's inner names in a helper the page doesn't have.
if (process.env.UI_CARD_CAMERA && scanPhoto) await page.addInitScript({ content: `
    navigator.mediaDevices.getUserMedia = async function () {
        var canvas = Object.assign(document.createElement("canvas"), { width: 1080, height: 1920 });
        var context = canvas.getContext("2d"), image = new Image();
        image.src = ${JSON.stringify(scanPhoto)};
        await image.decode();
        (function draw() {
            context.fillStyle = "#2b2522"; context.fillRect(0, 0, 1080, 1920);
            var height = 1920 * 0.62, width = height * image.width / image.height;
            context.drawImage(image, (1080 - width) / 2 + 12, (1920 - height) / 2 - 10, width, height);
            requestAnimationFrame(draw);
        })();
        return canvas.captureStream(30);
    };` });
return page;
}
const page = await openPage(false);

const steps = (process.env.UI_STEPS ?? "home,scan,value-search,conditions,graded,thin,error,printing,ranges,sources,menu,signedout").split(",");

// Andrew's rules for Check value, checked on the page as it is (see client/src/components/CardValue.tsx).
// Every state (each raw condition, Any, each grader at several grades) at every width, with UI_STEPS=value-search,rules.
async function checkRules(page: Page, state: string) {
    await page.waitForFunction(() => !document.body.innerText.includes("Loading the price history"), undefined, { timeout: 60_000 }).catch(() => {});
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: width < 800 ? 844 : width > 2000 ? 1440 : 1000 });
        await page.waitForTimeout(250);
        const found: string[] = await page.evaluate(() => {
            const out: string[] = [];
            const panel = document.querySelector('[aria-label="Card value"]');
            if (!panel) return ["no value panel"];
            const text = (panel as HTMLElement).innerText;
            const boxes = [...panel.querySelectorAll("[data-source]")].map(box => box.getAttribute("data-source"));
            if (boxes.join(",") !== "tcgplayer,ebay") out.push(`estimates are ${boxes.join(",") || "missing"}, not TCGplayer then eBay`);
            const graded = !!panel.querySelector('[aria-label="Grading company"] [aria-pressed="true"]');
            if (graded && !/TCGplayer doesn't price graded cards/.test(text)) out.push("graded without the note that TCGplayer doesn't price graded cards");
            for (const [pattern, what] of [[/left out/i, "a left-out list"], [/% (?:lower|higher)/i, "a % lower/higher line"], [/confidence/i, "a confidence label"], [/find it cheaper/i, "Find it cheaper"],
                [/read the \d+ newest/i, "a process note"], [/no sale (?:counts )?more than a tenth/i, "weighting notes"], [/\b\d{1,3}%\s*$/m, "a sale's share"]] as const)
                if (pattern.test(text)) out.push(`shows ${what}`);
            const ebay = panel.querySelector('[data-source="ebay"]') as HTMLElement | null;
            const basis = ebay?.querySelector("p:last-child")?.textContent ?? "";
            // "Estimated" shows exactly when fewer than 5 sales were in the chosen condition or grade.
            const inCondition = Number(ebay?.dataset.inCondition ?? NaN);
            if (Number.isFinite(inCondition) && /\$/.test(ebay?.textContent ?? "") && /Estimated/.test(ebay?.querySelector("p")?.textContent ?? "") !== inCondition < 5) out.push(`Estimated label is wrong for ${inCondition} sales in condition`);
            if (!/^TCGplayer/.test(panel.querySelector('[data-source="tcgplayer"] p')?.textContent ?? "") || !/^eBay sales/.test(ebay?.querySelector("p")?.textContent ?? "")) out.push("an estimate isn't labeled with its source");
            const svg = panel.querySelector("figure svg");
            if (svg) {
                const lines = [...svg.querySelectorAll("polyline")];
                if (lines.length !== (graded ? 1 : 2)) out.push(`chart has ${lines.length} lines, wanted ${graded ? 1 : 2}`);
                if (svg.querySelector("circle, [stroke-dasharray]") || lines.some(line => getComputedStyle(line).strokeDasharray !== "none")) out.push("chart has dots or dashes");
                const ends = lines.map(line => { const xs = (line.getAttribute("points") ?? "").trim().split(/\s+/).map(point => Number(point.split(",")[0])); return [Math.min(...xs), Math.max(...xs)]; });
                if (ends.length === 2 && (Math.abs(ends[0]![0]! - ends[1]![0]!) > 2 || Math.abs(ends[0]![1]! - ends[1]![1]!) > 2)) out.push("the two lines don't span the same days");
                const plot = svg.querySelector("line.grid, line");
                const dates = [...svg.querySelectorAll("text")].filter(node => /^[A-Z][a-z]{2} \d{1,2}$/.test(node.textContent ?? ""));
                if (dates.length < 3) out.push(`only ${dates.length} dates under the chart`);
                void plot;
            } else if (!/No .* sales to chart/.test(text)) out.push("no chart");
            const sources = [...panel.querySelectorAll('[aria-label="Sources"] section')].map(section => section.getAttribute("aria-label"));
            if (sources.join(",") !== "TCGplayer,eBay sales") out.push(`sources are ${sources.join(",") || "missing"}`);
            const used = /(\d[\d,]*) (?:\S+ \d+ )?sales? used/.exec(text)?.[1], from = /^(\d[\d,]*) sales?/i.exec(basis)?.[1];
            if (used && from && used !== from) out.push(`counts disagree: ${from} in the estimate, ${used} in the sources`);
            const tabs = panel.querySelector('[aria-label="Sources"] [role="tablist"]') as HTMLElement | null;
            if (!tabs || tabs.offsetParent === null) out.push("no TCGplayer / eBay sales tabs over the sources");
            for (const link of panel.querySelectorAll('[aria-label="eBay sales"] a')) if (!/^https:\/\/www\.ebay\.com\/itm\/\d+/.test((link as HTMLAnchorElement).href)) out.push("a sale links somewhere other than its eBay listing");
            for (const control of panel.querySelectorAll("button, select, a")) { const box = (control as HTMLElement).getBoundingClientRect(); if (box.width && box.height < 43.5) out.push(`a control is ${Math.round(box.height)}px tall: ${(control.textContent ?? "").trim().slice(0, 30)}`); }
            if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push("the page scrolls sideways");
            return out;
        });
        for (const problem of found) errors.push(`${state} at ${width}: ${problem}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
}
await page.goto(base);
await page.waitForSelector("nav");
if (steps.includes("home")) await shoot(page, "01-home");
if (steps.includes("scan")) {
    await page.goto(`${base}/?view=value`);
    await page.waitForSelector("nav");
    if (await page.getByRole("button", { name: /Scan a card/ }).count()) errors.push("Scan a card shows on a desktop (no touch screen)");
}
if (steps.includes("scan")) {
    const page = await openPage(true);
    await page.goto(`${base}/?view=value`);
    await page.waitForSelector("nav");
    await shoot(page, "00-value-start");
    await page.getByRole("button", { name: /Scan a card/ }).click();
    await page.getByRole("dialog", { name: "Scan a card" }).waitFor();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(out, "00-scan-camera-390.png") });
    const started = Date.now();
    // With a card video, the camera should take the shot by itself.
    if (process.env.UI_CARD_CAMERA) await page.getByRole("dialog", { name: "Scan a card" }).waitFor({ state: "detached", timeout: 15_000 }).catch(() => errors.push("Auto-capture didn't take the photo within 15 s"));
    else await page.getByRole("button", { name: "Take photo now" }).click();
    await page.locator('[aria-label="Card value"], [aria-label="Printings"], [role="alert"]').first().waitFor({ timeout: 60_000 });
    await settled(page);
    console.log(`Scan to value: ${((Date.now() - started) / 1000).toFixed(1)}s`);
    await shoot(page, "00-scan-result");
    await page.close();
}

const lookups = (process.env.UI_QUERY ?? "charizard 4/102").split("|");
for (const [index, query] of lookups.entries()) {
    await page.goto(`${base}/?view=value`);
    await page.getByRole("combobox", { name: "Card" }).fill(query);
    await page.getByRole("button", { name: /check value/i }).last().click();
    await page.locator('[aria-label="Card value"], [aria-label="Printings"]').or(page.getByText(/No card in the price catalog/)).first().waitFor({ timeout: 120_000 });
    const pick = page.getByRole("group", { name: "Printings" }).getByRole("button").nth(Number(process.env.UI_PICK ?? 0));
    if (await page.getByText(/Which printing/).count()) { await pick.click(); await page.getByRole("region", { name: "Card value" }).or(page.locator("[aria-label=\"Card value\"]")).first().waitFor({ timeout: 30_000 }); }
    await settled(page);
    if (steps.includes("value-search")) await shoot(page, `02-value-${index}-${query.replace(/\W+/g, "-")}`);
}
if (steps.includes("conditions")) for (const code of ["Lightly Played", "Moderately Played", "Near Mint"]) {
    await page.getByRole("button", { name: code, exact: true }).click(); await settled(page);
    if (code === "Lightly Played") await shoot(page, "03-condition-lp");
}
if (steps.includes("graded")) {
    await page.getByRole("group", { name: "Grading company" }).getByRole("button", { name: "PSA" }).click(); await settled(page); await shoot(page, "04-graded-psa");
    await page.getByLabel("Grade", { exact: true }).selectOption("7"); await settled(page); await shoot(page, "05-graded-psa7");
}
if (steps.includes("graded")) {
    // Back to a selection already seen: must be instant, from the panel's own cache.
    await page.getByRole("button", { name: "Lightly Played", exact: true }).click();
    if (await page.getByText(/^Reading /).count()) errors.push("Going back to LP refetched instead of using the cached answer");
}
if (steps.includes("thin")) {
    // A grade with almost no sales: the panel says so and offers the grades either side.
    await page.getByRole("group", { name: "Grading company" }).getByRole("button", { name: "BGS" }).click(); await settled(page);
    await page.getByLabel("Grade", { exact: true }).selectOption("1"); await settled(page); await shoot(page, "05c-thin-grade");
    const nearby = page.getByRole("group", { name: "Nearby grades" }).getByRole("button");
    if (await page.getByText(/^Not enough /).count() && !(await nearby.count())) errors.push("Thin grade shows no nearby grades");
}
if (steps.includes("error")) {
    failNext = true;
    await page.getByRole("button", { name: "Heavily Played", exact: true }).click(); await settled(page);
    if (!(await page.getByRole("button", { name: "Try again" }).count())) errors.push("A failed lookup shows no Try again");
    await shoot(page, "05d-error");
    await page.getByRole("button", { name: "Try again" }).click(); await settled(page);
    if (await page.getByRole("button", { name: "Try again" }).count()) errors.push("Try again didn't recover");
}
if (steps.includes("printing")) {
    if (await page.getByRole("button", { name: "Change printing" }).count()) await page.getByRole("button", { name: "Change printing" }).click();
    const others = page.getByRole("group", { name: "Printings" }).getByRole("button");
    if (await others.count() > 1) { await others.last().click(); await settled(page); await shoot(page, "05b-other-printing"); }
}
if (steps.includes("ranges")) for (const range of ["30D", "180D", "1Y", "90D"]) { await page.getByRole("button", { name: range, exact: true }).click(); await page.waitForTimeout(1500); }
if (steps.includes("sources")) { await page.getByRole("region", { name: "Sources" }).or(page.locator('[aria-label="Sources"]')).first().scrollIntoViewIfNeeded(); await shoot(page, "06-sources"); }
if (steps.includes("rules")) {
    for (const name of ["Any condition", "Near Mint", "Lightly Played", "Moderately Played", "Heavily Played", "Damaged"]) {
        await page.getByRole("button", { name, exact: true }).click(); await settled(page); await checkRules(page, name); if (name === "Lightly Played") await shoot(page, "r-lp");
    }
    for (const grader of ["PSA", "CGC", "BGS", "SGC"]) {
        await page.getByRole("group", { name: "Grading company" }).getByRole("button", { name: grader }).click(); await settled(page);
        for (const grade of (process.env.UI_GRADES ?? "10,9,8").split(",")) {
            await page.getByLabel("Grade", { exact: true }).selectOption(grade); await settled(page); await checkRules(page, `${grader} ${grade}`); if (grader === "PSA") await shoot(page, `r-psa${grade}`);
        }
    }
}

if (steps.includes("menu")) {
    await page.getByRole("button", { name: /account/i }).first().click(); await page.waitForTimeout(300); await shoot(page, "07-account-menu");
    await page.getByRole("button", { name: "Sniper" }).click(); await settled(page);
    if (!(await page.locator('[aria-current="page"]').count()) && !(await page.getByText(/sniper/i).count())) errors.push("Sniper didn't open from the account menu");
}
if (steps.includes("signedout")) {
    // A signed-out visitor following a Check value link gets Find a card and Sign in, never a blank page.
    const visitor = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await visitor.route("**/api/account", route => json(route, { ...account, isAdmin: false, account: null, searches: null }));
    await visitor.goto(`${base}/?view=value`);
    await visitor.getByRole("button", { name: "Sign in" }).first().waitFor();
    if (await visitor.getByRole("button", { name: /check value|scan a card/i }).count()) errors.push("Signed-out visitors see value controls");
    await shoot(visitor, "08-signed-out-value-link");
    await visitor.close();
}
await browser.close();
console.log(`Screenshots in ${out}`);
if (errors.length) { console.log("Problems:\n" + [...new Set(errors)].join("\n")); process.exitCode = 1; }
