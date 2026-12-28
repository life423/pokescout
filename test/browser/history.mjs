import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright-core";
import { fitsSaved, readSaved, savedEntry } from "../../shared/saved-words.ts";
import { current, lines as joined } from "../../server/history/lines.ts";
import { withAsked } from "../../server/history/record.ts";
import { fixtureServer } from "./fixture-server.mjs";
import { cutText, largestText } from "./cut-text.mjs";
import { PHOTO_GRADES_SHOWN } from "../../shared/photo-grades.ts";
const WHY = PHOTO_GRADES_SHOWN ? "Why this grade" : "Why this condition";

// Set POKESCOUT_SHOTS to a folder to keep a picture of each state, and POKESCOUT_ART to one with card pictures for them.
const { POKESCOUT_SHOTS: shots, POKESCOUT_ART: art } = process.env;
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const picture = name => `https://art.example/${name}.webp`;
const NOW = "2026-12-24T19:30:00-06:00";
const criteria = { name: "Charizard", set: "Base Set", number: "4/102", finish: "holo", condition: "near-mint", grader: "raw", edition: "unlimited", minPrice: null, maxPrice: 450 };
const entry = (id, kind, at, name, detail, result, image = null) => ({ id: uuid(id), kind, at, name, detail, imageUrl: image && picture(image), result });
const entries = [
    entry(1, "find", "2026-12-24T19:12:00-06:00", "Charizard", "Base Set · 4/102 · Unlimited · Holo · Near mint", { kind: "find", bestCents: 41_250, copies: 3 }, "base-base1-4"),
    entry(2, "value", "2026-12-24T18:40:00-06:00", "Gengar", "Fossil · 5/62 · Near Mint", { kind: "value", pokescoutCents: 18_600, tcgplayerCents: 19_099, estimateCents: 18_250 }, "base-base3-5"),
    entry(3, "flip", "2026-12-24T17:55:00-06:00", "151", "", { kind: "flip", flips: 1, bestProfitCents: 7_225 }, "sv-sv03.5-199"),
    entry(9, "grade", "2026-12-23T21:20:00-06:00", "Umbreon VMAX", "Evolving Skies · 215/203", { kind: "grade", psa: 9, cgc: 9.5, condition: "Near Mint" }, "swsh-swsh7-215"),
    entry(4, "find", "2026-12-23T20:03:00-06:00", "Charizard ex", "151 · 199/165 · PSA 10", { kind: "find", bestCents: 31_800, copies: 4 }, "sv-sv03.5-199"),
    entry(5, "find", "2026-12-23T14:31:00-06:00", "Haunter", "Fossil · 6/62 · PSA 9", { kind: "auctions", auctions: 3, windowHours: 12 }),
    entry(6, "flip", "2026-12-20T13:15:00-06:00", "McDonald's Collection 2026", "", { kind: "flip", flips: 0, bestProfitCents: null }),
];
const older = entry(7, "find", "2025-11-02T10:00:00-06:00", "Dragonite", "Fossil · 4/62", { kind: "find", bestCents: null, copies: 0 });
const copy = (n, totalCents, psa) => ({ itemId: `v1|${n}|0`, title: `Copy ${n}`, url: `https://www.ebay.com/itm/${n}`, imageUrl: picture("base-base1-4"), condition: "near-mint", psa, cgc: psa, slab: null, totalCents });
const printing = { catalogId: "pkmnprices-5", cardId: 5, name: "Gengar", number: "5/62", set: "Fossil", finish: "holo", edition: "unlimited", variant: "Unlimited Holofoil", image: picture("base-base3-5") };
const flipCard = listings => ({ id: "c1", name: "Charizard ex", set: "151", number: "199/165", imageUrl: picture("sv-sv03.5-199"), condition: { kind: "raw", label: "Near Mint" }, resale: { cents: 30_000, source: "eBay", sales: 60, windowDays: 30 }, listings });
const searches = {
    1: { kind: "find", criteria, searched: 212, complete: true, copies: [copy(11, 41_250, 8), copy(12, 42_800, 7), copy(13, 43_999, 8)] },
    2: { kind: "value", value: { printing, target: { kind: "raw", condition: "NM" }, estimate: { price: 182.5 }, pokescout: { price: 186 }, checkedAt: "", tcgplayer: [{ condition: "NM", price: 190.99 }, { condition: "LP", price: 150 }],
        conditions: [{ condition: "any", price: 160 }, { condition: "NM", price: 182.5 }, { condition: "LP", price: 141 }, { condition: "MP", price: 98 }] } },
    3: { kind: "flip", query: "151", market: { label: "151", cards: [flipCard([{ itemId: "v1|31|0", title: "x", url: "https://www.ebay.com/itm/31", itemCents: 16_500, shippingCents: 0, acceptsOffers: false }])] } },
    4: { kind: "find", criteria: { name: "Charizard ex", set: "151", number: "199/165", grader: "PSA", grade: "10", maxPrice: null }, searched: 96, complete: false, copies: [] },
    5: { kind: "auctions", criteria: { name: "Haunter", set: "Fossil", number: "6/62", grader: "PSA", grade: "9" }, catalogId: null, windowHours: 12, auctions: 3, complete: true },
    6: { kind: "flip", query: "McDonald's Collection 2026", market: { label: "McDonald's Collection 2026", cards: [flipCard([])] } },
};
const grade = { id: uuid(9), status: "graded", retake: null, card: { name: "Umbreon VMAX", set: "Evolving Skies", number: "215/203" }, condition: "NM", psa: 9, cgc: 9.5, confidence: "high", summary: "Clean corners and surface, with one tiny white dot on the back edge.",
    areas: [{ area: "corners", severity: "none-visible", notes: ["All four corners are sharp."] }, { area: "edges", severity: "trace", notes: ["One white dot on the back's lower edge."] }, { area: "surface", severity: "none-visible", notes: [] }, { area: "centering", severity: "none-visible", notes: [] }],
    reused: false, savedForTraining: false, costUsd: null, allowance: null };

// Like the server: the list gives a Find search an address that answers where its picture is.
const served = item => ({ ...item, ...(item.kind === "find" && { imageUrl: `/api/history/${item.id}/picture` }), ...current(item, Date.parse(NOW)).result && { result: current(item, Date.parse(NOW)).result }, ...(item.also && { also: served(item.also) }) });
const kindsOf = item => [item.kind, ...item.also ? [item.also.kind] : []];

/** What Find was asked to read, without which page asked. */
const words = ({ bodies }) => { const { page: _page, turn: _turn, ...asked } = bodies["/api/card-search/interpret"]; return asked; };

async function open(t, { width, touch = false, height = width < 700 ? 844 : 1300, query = "?view=history", scale = 1, flip = true }) {
    const server = await fixtureServer(t, { flip });
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale, reducedMotion: touch ? "no-preference" : "reduce", hasTouch: touch, isMobile: touch, timezoneId: "America/Chicago" });
    page.setDefaultTimeout(8000);
    await page.clock.setFixedTime(new Date(NOW));
    const lines = (items, apart) => joined(items.map(item => withAsked(item, state.searches[Number(item.id.slice(-12))] ?? null)), apart);
    const state = { calls: [], entries: [...entries], searches: { ...searches }, now: null, fail: false, bodies: {}, put: {}, flips: true, photos: [] }, errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const font = art && await fs.readFile(`${art}/font.woff2`).catch(() => null);
    await page.route("**/*", async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.hostname === "i.ebayimg.com") { const body = art && await fs.readFile(`${art}/${/\/back/.test(url.pathname) ? "back" : "base-base1-4"}.webp`).catch(() => null); state.photos.push(url.pathname); return route.fulfill(body ? { contentType: "image/webp", body } : { contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="420"><rect width="300" height="420" fill="gray"/></svg>' }); }
        if (url.hostname === "art.example") { const body = art && await fs.readFile(`${art}${url.pathname}`).catch(() => null); return body ? route.fulfill({ contentType: "image/webp", body }) : route.abort(); }
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === "/font.woff2") return font ? route.fulfill({ body: font }) : route.abort();
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: `<meta name="viewport" content="width=device-width,initial-scale=1"><style>@font-face{font-family:Archivo;src:url(/font.woff2);font-weight:100 900}</style><main id="root"></main>` });
        if (!url.pathname.startsWith("/api/")) return route.continue();
        // As on the server. An image tag can't send the app's marker.
        if (!request.headers()["x-pokemon-flipper"]) return route.fulfill({ status: 403 });
        state.calls.push(`${request.method()} ${url.pathname}`);
        if (request.postData()) state.bodies[url.pathname] = request.postDataJSON();
        if (url.pathname === "/api/account") return route.fulfill({ json: { signInRequired: true, isAdmin: true, flips: state.flips, available: true, searches: { unlimited: true, freeToday: false, paid: 0, nextFreeAt: "" }, account: { email: "tester@example.com", name: "Tester", picture: null } } });
        if (url.pathname === "/api/shipping-destination") return route.fulfill({ json: { zip: "12345" } });
        if (url.pathname === "/api/my-grades/" + uuid(9)) return route.fulfill({ json: grade });
        if (url.pathname === "/api/history/cards") return route.fulfill({ json: { cards: lines([...state.entries, older]).filter(item => state.put[item.id] !== "deleted" && item.kind !== url.searchParams.get("hide")).map(item => ({ ...savedEntry(served(item)), kinds: kindsOf(item), ...(state.put[item.id] === "archived" && { archived: true }) })) } });
        if (url.pathname === "/api/history") {
            if (state.fail) return route.fulfill({ status: 503, json: { error: "Down." } });
            if (request.method() === "PATCH") { const { ids, put } = request.postDataJSON(); for (const id of ids) state.put[id] = put; return route.fulfill({ json: { ok: true } }); }
            if (url.searchParams.has("before")) return route.fulfill({ json: { entries: [served(older)], archived: 0, next: null } });
            const kind = url.searchParams.get("kind"), q = url.searchParams.get("q")?.toLowerCase();
            const archive = url.searchParams.has("archived"), is = (item, put) => state.put[item.id] === put;
            const all = lines(state.entries), found = all.filter(item => item.kind !== url.searchParams.get("hide") && !is(item, "deleted") && (archive ? is(item, "archived") : q || !is(item, "archived")) && (!kind || kindsOf(item).includes(kind)) && (!q || fitsSaved(savedEntry(item), readSaved(q, state.entries.map(savedEntry)))));
            return route.fulfill({ json: { entries: found.map(item => ({ ...served(item), ...(is(item, "archived") && { archived: true }) })), archived: all.filter(item => is(item, "archived") && item.kind !== url.searchParams.get("hide")).length, next: archive || kind || q || !found.length ? null : found.at(-1).at } });
        }
        const pictured = [...entries, older].find(({ id }) => url.pathname === `/api/history/${id}/picture`);
        if (pictured) return route.fulfill({ json: { url: pictured.imageUrl } });
        const again = /^\/api\/history\/([0-9a-f-]+)\/recheck$/.exec(url.pathname)?.[1];
        if (again) return state.now ? route.fulfill({ json: { copies: state.now } }) : route.fulfill({ status: 503, json: { error: "Not now." } });
        const n = Number(/^\/api\/history\/0+-0000-4000-8000-0*(\d+)$/.exec(url.pathname)?.[1]);
        if (state.searches[n]) return route.fulfill({ json: { entry: served(state.entries.find(({ id }) => id === uuid(n))), search: state.searches[n], listingsExpired: n === 4 || n === 6 } });
        return route.fulfill({ status: 503, json: { error: "Not in this test." } });
    });
    const load = async (to = query) => {
        await page.goto(origin + to);
        await mount();
    };
    const mount = () => page.evaluate(async () => {
        const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
        const { App } = await import("/client/src/App.tsx");
        await import("/client/src/styles/tokens.css"); await import("/client/src/styles/base.css");
        createRoot(document.getElementById("root")).render(React.createElement(App));
    });
    await load();
    const shot = async name => {
        if (!shots) return;
        await fs.mkdir(shots, { recursive: true });
        await page.mouse.move(1, 1); await page.waitForTimeout(400);
        await page.screenshot({ path: `${shots}/${name}-${width}.png` });
    };
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    return { page, state, errors, shot, overflow, mount, load, row: name => page.locator("[data-entry]:visible").filter({ has: page.getByText(name, { exact: true }) }) };
}
// The bare minimum an open page asks for. Anything else would be a search, a price lookup or a photo check.
const READS = /^GET \/api\/(account|shipping-destination|history|my-grades|ebay|replay|card-search\/[a-z-]*(status|config))/;
const lookups = state => state.calls.filter(call => /POST \/api\/(card-search|value|flips|auctions|photo-grade)|run|continue/.test(call));

test("A past Find search shows its card's picture in the list and when opened", async t => {
    const { page, errors, row, mount } = await open(t, { width: 390 });
    const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    await page.route("https://art.example/**", route => route.fulfill({ contentType: "image/png", body: image }));
    await page.goto(page.url());
    await mount();
    const shows = place => page.waitForFunction(({ src, place }) => [...document.querySelectorAll(`${place} img`)].some(img => img.src === src && img.naturalWidth > 0), { src: picture("base-base1-4"), place });
    await row("Charizard").waitFor();
    await shows("[data-entry]");
    await row("Charizard").click();
    await page.getByRole("heading", { level: 3, name: "Charizard", exact: true }).waitFor();
    await shows("main");
    // A search that knows no picture keeps an empty frame, and never a broken one.
    assert.equal(await page.locator('img[src^="/api/"]').count(), 0);
    assert.deepEqual(errors, []);
});

test("On a phone, every old search and grade opens as it was saved, and none of them starts a search", async t => {
    const { page, state, errors, shot, overflow, row } = await open(t, { width: 390, scale: shots ? 2 : 1 });
    const heading = name => page.getByRole("heading", { level: 3, name, exact: true });
    await row("Charizard").waitFor();
    assert.deepEqual(await page.locator("main main section > h3:visible").allTextContents(), ["Today", "Yesterday", "December 20"]);
    // A phone has no button for it in the top bar: the menu opens it.
    assert.equal(await page.getByRole("banner").getByRole("button", { name: "Recent cards", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Find", exact: true }).first().click();
    await page.getByRole("button", { name: /^(open |close )?menu$/i }).click();
    await page.getByRole("button", { name: "Recent cards", exact: true }).click();
    await row("Charizard").waitFor();
    await page.getByRole("button", { name: /^(open |close )?menu$/i }).click();
    assert.equal(await page.getByRole("button", { name: "Recent cards", exact: true }).getAttribute("aria-current"), "page");
    await page.keyboard.press("Escape");
    const before = new Set(state.calls);
    await shot("list");

    for (const [name, says] of [["Charizard", "3 deals"], ["Gengar", "Every condition · checked today"], ["151", "The flip that meets your goals"], ["Umbreon VMAX", WHY],
        ["Charizard ex", "Those 4 deals are out of date. A new search looks for PSA 10 copies again."], ["Haunter", "Bids change by the minute, so the auctions aren't kept."], ["McDonald's Collection 2026", "What these cards resold for then"]]) {
        await row(name).click();
        await heading(name).waitFor();
        await page.getByText(says, { exact: true }).waitFor();
        assert.equal(await page.locator("[data-entry]:visible").count(), 0, `${name} opens on its own`);
        assert.ok(await overflow() <= 0, `${name} scrolls sideways`);
        await largestText(page);
        assert.ok(await overflow() <= 0, `${name} scrolls sideways at the largest text`);
        if (name === "Charizard") assert.deepEqual(await page.locator("section:visible").evaluateAll(cutText), [], "words are cut or split at the largest text");
        if (name === "Gengar") {
            await page.getByText(says, { exact: true }).click();
            await page.getByRole("rowheader", { name: "Lightly Played" }).waitFor();
            assert.ok(await overflow() <= 0, "the open table scrolls the page sideways at the largest text");
            await shot("largest-text");
            await page.getByText(says, { exact: true }).click();
        }
        await largestText(page, 1);
        await shot("open-" + name.toLowerCase().replace(/\W+/g, "-"));
        // Android's Back, and the link at the top, both return to the list.
        if (name === "Gengar") assert.equal(await page.evaluate(() => window.__pokescoutBack()), true); else await page.getByRole("button", { name: "Recent cards", exact: true }).last().click();
        await row("Charizard").waitFor();
        assert.equal(await row(name).evaluate(node => node === document.activeElement), true, `${name} keeps its place`);
    }
    assert.deepEqual(lookups(state), []);
    assert.deepEqual([...new Set(state.calls)].filter(call => !before.has(call) && !READS.test(call)), [`POST /api/history/${uuid(1)}/recheck`], "only the deals under six hours old are checked");

    await row("Charizard").click();
    await page.getByText("Found today at 7:12 PM").waitFor();
    assert.equal(await page.getByRole("link", { name: "View on eBay: best pick, $412.50" }).getAttribute("href"), "https://www.ebay.com/itm/11");
    assert.deepEqual(errors, []);
});

test("On a phone, choosing Recent cards in the menu closes the open card, and Back returns to it", async t => {
    const { page } = await open(t, { width: 390 });
    await page.locator("[data-entry]:visible").first().click();
    await page.getByRole("button", { name: "Recent cards", exact: true }).waitFor();
    await page.getByRole("button", { name: /^(open |close )?menu$/i }).click();
    await page.locator("header").getByRole("button", { name: "Recent cards", exact: true }).click();
    await page.getByRole("textbox", { name: "Search your recent cards" }).filter({ visible: true }).waitFor();
    // The list is back once it has loaded.
    await page.locator("[data-entry]:visible").nth(1).waitFor();
    await page.goBack();
    await page.locator("[data-entry]:visible").first().waitFor({ state: "hidden" });
});

test("A search that didn't finish says why, and can be tried again or put into other words", async t => {
    const { page, state, errors, shot, overflow, row, load } = await open(t, { width: 390 });
    const failed = (n, name, detail) => entry(n, "find", "2026-12-24T18:40:00-06:00", name, detail, { kind: "unfinished" });
    state.entries = [failed(21, "Blastoise", "Base Set · 2/102"), failed(22, "Pikachu 58/102 yellow cheeks", ""), ...entries];
    state.searches[21] = { kind: "unfinished", criteria: { name: "Blastoise", set: "Base Set", number: "2/102" }, reason: "eBay is temporarily limiting listing searches. Try again later." };
    state.searches[22] = { kind: "unfinished", criteria: { name: "Pikachu 58/102 yellow cheeks" }, reason: "This search supports one English card.", refused: true };
    await page.reload(); await load();
    await row("Blastoise").getByText("Didn't finish").waitFor();
    assert.ok(await row("Pikachu 58/102 yellow cheeks").locator("strong").first().evaluate(node => node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth), "a long name shows whole, on two lines");
    await shot("unfinished-list");
    await row("Pikachu 58/102 yellow cheeks").click();
    await page.getByText("This search supports one English card.").waitFor();
    assert.ok(await overflow() <= 0);
    await shot("unfinished-words");
    await page.getByRole("button", { name: "Change the words" }).click();
    const box = page.getByRole("textbox", { name: "Card name" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Card name" || document.activeElement?.value?.includes("yellow cheeks"));
    assert.equal(await box.inputValue(), "Pikachu 58/102 yellow cheeks");
    await page.waitForTimeout(200);
    assert.deepEqual(lookups(state), [], "the words wait to be changed");
    // Each start of Find is told apart by its time, which stands still here.
    await page.clock.setFixedTime(new Date(Date.parse(NOW) + 1000));
    await page.goBack();
    await page.getByRole("button", { name: "Recent cards", exact: true }).last().click();
    await row("Blastoise").click();
    await page.getByText("eBay is temporarily limiting listing searches. Try again later.").waitFor();
    await shot("unfinished-opened");
    await page.getByRole("button", { name: "Try again" }).click();
    for (let n = 0; n < 50 && !lookups(state).length; n++) await page.waitForTimeout(50);
    assert.deepEqual(lookups(state).slice(0, 1), ["POST /api/card-search/interpret"]);
    assert.match(JSON.stringify(state.bodies["/api/card-search/interpret"]), /Blastoise/);
    assert.deepEqual(errors, []);
});

test("Every auction row stands for what it shows: archiving or deleting it takes only its reruns along", async t => {
    const { page, state, errors, shot, mount } = await open(t, { width: 390, scale: shots ? 2 : 1 });
    const saved = [[21, 12, 20], [22, 12, 20], [23, 12, 200], [24, 10, 20], [25, null, null]];
    state.entries = saved.map(([id, windowHours], index) => entry(id, "find", `2026-12-24T${19 - index}:00:00-06:00`, "Haunter", "Fossil · 6/62 · PSA 9", { kind: "auctions", auctions: 3, windowHours }));
    for (const [id, windowHours, maxPrice] of saved) state.searches[id] = { ...searches[5], criteria: { ...searches[5].criteria, maxPrice }, windowHours };
    await page.reload(); await mount();
    const rows = page.locator("[data-entry]:visible"), like = (...words) => words.reduce((found, word) => found.filter({ hasText: word }), rows);
    await like("Up to $200").waitFor();
    assert.equal(await rows.count(), 4);
    await shot("auction-rows");
    const put = async (row, label, done, ids, state_) => {
        await row.click();
        await page.getByRole("button", { name: `${label} Haunter` }).filter({ visible: true }).click();
        await page.getByText(`Haunter ${done}`, { exact: true }).waitFor();
        await rows.first().waitFor();
        assert.deepEqual(state.bodies["/api/history"], { ids: ids.map(uuid), put: state_ });
    };
    await put(rows.filter({ hasText: /Up to \$20(?!0)/ }).filter({ hasText: "within 12 hours" }), "Archive", "archived, 2 searches", [21, 22], "archived");
    assert.equal(await rows.count(), 3);
    await put(like("within 10 hours"), "Delete", "deleted", [24], "deleted");
    // One saved without its time window opens too.
    await rows.last().click();
    await page.getByText("Auctions found").waitFor();
    assert.equal(await page.getByText("Ending within").count(), 0);
    assert.deepEqual(state.put, { [uuid(21)]: "archived", [uuid(22)]: "archived", [uuid(24)]: "deleted" });
    assert.deepEqual(errors, []);
});

test("Search, filters, older entries and deleting one", async t => {
    const { page, state, errors, shot, row } = await open(t, { width: 390 });
    const chip = name => page.getByRole("group", { name: "Show" }).getByRole("button", { name, exact: true });
    await row("Charizard").waitFor();
    await page.getByRole("button", { name: "Show older" }).click();
    await page.getByRole("heading", { name: "November 2, 2025" }).waitFor();
    await row("Dragonite").getByText("No match").waitFor();
    await chip("Grade").click();
    await page.waitForFunction(() => document.querySelectorAll("[data-entry]").length === 1);
    await chip("All").click();
    await page.getByLabel("Search your recent cards").fill("gengar");
    await page.waitForFunction(() => document.querySelectorAll("[data-entry]").length === 1);
    await page.getByLabel("Search your recent cards").fill("pikachu");
    await page.getByText("Nothing matches “pikachu”").waitFor();
    await shot("no-match");
    await page.getByRole("button", { name: "Clear search" }).click();

    await row("Haunter").click();
    await page.getByRole("button", { name: "Delete Haunter" }).filter({ visible: true }).click();
    await page.getByText("Haunter deleted").waitFor();
    await row("Charizard").waitFor();
    assert.equal(await row("Haunter").count(), 0);
    assert.deepEqual(state.bodies["/api/history"], { ids: [uuid(5)], put: "deleted" });
    await page.getByRole("button", { name: "Undo" }).click();
    await row("Haunter").waitFor();
    assert.deepEqual(state.bodies["/api/history"], { ids: [uuid(5)], put: null });
    // A grade can be put away here too.
    await row("Umbreon VMAX").click();
    await page.getByText(WHY).waitFor();
    await page.getByRole("button", { name: "Archive Umbreon VMAX" }).filter({ visible: true }).waitFor();

    state.fail = true;
    await page.goBack();
    await chip("Flip").click();
    await page.getByText("Your recent cards didn't load").waitFor();
    state.fail = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await row("151").waitFor();
    assert.deepEqual(errors, []);
});

for (const width of [360, 1440]) test(`The search box finishes and lights up what is saved, at ${width}`, async t => {
    const { page, state, errors, row, overflow } = await open(t, { width });
    await row("Charizard").waitFor();
    assert.equal(state.calls.includes("GET /api/history/cards"), false, "only a box in use needs it");
    const field = page.getByLabel("Search your recent cards"), list = page.getByRole("listbox", { name: "Suggestions" }), panel = page.locator("#search-option-panel").filter({ visible: true }), shown = count => page.waitForFunction(count => document.querySelectorAll("[data-entry]").length === count, count);
    await field.pressSequentially("char");
    await list.getByRole("option", { name: /^Charizard ex/ }).waitFor();
    assert.ok(await overflow() <= 0);
    await list.getByRole("option", { name: /^Charizard\s*1 saved/ }).click();
    assert.equal(await field.inputValue(), "Charizard");
    await shown(2);
    // Both sets with a Charizard, and no other.
    await page.getByRole("button", { name: "any set" }).click();
    assert.deepEqual(await panel.locator("b").allTextContents(), ["Any set", "151", "Base Set"]);
    assert.ok(await overflow() <= 0);
    await panel.getByRole("button", { name: /^151/ }).click();
    assert.equal(await field.inputValue(), "Charizard 151");
    await shown(1);
    await field.fill("");
    await field.press("Enter");
    await page.getByRole("button", { name: "any condition" }).click();
    await panel.getByRole("button", { name: "Near mint", exact: true }).click();
    await shown(PHOTO_GRADES_SHOWN ? 2 : 3); // A graded card is found by its condition while its numbers are hidden.
    // A filter leaves only what it holds to choose from.
    await page.getByRole("group", { name: "Show" }).getByRole("button", { name: "Value", exact: true }).click();
    await shown(1);
    await field.fill("gengar");
    await shown(1);
    assert.equal(await page.getByRole("button", { name: "any set" }).count(), 0);
    assert.deepEqual(lookups(state), []);
    assert.deepEqual(errors, []);
});

test("a deal whose picture is missing or doesn't load shows a blank card, not a gap", async t => {
    const { page, state, errors, row } = await open(t, { width: 390 });
    const saved = state.searches[1];
    state.searches[1] = { ...saved, copies: saved.copies.map((copy, index) => ({ ...copy, imageUrl: index === 1 ? null : "https://i.example/gone.jpg" })) };
    await row("Charizard").click();
    await page.getByText("Found today at 7:12 PM").waitFor();
    const deals = page.locator("details > summary > :first-child, [class*=best] > :nth-child(2)");
    await page.waitForFunction(() => !document.querySelector("img[src*='i.example']"));
    const blanks = await deals.evaluateAll(nodes => nodes.map(node => ({ blank: node.className.includes("slot"), wide: node.getBoundingClientRect().width, shown: getComputedStyle(node).visibility === "visible" && getComputedStyle(node).boxShadow !== "none" })));
    const pictures = blanks.filter(({ blank }) => blank);
    assert.equal(pictures.length, saved.copies.length);
    assert.ok(pictures.every(({ wide, shown }) => wide >= 44 && shown), JSON.stringify(blanks));
    // At the end of the page the bottom bar is clear of the last buttons.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const [last, bar] = await Promise.all([page.getByRole("button", { name: "Delete" }).boundingBox(), page.getByRole("navigation", { name: "Workspace" }).boundingBox()]);
    assert.ok(last.y + last.height <= bar.y, JSON.stringify({ last, bar }));
    if (process.env.POKESCOUT_SHOTS) await page.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/blank-deals.png`, fullPage: true });
    assert.deepEqual(errors, []);
});

test("Find deals now asks for exactly what was asked before, and only then", async t => {
    const { page, state, errors, row } = await open(t, { width: 390 });
    await row("Charizard").click();
    await page.getByRole("button", { name: "Find deals now" }).click();
    await page.waitForFunction(() => document.title.includes("Find a card"));
    await page.waitForTimeout(500);
    assert.deepEqual(words(state), { input: "Charizard", defaults: {},
        overrides: { number: "4/102", set: "Base Set", finish: "holo", condition: "near-mint", edition: "unlimited", maxPrice: "450" } });
    assert.equal(state.calls.filter(call => call === "POST /api/card-search/interpret").length, 1);
    await page.goBack();
    await page.getByText("Found today at 7:12 PM").waitFor();
    await page.goBack();

    // An auction search goes back to auctions.
    await page.clock.setFixedTime(new Date(Date.parse(NOW) + 60_000));
    await row("Haunter").click();
    await page.getByRole("button", { name: "Search again" }).click();
    await page.waitForFunction(() => document.title.includes("Find a card"));
    await page.waitForTimeout(500);
    assert.deepEqual(words(state), { input: "Haunter", defaults: { grade: "9" }, overrides: { number: "6/62", set: "Fossil", grader: "PSA" } });
    await page.goBack(); await page.goBack();

    // Check value opens the very printing, with nothing to look up first.
    await row("Gengar").click();
    await page.getByRole("button", { name: "Check today's price" }).click();
    await page.waitForFunction(() => document.title.includes("Check value"));
    await page.waitForTimeout(500);
    assert.ok(!state.calls.includes("POST /api/value/find"));
    const { catalogId, finish, firstEdition, target, remember } = state.bodies["/api/value"];
    assert.deepEqual({ catalogId, finish, firstEdition, target, remember }, { catalogId: "pkmnprices-5", finish: "holo", firstEdition: false, target: { kind: "raw", condition: "NM" }, remember: true });
    await page.goBack(); await page.goBack();

    await row("151").click();
    await page.getByRole("button", { name: "Search again" }).click();
    await page.waitForFunction(() => document.title.includes("Flip a card"));
    assert.equal(new URL(page.url()).searchParams.get("q"), "151");
    assert.deepEqual(errors, []);
});

/** Charizard's price, checked before and after the deals were found. */
const worth = (id, at) => entry(id, "value", at, "Charizard", "Base Set · 4/102 · Unlimited · Near Mint", { kind: "value", pokescoutCents: 43_329, tcgplayerCents: 57_923, estimateCents: 41_114 }, "base-base1-4");
const worthNow = { ...searches[2], value: { ...searches[2].value, printing: { ...printing, name: "Charizard", number: "4/102", set: "Base Set", image: picture("base-base1-4") }, target: { kind: "raw", condition: "NM" }, estimate: { price: 411.14 }, pokescout: { price: 433.29 } } };
const now = (...prices) => prices.map((totalCents, index) => ({ itemId: `v1|${11 + index}|0`, ...(typeof totalCents === "number" ? { state: "here", totalCents } : { state: totalCents }) }));

for (const width of [390, 2560]) test(`One card's deals and price are one page, with what is gone left out, at ${width}`, async t => {
    const { page, state, errors, shot, overflow, row, mount } = await open(t, { width, flip: false, ...shots && width < 700 && { scale: 2, height: 1270 } });
    const card = () => row("Charizard"), ask = page.getByRole("button", { name: "Find deals now" }), best = page.getByText("Best pick", { exact: true });
    const filled = () => ask.evaluate(button => !button.dataset.quiet);
    const reopen = async (name, wanted) => { await page.reload(); await mount(); await page.getByText(wanted, { exact: true }).first().waitFor(); await page.waitForTimeout(100); assert.ok(await overflow() <= 0, name); await shot(name); };
    state.entries.splice(1, 0, worth(12, "2026-12-24T18:50:00-06:00"));
    state.searches[12] = worthNow;
    state.now = now(41_250, 42_800, 43_999);
    await page.reload(); await mount();
    await card().waitFor();
    assert.equal(await card().count(), 1, "one line");
    assert.deepEqual(await card().locator("[data-kind]").evaluateAll(tags => tags.map(tag => tag.textContent)), ["Find", "Value"]);
    await card().click();
    await page.getByText("All 3 are still for sale at the same price.").waitFor();
    await page.getByText("$433.29").waitFor();
    await page.getByText("A new search keeps your price limit, up to $450.").waitFor();
    assert.equal(await filled(), false, "View on eBay is the one filled button");
    await shot("card-fresh");
    // Another deal opens in its place.
    await page.getByText("$439.99").click();
    assert.equal(await page.getByRole("link", { name: "View on eBay: Near mint, $439.99" }).getAttribute("href"), "https://www.ebay.com/itm/13");
    await page.getByText("Every condition · checked today").click();
    await page.getByRole("rowheader", { name: "Lightly Played" }).waitFor();
    assert.ok(await overflow() <= 0);

    // A search for any condition shares the page too, and the price says which condition it is for.
    const { condition: _any, ...anyCondition } = criteria;
    state.searches[1] = { ...searches[1], criteria: anyCondition }; state.entries[0] = { ...entries[0], detail: "Base Set · 4/102 · Unlimited · Holo" };
    await reopen("card-any-condition", "What it's worth, Near Mint");
    if (width > 700) assert.equal(await card().count(), 1);
    state.searches[1] = searches[1]; state.entries[0] = entries[0];

    state.now = now("gone", 42_800, 44_999);
    await reopen("card-some-gone", "2 of 3 deals are left");
    await page.getByText("Price went up $10").waitFor();
    assert.equal(await page.getByText("$412.50").filter({ visible: true }).count(), 0, "a deal that is gone is nowhere");
    if (width > 700) await card().getByText("best of 2 left").waitFor();
    // Another got cheaper, so which is best is anyone's guess until a new search.
    state.now = now(41_250, 40_000, 43_999);
    await reopen("card-moved", "All 3 are still for sale. 1 has a new price.");
    assert.equal(await best.count(), 0);
    assert.equal(await filled(), true);
    state.now = now("gone", "gone", "changed");
    await reopen("card-all-gone", "All 3 deals are gone");
    assert.equal(await filled(), true);
    state.now = null;
    await reopen("card-unread", "eBay couldn't be checked just now. Prices are from 7:12 PM.");
    assert.equal(await best.count(), 1);

    // Past six hours no listing's price is left, on the page or in the list.
    state.entries[0] = { ...entries[0], at: "2026-12-23T20:15:00-06:00" };
    state.entries.sort((a, b) => b.at.localeCompare(a.at));
    state.searches[1] = { ...searches[1], copies: [] };
    const asked = state.calls.length;
    await reopen("card-old", "Last searched yesterday at 8:15 PM");
    await page.getByText("Those 3 deals are out of date. A new search looks for near mint copies again.").waitFor();
    assert.equal(await page.getByText("$412.50").count(), 0);
    assert.equal(await filled(), true);
    assert.deepEqual(state.calls.slice(asked).filter(call => call.includes("recheck")), []);
    // Archiving the card takes both of its lookups.
    await page.getByRole("button", { name: "Archive Charizard" }).filter({ visible: true }).last().click();
    await page.getByText("Charizard archived, 2 searches", { exact: true }).waitFor();
    await page.waitForTimeout(100);
    assert.deepEqual(state.bodies["/api/history"], { ids: [uuid(12), uuid(1)], put: "archived" });
    await page.getByRole("button", { name: /^Archived\W*1\b/ }).waitFor();
    assert.deepEqual(lookups(state), []);
    assert.deepEqual(errors, []);
});

for (const width of [390, 2560]) test(`A deal still for sale keeps every photo and condition note its search showed, at ${width}`, async t => {
    const { page, state, errors, shot, overflow, row, mount } = await open(t, { width, flip: false, ...shots && width < 700 && { scale: 2, height: 2000 } });
    const seen = (n, ...names) => names.map(name => ({ url: `https://i.ebayimg.com/images/g/${name}${n}/s-l1600.jpg`, ...(name === "front" && { caption: "Front" }), ...(name === "back" && { caption: "Back" }) }));
    const area = (name, severity, note, ...photos) => ({ area: name, severity, note, photos });
    const notes = { summary: "Clean front with sharp corners. Light whitening on the back's lower edge.", warning: null, areas: [area("corners", "none-visible", "All four corners are sharp.", 0, 1), area("edges", "minor", "Light whitening on the back's lower edge.", 1), area("surface", "trace", "One faint line in the holo.", 0), area("centering", "none-visible", "Even borders.", 0)] };
    const [first, second, third] = searches[1].copies;
    state.searches[1] = { ...searches[1], copies: [{ ...first, photos: seen(1, "front", "back", "corner"), notes }, { ...second, photos: seen(2, "front", "back"), notes: { ...notes, warning: "Seller’s title says “HP” (heavily played)." } }, third] };
    state.now = now(41_250, 42_800, 43_999);
    await page.reload(); await mount();
    await row("Charizard").click();
    await page.getByText("All 3 are still for sale at the same price.").waitFor();
    assert.deepEqual(state.photos, [], "photos wait until a deal is opened");
    assert.equal(await page.getByText("Light whitening").count(), 0, "wear is told in the opened deal");
    await page.getByText("Photos and condition", { exact: true }).click();
    await page.getByText("Light whitening on the back's lower edge.", { exact: true }).waitFor();
    await page.getByRole("img", { name: "Seller photo 1 of 3" }).waitFor();
    for (const caption of ["Front", "Back"]) await page.locator("figcaption").getByText(caption, { exact: true }).waitFor();
    assert.ok(await overflow() <= 0);
    await page.waitForTimeout(150);
    await shot("card-photos");
    // An area brings up the photos behind it, and a photo opens large.
    await page.getByRole("button", { name: /^Edges/ }).click();
    await page.getByRole("img", { name: "Seller photo 1 of 1" }).waitFor();
    await page.getByRole("button", { name: "Enlarge seller photo 1" }).click();
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.getByText("$428", { exact: true }).click();
    await page.getByText("Seller’s title says “HP” (heavily played).").waitFor();
    assert.ok(await overflow() <= 0);
    await page.waitForTimeout(150);
    await shot("card-photos-row");
    // Opening one closes the one before it and stays where it was on screen, by mouse and by keyboard. A deal saved before photos were kept still opens.
    const summary = text => page.locator("details > summary").filter({ hasText: text }), top = target => target.evaluate(el => el.getBoundingClientRect().top);
    const isOpen = () => page.evaluate(() => [...document.querySelectorAll("details[open] > summary")].map(el => el.textContent));
    const best = summary("Photos and condition"), middle = summary("$428"), last = summary("$439.99");
    for (const [target, how] of [[last, "click"], [middle, "click"], [best, "Enter"], [last, "Enter"], [middle, "Space"]]) {
        await target.scrollIntoViewIfNeeded();
        if (how !== "click") await target.focus();
        const before = await top(target);
        await (how === "click" ? target.click() : page.keyboard.press(how));
        const tops = await target.evaluate(async el => { const tops = []; for (let i = 0; i < 20; i++) { await new Promise(requestAnimationFrame); tops.push(el.getBoundingClientRect().top); } return tops; });
        // With the tall one closed everything above may fit, and then there is nothing left to scroll.
        const atTop = await target.evaluate(el => { for (let box = el; box; box = box.parentElement) if (box.scrollTop > 0) return false; return true; });
        assert.ok(tops.every(each => Math.abs(each - before) < 2 || atTop && each < before && each === tops[0]), `${how}: it stays at ${before}: ${tops.map(Math.round)}`);
        assert.deepEqual(await isOpen(), [await target.textContent()], `${how}: only this one is open`);
        assert.ok(await target.evaluate(el => el === document.activeElement), `${how}: the keyboard stays on it`);
    }
    await page.keyboard.press("Enter");
    assert.deepEqual(await isOpen(), [], "pressing the open one closes it");
    await last.click();
    await page.getByRole("link", { name: "View on eBay: Near mint, $439.99" }).waitFor();
    // One that is gone takes its photos and notes with it.
    state.now = now("gone", 42_800, 43_999);
    await page.reload(); await mount();
    await page.getByText("2 of 3 deals are left").waitFor();
    await page.getByText("$428", { exact: true }).filter({ visible: true }).first().waitFor();
    assert.equal(await page.getByText("$412.50").filter({ visible: true }).count(), 0);
    assert.deepEqual(lookups(state), []);
    assert.deepEqual(errors, []);
});

test("A card whose price was checked is searched for in that printing and condition", async t => {
    const { page, state, errors, row, shot } = await open(t, { width: 390 });
    await row("Gengar").click();
    await page.getByText("No deals searched yet").waitFor();
    await page.getByText("Looks on eBay for near mint copies of this card.").waitFor();
    await shot("card-value-only");
    await page.getByRole("button", { name: "Find deals now" }).click();
    await page.waitForFunction(() => document.title.includes("Find a card"));
    await page.waitForTimeout(500);
    assert.deepEqual(words(state), { input: "Gengar", defaults: {}, overrides: { number: "5/62", set: "Fossil", finish: "holo", condition: "near-mint", edition: "unlimited" } });
    assert.deepEqual(errors, []);
});

test("Where there is room, what is open sits beside the list", async t => {
    const { page, state, errors, shot, overflow, mount, row } = await open(t, { width: 2560 });
    await page.getByText("3 deals", { exact: true }).waitFor();
    assert.equal(await row("Charizard").getAttribute("aria-current"), "true");
    await shot("list");
    await row("Gengar").click();
    await page.getByText("Every condition · checked today").waitFor();
    await shot("open-gengar");
    // A refresh keeps it open.
    await page.reload(); await mount();
    await page.getByText("Every condition · checked today").waitFor();
    for (const name of ["151", "Umbreon VMAX", "Charizard ex"]) { await row(name).click(); await page.getByRole("heading", { level: 3, name, exact: true }).waitFor(); await page.waitForTimeout(200); await shot("open-" + name.toLowerCase().replace(/\W+/g, "-")); }
    await row("Charizard").click();
    await page.getByText("3 deals", { exact: true }).waitFor();
    for (const width of [1920, 1440, 1280, 1279, 820, 641, 390, 360]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(150);
        assert.ok(await overflow() <= 0, `sideways scroll at ${width}`);
        if (shots) await page.screenshot({ path: `${shots}/resized-${width}.png` });
    }
    // Narrow, the open one fills the page and closing it shows the list.
    await page.getByRole("button", { name: "Recent cards", exact: true }).last().click();
    await row("Gengar").waitFor();
    assert.deepEqual(lookups(state), []);
    assert.deepEqual(errors, []);
});

test("A new account sees that nothing is here yet, and Flip only where it is switched on", async t => {
    const { page, state, errors, shot, mount } = await open(t, { width: 390 });
    state.entries = []; state.flips = false;
    await page.reload(); await mount();
    await page.getByText("Nothing here yet").waitFor();
    await shot("empty");
    assert.deepEqual(errors, []);
});

test("While Flip is hidden nothing in the app leads to it, and its saved searches are not listed", async t => {
    const phone = await open(t, { width: 390, flip: false });
    const { page, state } = phone, chips = page.getByRole("group", { name: "Show" }).getByRole("button");
    await phone.row("Charizard").waitFor();
    assert.deepEqual(await chips.allInnerTexts(), ["All", "Find", "Value", "Grade"]);
    assert.equal(await phone.row("151").count(), 0);
    await phone.shot("no-flip");
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("navigation", { name: "Menu", exact: true }).getByRole("button", { name: "Movers" }).waitFor();
    assert.equal(await page.getByText(/flip/i).filter({ visible: true }).count(), 0, "nothing on the phone says Flip");
    await phone.shot("no-flip-menu");
    // A page left on the Flip filter, or on an open flip, before Flip was hidden opens on the whole list.
    for (const past of [{ kind: "flip" }, { open: { id: uuid(3), kind: "flip" }, stepped: true }]) {
        await page.evaluate(past => history.replaceState({ ...history.state, past }, ""), past);
        await page.reload(); await phone.mount();
        await phone.row("Charizard").waitFor();
        assert.equal(await chips.filter({ hasText: "All" }).getAttribute("aria-pressed"), "true");
    }
    // An old link opens Find, whose last three cards leave the flip out.
    await phone.load("?view=flip");
    const recent = page.getByRole("region", { name: "Recent cards", exact: true }).locator("[data-entry]");
    await recent.nth(2).waitFor();
    assert.equal(await page.title(), "Pokescout · Find a card");
    assert.equal(await recent.filter({ hasText: "151" }).count(), 0);
    assert.deepEqual(state.calls.filter(call => call.includes("/api/flips")), []);
    assert.deepEqual(phone.errors, []);

    const large = await open(t, { width: 2560, flip: false });
    await large.row("Charizard").waitFor();
    assert.equal(await large.page.getByText(/flip/i).filter({ visible: true }).count(), 0, "nothing on a large screen says Flip");
    await large.shot("no-flip");
    assert.deepEqual(large.errors, []);
});

test("Find's start screen on a phone shows the last three cards, and Back from one returns there", async t => {
    const { page, state, errors, shot, overflow } = await open(t, { width: 390, query: "" });
    const recent = page.getByRole("region", { name: "Recent cards", exact: true }), rows = recent.locator("[data-entry]"), favorites = page.getByRole("heading", { name: "Start with a favorite" });
    await rows.nth(2).waitFor();
    assert.deepEqual(await rows.locator("strong:first-of-type").allInnerTexts().then(texts => texts.filter((_, n) => n % 2 === 0)), ["Charizard", "Gengar", "151"]);
    assert.equal(await favorites.count(), 0);
    for (const width of [320, 360, 390]) { await page.setViewportSize({ width, height: 844 }); assert.ok(await overflow() <= 0, "width " + width); }
    await shot("find-recent");

    // One opens as it was, one step from Find. While it loads the page's links stay below the screen, where a second tap can't open one.
    assert.ok(await rows.first().evaluate(async node => { node.click(); await new Promise(requestAnimationFrame); return document.querySelector("footer").getBoundingClientRect().top - innerHeight; }) >= 0, "the footer stays out of reach");
    await page.getByText("Found today at 7:12 PM").waitFor();
    assert.equal(await page.evaluate(() => window.__pokescoutBack()), true);
    await rows.first().waitFor();
    assert.equal(await rows.first().evaluate(node => node === document.activeElement), true, "Back lands on the card it was opened from");
    await rows.nth(1).click();
    await page.getByRole("button", { name: "Find a card", exact: true }).click();
    await rows.first().waitFor();
    assert.deepEqual(lookups(state), [], "nothing was searched or looked up again");

    // One opened from the full list still goes back to that list.
    await recent.getByRole("button", { name: "See all recent cards" }).click();
    await page.getByRole("heading", { level: 2, name: "Recent cards" }).waitFor();
    await page.locator("main div:not([hidden]) > section [data-entry]").filter({ hasText: "Haunter" }).click();
    await page.locator("[data-kind] > button", { hasText: "Recent cards" }).click();
    await page.getByRole("heading", { level: 2, name: "Recent cards" }).waitFor();

    // The list is read again on the way back, the same card twice shows once, and with none there are favorites.
    const again = { ...entries[0], id: uuid(20), at: "2026-12-24T19:20:00-06:00" };
    state.entries = [again, ...entries];
    await page.goBack();
    await recent.locator(`[data-entry="${uuid(20)}"]`).waitFor();
    assert.deepEqual(await rows.evaluateAll(items => items.map(item => item.dataset.entry)), [uuid(20), uuid(2), uuid(3)]);
    state.entries = [];
    await page.getByRole("navigation", { name: "Workspace" }).getByRole("button", { name: "Prices", exact: true }).click();
    await page.getByRole("button", { name: "Find", exact: true }).first().click();
    await favorites.waitFor();
    assert.equal(await recent.count(), 0);
    assert.deepEqual(errors, []);
});

test("Find keeps its favorites on larger screens and when recent cards don't load", async t => {
    const large = await open(t, { width: 1440, query: "" });
    await large.page.getByRole("heading", { name: "Start with a favorite" }).waitFor();
    assert.equal(await large.page.getByRole("region", { name: "Recent cards", exact: true }).count(), 0);
    const phone = await open(t, { width: 390, query: "?view=value" });
    phone.state.fail = true;
    await phone.page.getByRole("button", { name: "Find", exact: true }).first().click();
    await phone.page.getByRole("heading", { name: "Start with a favorite" }).waitFor();
    assert.deepEqual([...large.errors, ...phone.errors], []);
});

/** A finger dragging across a card, as the phone sends it. */
async function drag(page, box, from, to, dy = 0) {
    const touch = await page.context().newCDPSession(page), y = box.y + box.height / 2;
    const send = (type, points) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: points });
    await send("touchStart", [{ x: from, y }]);
    for (let step = 1; step <= 8; step++) { await send("touchMove", [{ x: from + (to - from) * step / 8, y: y + dy * step / 8 }]); await page.waitForTimeout(16); }
    await page.waitForTimeout(60);
    await send("touchMove", [{ x: to, y: y + dy }]);
    await send("touchEnd", []);
}

test("On a phone, a swipe shows Archive and Delete, and an archived card can be found and put back", async t => {
    const { page, state, errors, overflow, row, shot } = await open(t, { width: 390, touch: true });
    const front = name => page.locator("[data-put-front]").filter({ has: page.getByText(name, { exact: true }) });
    const opened = () => page.locator("[data-put-row][data-open]").count(), box = name => front(name).boundingBox();
    const patches = () => state.calls.filter(call => call.startsWith("PATCH")).length;
    await row("Gengar").waitFor();
    // Scrolling, a short pull and a swipe from the edge, which is Android's Back, all leave it closed.
    await drag(page, await box("Gengar"), 200, 190, -80);
    assert.equal(await opened(), 0);
    await page.evaluate(() => scrollTo(0, 0));
    await drag(page, await box("Gengar"), 300, 260);
    assert.equal(await opened(), 0);
    await drag(page, await box("Gengar"), 384, 100);
    assert.equal(await opened(), 0);
    await drag(page, await box("Gengar"), 300, 90);
    await page.waitForTimeout(350);
    assert.equal(await opened(), 1);
    assert.equal(Math.round((await box("Gengar")).x), 16 - 180);
    assert.ok(await overflow() <= 0);
    assert.equal(patches(), 0, "a swipe alone changes nothing");
    await shot("swiped");
    // Pressing the card, another card or Back closes it without opening anything.
    await page.touchscreen.tap(60, (await box("Gengar")).y + 20);
    await page.waitForFunction(() => !document.querySelector("[data-put-row][data-open]"));
    assert.equal(await page.locator("#history-entry").count(), 0);
    await page.waitForTimeout(300);
    await drag(page, await box("Gengar"), 300, 90);
    assert.equal(await page.evaluate(() => window.__pokescoutBack()), true);
    await page.waitForFunction(() => !document.querySelector("[data-put-row][data-open]"));
    await page.waitForTimeout(300);

    await drag(page, await box("Gengar"), 300, 90);
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Archive Gengar" }).tap();
    await page.getByText("Gengar archived").waitFor();
    await page.locator("[data-archive-button][data-lit]").waitFor();
    assert.equal(await page.locator("[class*=ghost]").count(), 0, "the flying card is gone once it lands");
    assert.equal(await row("Gengar").count(), 0);
    await shot("archived");
    await page.getByRole("button", { name: "Undo" }).tap();
    await row("Gengar").waitFor();
    assert.equal(await page.locator("[data-archive-button]").count(), 0);
    await drag(page, await box("Gengar"), 300, 90);
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Archive Gengar" }).tap();
    await page.getByRole("button", { name: "View archive" }).tap();
    await page.getByRole("heading", { level: 2, name: "Archived" }).waitFor();
    await row("Gengar").waitFor();
    assert.equal(await page.locator("[data-entry]:visible").count(), 1);
    await shot("archive");
    await row("Gengar").tap();
    await page.getByText("Every condition · checked today").waitFor();
    await page.goBack();
    await page.goBack();
    await page.getByRole("button", { name: "Archived, 1" }).waitFor();
    // A search finds it, and says where it is.
    await page.getByLabel("Search your recent cards").fill("gengar");
    await row("Gengar").getByText("Archived", { exact: true }).waitFor();
    await page.getByLabel("Search your recent cards").fill("");
    await row("Charizard").waitFor();
    await page.getByRole("button", { name: "Archived, 1" }).tap();
    await row("Gengar").waitFor();
    await drag(page, await box("Gengar"), 300, 90);
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Put back Gengar" }).tap();
    await page.getByText("Nothing archived").waitFor();
    await page.getByRole("button", { name: "Recent cards", exact: true }).first().tap();
    await row("Gengar").waitFor();
    assert.equal(await page.locator("[data-archive-button]").count(), 0);

    // Undo stays in reach on the next page, and works there or back on this one.
    const tab = name => page.getByRole("navigation", { name: "Workspace" }).getByRole("button", { name }).tap();
    for (const back of [false, true]) {
        await drag(page, await box("Gengar"), 300, 90);
        await page.waitForTimeout(300);
        await page.getByRole("button", { name: "Delete Gengar" }).tap();
        await tab("Find");
        await page.waitForFunction(() => document.title.endsWith("Find a card"));
        await page.getByText("Gengar deleted").waitFor();
        if (back) { await page.goBack(); await row("Charizard").waitFor(); assert.equal(await row("Gengar").count(), 0); }
        await page.getByRole("button", { name: "Undo" }).tap();
        if (!back) { await page.getByText("Gengar deleted").waitFor({ state: "detached" }); await page.goBack(); }
        await row("Gengar").waitFor();
        await page.waitForTimeout(300);
    }

    // One that can't be saved comes back and says so.
    await page.route("**/api/history", route => route.request().method() === "PATCH" ? route.fulfill({ status: 503, json: { error: "Down." } }) : route.fallback());
    await drag(page, await box("Gengar"), 300, 90);
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Delete Gengar" }).tap();
    await page.getByText("Gengar couldn't be deleted. Try again.").waitFor();
    await row("Gengar").waitFor();
    assert.deepEqual(errors, []);
});

test("With a mouse or keys, the same two choices show on the card and beside what is open", async t => {
    const { page, state, errors, shot, overflow, row } = await open(t, { width: 2560 });
    await page.getByText("3 deals", { exact: true }).waitFor();
    const archive = page.locator("[data-put-buttons]").getByRole("button", { name: "Archive Gengar" });
    const seen = () => archive.evaluate(node => getComputedStyle(node.closest("[data-put-buttons]")).opacity);
    assert.equal(await seen(), "0");
    await row("Gengar").hover();
    await page.waitForTimeout(250);
    assert.equal(await seen(), "1");
    if (shots) await page.screenshot({ path: `${shots}/hover-2560.png` });
    // Opening one with the mouse doesn't leave its price covered.
    await row("Gengar").click();
    await page.mouse.move(1, 1);
    await page.waitForTimeout(250);
    assert.equal(await seen(), "0");
    await row("Charizard").focus();
    await page.keyboard.press("Tab"); await page.keyboard.press("Tab"); await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
    assert.equal(await archive.evaluate(node => node === document.activeElement), true);
    await page.keyboard.press("Enter");
    await page.getByText("Gengar archived").waitFor();
    assert.equal(await row("151").evaluate(node => node === document.activeElement), true, "the keys carry on from the next card");
    assert.deepEqual(state.bodies["/api/history"], { ids: [uuid(2)], put: "archived" });
    await page.getByRole("heading", { level: 3, name: "Charizard", exact: true }).waitFor();
    await shot("archived");
    await page.getByRole("button", { name: "Delete Charizard", exact: true }).last().click();
    await page.getByRole("heading", { level: 3, name: "151", exact: true }).waitFor();
    for (const width of [1440, 1280, 1000, 820, 641, 390, 360, 320]) { await page.setViewportSize({ width, height: 900 }); await page.waitForTimeout(100); assert.ok(await overflow() <= 0, `sideways scroll at ${width}`); }
    assert.deepEqual(errors, []);
});
