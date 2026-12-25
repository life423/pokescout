import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";

const card = (name, set, number, exact = true) => ({ id: `${set}-${number}`, name, set, year: 2003, number, exact });
const answers = {
    suggest: q => ({ suggestions: "aquapolis".startsWith(q) ? [{ kind: "set", name: "Aquapolis", value: "Aquapolis", detail: "Set · 2003 · 186 cards", images: [] }]
        : "blastoise".startsWith(q) ? [{ kind: "card", name: "Blastoise", value: "Blastoise", detail: "In 14 sets", images: [] }, { kind: "card", name: "Blastoise ex", value: "Blastoise ex 200/165 151", detail: "151", images: [] }] : [] }),
    "set-cards": () => ({ cards: [card("Lugia", "Aquapolis", "149/147"), card("Kingdra", "Aquapolis", "148/147")] }),
    sets: () => ({ cards: [] }), peek: () => ({ card: null }),
};

test("Flip and Check value finish words, open a set's cards and search only when asked", async t => {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0], asked = [];
    let down = false;
    const start = async (part, from, width) => {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        page.setDefaultTimeout(5000);
        page.on("pageerror", error => assert.fail(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url()), answer = answers[/^\/api\/card-search\/([\w-]+)$/.exec(url.pathname)?.[1]];
            if (url.origin !== new URL(origin).origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="padding:0 20px"></main>' });
            if (!url.pathname.startsWith("/api/")) return route.continue();
            asked.push(url.pathname + url.search);
            return answer && !down ? route.fulfill({ json: answer(url.searchParams.get("q") ?? "") }) : route.fulfill({ status: 503, json: { error: "Not in this test." } });
        });
        await page.goto(origin);
        await page.evaluate(async ({ from, part }) => {
            const { React, createRoot } = await import("/test/browser/raw-fixture.jsx");
            const module = await import(from);
            window.searched = [];
            createRoot(document.getElementById("root")).render(React.createElement(module[part], { load: query => { if (query !== "New listings") window.searched.push(query); return new Promise(() => {}); } }));
        }, { from, part });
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
        await page.close();
    }
});
