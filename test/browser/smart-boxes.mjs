import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";
import { PHOTO_GRADES_SHOWN } from "../../shared/photo-grades.ts";

const grade = (id, name, set) => ({ id, gradedAt: "2026-12-20T12:00:00Z", title: null, card: { name, number: "4/102", set }, psa: 8, cgc: 8, condition: "NM", thumbnailUrl: null, notes: null, answers: [] });

const card = (name, set, number, exact = true) => ({ id: `${set}-${number}`, name, set, year: 2003, number, exact });
const answers = {
    suggest: q => ({ suggestions: "aquapolis".startsWith(q) ? [{ kind: "set", name: "Aquapolis", value: "Aquapolis", detail: "Set · 2003 · 186 cards", images: [] }]
        : "blastoise".startsWith(q) ? [{ kind: "card", name: "Blastoise", value: "Blastoise", detail: "In 14 sets", images: [] }, { kind: "card", name: "Blastoise ex", value: "Blastoise ex 200/165 151", detail: "151", images: [] }] : [] }),
    "set-cards": () => ({ cards: [card("Lugia", "Aquapolis", "149/147"), card("Kingdra", "Aquapolis", "148/147")] }),
    sets: () => ({ cards: [] }), peek: () => ({ card: null }),
};

test("every card box finishes words, opens a set's cards and searches only when asked", async t => {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0], asked = [];
    let down = false;
    const start = async (part, from, width, props = {}) => {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        page.setDefaultTimeout(5000);
        page.on("pageerror", error => assert.fail(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url()), answer = answers[/^\/api\/card-search\/([\w-]+)$/.exec(url.pathname)?.[1]];
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="padding:0 20px"></main>' });
            if (!url.pathname.startsWith("/api/")) return route.continue();
            asked.push(url.pathname + url.search);
            if (url.pathname === "/api/account") return route.fulfill({ json: { signInRequired: true, available: true, account: { email: "tester@example.com", name: "Tester", picture: null }, searches: { unlimited: true, freeToday: false, paid: 0, nextFreeAt: "" } } });
            return answer && !down ? route.fulfill({ json: answer(url.searchParams.get("q") ?? "") }) : route.fulfill({ status: 503, json: { error: "Not in this test." } });
        });
        await page.goto(origin);
        await page.evaluate(async ({ from, part, props }) => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const module = await import(from);
            window.searched = [];
            createRoot(document.getElementById("root")).render(React.createElement(module[part], { ...props, load: query => { if (query !== "New listings") window.searched.push(query); return new Promise(() => {}); } }));
        }, { from, part, props });
        return { page, box: page.locator("form[role=search] textarea"), list: page.getByRole("listbox", { name: "Suggestions" }), panel: page.locator("#search-option-panel") };
    };
    for (const width of [360, 820, 1440, 2560]) {
        const { page, box, list, panel } = await start("FlipPage", "/client/src/components/flips/FlipPage.tsx", width);
        const fits = async at => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${at} at ${width}`);
        await box.pressSequentially("aqua");
        await list.getByRole("option", { name: /Aquapolis/ }).waitFor();
        await fits("suggestions");
        // The keyboard picks one without searching.
        await box.press("ArrowDown");
        assert.equal(await box.getAttribute("aria-activedescendant"), await list.getByRole("option").first().getAttribute("id"));
        await box.press("Enter");
        assert.equal(await box.inputValue(), "Aquapolis");
        assert.deepEqual(await page.evaluate(() => window.searched), []);
        assert.equal(asked.some(path => path.includes("priced")), false, "typing never asks for prices");
        await page.getByRole("button", { name: "any card" }).click();
        await panel.getByRole("button", { name: /Any card/ }).waitFor();
        await panel.getByRole("button", { name: /Lugia/ }).waitFor();
        await fits("a set's cards");
        assert.equal(asked.some(path => path.includes("priced=1")), true);
        await panel.getByRole("button", { name: /Lugia/ }).click();
        assert.equal(await box.inputValue(), "Lugia Aquapolis 149/147");
        await page.getByRole("button", { name: "Find flips" }).click();
        await page.waitForFunction(() => window.searched[0] === "Lugia Aquapolis 149/147");
        asked.length = 0;
        await page.close();
    }
    for (const width of [360, 1440]) {
        const { page, box, list, panel } = await start("ValueLookup", "/client/src/components/value/ValueLookup.tsx", width);
        await box.pressSequentially("blas");
        await list.getByRole("option", { name: /In 14 sets/ }).click();
        assert.equal(await box.inputValue(), "Blastoise");
        assert.equal(asked.some(path => path.includes("/find")), false, "a name alone still has choices to offer");
        // A set alone has no one price, so its cards open instead of a search.
        await box.fill("aquapolis");
        await page.getByRole("button", { name: "which card" }).click();
        await panel.getByRole("button", { name: /Kingdra/ }).waitFor();
        assert.equal(await panel.getByRole("button", { name: /Any card/ }).count(), 0);
        // Escape closes the choices and leaves the words.
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        assert.equal(await box.inputValue(), "aquapolis");
        // Without the server, the names the page knows still come.
        down = true;
        await box.fill("");
        await box.pressSequentially("pikac");
        await list.getByRole("option", { name: /Pikachu/ }).first().waitFor();
        down = false;
        // With nothing typed, the button leads back to the box.
        await box.fill("");
        await page.getByRole("button", { name: /^Check/ }).last().click();
        assert.equal(await box.evaluate(node => node === document.activeElement), true);
        await page.close();
    }
    for (const width of [360, 1440]) {
        const { page, box, list } = await start("App", "/client/src/App.tsx", width);
        const field = page.locator("#card-name");
        await field.pressSequentially("blas");
        await list.getByRole("option", { name: /In 14 sets/ }).waitFor();
        // Find looks for one card, so it never offers a whole set.
        await field.fill("");
        await field.pressSequentially("aqua");
        await page.waitForTimeout(400);
        assert.equal(await list.count(), 0);
        await field.fill("");
        await field.pressSequentially("blas");
        await list.waitFor();
        await field.press("ArrowDown");
        await field.press("Enter");
        assert.equal(await field.inputValue(), "Blastoise");
        await list.waitFor({ state: "detached" });
        assert.equal(asked.some(path => /interpret|\/find/.test(path)), false, "picking a name doesn't search yet");
        await page.close();
    }
    for (const width of [360, 1440]) {
        const { page, list, panel } = await start("MyGrades", "/client/src/components/collection/MyGrades.tsx", width, { grades: [grade("a", "Charizard", "Base Set"), grade("b", "Charizard", "Base Set 2"), { ...grade("c", "Chansey", "Base Set"), psa: 6, condition: "LP" }] });
        if (width === 360) {
            const lines = page.getByRole("listitem").first().getByRole("button", { name: /Charizard/ }).first().locator("span:visible");
            for (const line of (await lines.all()).slice(1)) assert.ok(await line.evaluate(el => el.scrollWidth <= el.clientWidth), `cut off: ${await line.innerText()}`);
        }
        const field = page.getByRole("textbox", { name: "Search my grades" });
        await field.pressSequentially("ch");
        await list.getByRole("option", { name: /Charizard.*2 grades/ }).click();
        assert.equal(await field.inputValue(), "Charizard");
        assert.equal(await list.count(), 0);
        await page.getByText("3 saved grades, 2 shown").waitFor();
        // Enter without a choice keeps what was typed.
        await field.fill("base");
        await list.getByRole("option", { name: /Base Set 2.*Set · 1 grade/ }).waitFor();
        await field.press("Enter");
        assert.equal(await field.inputValue(), "base");
        assert.equal(await list.count(), 0);
        // A set the person has lights up, and only what goes with it is offered.
        await field.fill("base set 2");
        await page.getByText("3 saved grades, 1 shown").waitFor();
        await field.fill("char base set");
        await page.getByText("3 saved grades, 1 shown").waitFor();
        await field.press("Escape");
        await field.fill("");
        await page.getByRole("button", { name: "any set" }).click();
        await panel.getByRole("button", { name: /Base Set 2.*1 grade/ }).waitFor();
        await page.keyboard.press("Escape");
        await field.fill("chansey");
        await field.press("Enter");
        assert.equal(await page.getByRole("button", { name: "any set" }).count(), 0, "one set left is no choice");
        await field.fill("");
        await field.press("Enter");
        await page.getByRole("button", { name: PHOTO_GRADES_SHOWN ? "any grade" : "any condition" }).click();
        if (PHOTO_GRADES_SHOWN) await panel.getByRole("group", { name: "PSA" }).getByRole("button", { name: "PSA 8", exact: true }).waitFor();
        else assert.equal(await page.getByText(/PSA|CGC/).count(), 0, "an ungraded card shows its condition only");
        assert.equal(await panel.getByRole("button", { name: /PSA 10/ }).count(), 0);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        const state = PHOTO_GRADES_SHOWN ? "PSA 8" : "Near mint";
        await panel.getByRole("button", { name: state, exact: true }).click();
        assert.equal(await field.inputValue(), state);
        await page.getByText("3 saved grades, 2 shown").waitFor();
        await page.getByRole("button", { name: "Clear", exact: true }).click();
        assert.equal(await field.inputValue(), "");
        await page.close();
    }
});
